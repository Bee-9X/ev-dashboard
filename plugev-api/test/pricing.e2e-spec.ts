import { ChargingHandlers } from '../src/charging/charging.handlers';
import { LiveStateEvents } from '../src/charging/live-events';
import { priceAt } from '../src/pricing/pricing.rules';
import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/** Prices and QR offers (FR TAR 001–004, backlog E5.6): who sets them, which sessions get them, what a scan shows. */
describe('Prices and QR offers', () => {
    let t: TestApp;
    let root: Session, netAdmin: Session, stationAdmin: Session;
    let netA: string, netB: string, kottawa: string, galle: string, kandy: string, code: string;
    let tx = 0;

    const api = (who: Session) => ({
        get: (path: string, q: Record<string, string> = {}) => t.http.get(`/api/v1${path}`).query(q).set(bearer(who)),
        post: (path: string, body: object = {}) => t.http.post(`/api/v1${path}`).set(bearer(who)).send(body),
        put: (path: string, body: object) => t.http.put(`/api/v1${path}`).set(bearer(who)).send(body),
        patchStation: (id: string, body: object) => t.http.patch(`/api/v1/stations/${id}`).set(bearer(who)).send(body).expect(200),
        del: (path: string, q: Record<string, string>) => t.http.delete(`/api/v1${path}`).query(q).set(bearer(who)),
    });
    const ocpp = (identity: string, action: string, payload: Record<string, unknown>) =>
        t.app.get(ChargingHandlers).handle({ identity, protocol: 'ocpp1.6-json', version: '1.6' }, action, payload);
    const start = async (identity: string, connectorId = 1) => {
        const r = await ocpp(identity, 'StartTransaction', { connectorId, idTag: `TAG${++tx}`, meterStart: 1000, timestamp: new Date().toISOString() });
        return r.transactionId as number;
    };
    const stop = (identity: string, transactionId: number, meterStop?: number) =>
        ocpp(identity, 'StopTransaction', { transactionId, ...(meterStop === undefined ? {} : { meterStop }), timestamp: new Date().toISOString() });
    const sessionOf = async (transactionId: number) => {
        const list = (await api(root).get('/sessions', { pageSize: '100' }).expect(200)).body;
        return list.items.find((s: { ocppTransactionId: number }) => s.ocppTransactionId === transactionId);
    };
    const everyDay = { days: [1, 2, 3, 4, 5, 6, 7], startsOn: '2026-01-01' };
    const scan = async (c = code) => (await t.http.get(`/api/v1/public/connectors/${c}`).expect(200)).body;

    beforeAll(async () => {
        t = await createTestApp();
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await api(root).post(path, body).expect(201)).body;
        netA = (await post('/networks', { name: 'Net A', timeZone: 'Asia/Colombo' })).id;
        netB = (await post('/networks', { name: 'Net B' })).id;
        kottawa = (await post('/stations', { networkId: netA, name: 'Kottawa' })).id;
        galle = (await post('/stations', { networkId: netA, name: 'Galle' })).id;
        kandy = (await post('/stations', { networkId: netB, name: 'Kandy' })).id;
        const charger = (stationId: string, identity: string) => post('/evses', {
            stationId, protocol: 'OCPP_1_6_J', protocolIdentity: identity, vendor: 'SETEC', model: 'EVC', name: `Bay ${identity}`,
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60 }],
        });
        code = (await charger(kottawa, 'k1')).connectors[0].qrCode;
        await charger(galle, 'g1');
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', role: 'NETWORK_ADMIN', networkId: netA });
        stationAdmin = await inviteAndActivate(t, root, { email: 'st@plugev.test', role: 'STATION_ADMIN', stationId: kottawa });
    });
    afterAll(() => t.close());

    it('a session before any price is set has no cost, and charging works as before', async () => {
        const id = await start('k1');
        await stop('k1', id, 6000);
        expect(await sessionOf(id)).toMatchObject({ status: 'completed', energyWh: 5000, price: null });
        expect((await scan()).price).toBeNull();
    });

    it('a station can have its own price; a running session keeps the price it started with', async () => {
        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: 85, startFee: 50 }).expect(200);
        const view = (await api(netAdmin).put('/pricing', { networkId: netA, stationId: galle, pricePerKwh: 70.5, startFee: 0 }).expect(200)).body;
        expect(view).toMatchObject({ currency: 'LKR', price: { pricePerKwh: 85, startFee: 50 } });
        expect(view.stations.map((s: { name: string; price: { pricePerKwh: number } | null }) => [s.name, s.price?.pricePerKwh ?? null]))
            .toEqual([['Galle', 70.5], ['Kottawa', null]]);

        const [k, g] = [await start('k1'), await start('g1')];
        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: 200, startFee: 0 }).expect(200);
        await stop('k1', k, 11000);
        await stop('g1', g, 11000);
        expect((await sessionOf(k)).price).toMatchObject({ currency: 'LKR', pricePerKwh: 85, discountPercent: 0, cost: { gross: 900, discount: 0, total: 900 }, estimated: false });
        expect((await sessionOf(g)).price.cost.total).toBe(705);

        // back to the network's price
        const after = (await api(netAdmin).del(`/pricing/stations/${galle}`, { networkId: netA }).expect(200)).body;
        expect(after.stations[0].price).toBeNull();
        const g2 = await start('g1');
        await stop('g1', g2, 2000);
        expect((await sessionOf(g2)).price.cost.total).toBe(200);
        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: 85, startFee: 50 }).expect(200);
    });

    it('an offer for everyone takes its percentage off, the best one wins, and ending it stops it for new sessions only', async () => {
        const offer = (body: object) => api(netAdmin).post('/offers', { networkId: netA, ...everyDay, requiresScan: false, ...body }).expect(201);
        await offer({ name: 'Everywhere 10', percentOff: 10 });
        const best = (await offer({ name: 'Kottawa 20', percentOff: 20, stationId: kottawa })).body;
        expect(best).toMatchObject({ state: 'running', stationName: 'Kottawa', sessions: 0, discounts: [] });

        const [k, g] = [await start('k1'), await start('g1')];
        // so far, from the latest reading: an estimate
        await ocpp('k1', 'MeterValues', {
            connectorId: 1, transactionId: k,
            meterValue: [{ timestamp: new Date().toISOString(), sampledValue: [{ value: '6000', measurand: 'Energy.Active.Import.Register', unit: 'Wh' }] }],
        });
        expect((await sessionOf(k)).price).toMatchObject({ estimated: true, offerName: 'Kottawa 20', cost: { gross: 475, discount: 95, total: 380 } });

        expect((await api(netAdmin).post(`/offers/${best.id}/end`).expect(200)).body.state).toBe('ended');
        await stop('k1', k, 11000);
        await stop('g1', g, 11000);
        expect((await sessionOf(k)).price).toMatchObject({ estimated: false, offerName: 'Kottawa 20', discountPercent: 20, cost: { gross: 900, discount: 180, total: 720 } });
        expect((await sessionOf(g)).price).toMatchObject({ offerName: 'Everywhere 10', cost: { total: 810 } });

        const k2 = await start('k1');
        await stop('k1', k2); // no meter reading: the cost stays unknown
        expect((await sessionOf(k2)).price).toMatchObject({ offerName: 'Everywhere 10', cost: null, estimated: false });

        const list = (await api(netAdmin).get('/offers', { networkId: netA }).expect(200)).body;
        expect(list.find((o: { id: string }) => o.id === best.id)).toMatchObject({ sessions: 1, discounts: [{ currency: 'LKR', amount: 180 }] });
        await api(netAdmin).put(`/offers/${best.id}`, { networkId: netA, ...everyDay, name: 'x', percentOff: 5 }).expect(409);

        const audit = (await api(netAdmin).get('/audit-logs', { area: 'offer' }).expect(200)).body;
        expect(audit.items[0]).toMatchObject({ action: 'offer.end', resourceName: 'Kottawa 20' });
        expect((await api(netAdmin).get('/audit-logs', { area: 'tariff' }).expect(200)).body.total).toBe(5);
    });

    it('a start the charger queued while offline gets the price of when it happened; a clock running ahead does no harm', async () => {
        await t.db.query(`UPDATE tariffs SET valid_from = now() - interval '2 hours' WHERE valid_to IS NULL`);
        const send = (agoMs: number) => ocpp('g1', 'StartTransaction', {
            connectorId: 1, idTag: `TAG${++tx}`, meterStart: 0, timestamp: new Date(Date.now() - agoMs).toISOString(),
        });
        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: 99, startFee: 0 }).expect(200);
        const late = (await send(3600_000)).transactionId as number;
        const ahead = (await send(-5.5 * 3600_000)).transactionId as number;
        expect((await sessionOf(late)).price.pricePerKwh).toBe(85);
        expect((await sessionOf(ahead)).price.pricePerKwh).toBe(99);
        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: 85, startFee: 50 }).expect(200);
    });

    it('follows the station\'s clock: days, dates, and nights that run past midnight', async () => {
        await t.db.query(`UPDATE tariffs SET valid_from = '2026-01-01' WHERE valid_to IS NULL`);
        await t.db.query(`UPDATE offers SET ended_at = '2025-01-01'`);
        // Fridays 22:00–06:00, 2 to 9 January 2026 (both Fridays)
        await api(netAdmin).post('/offers', {
            networkId: netA, stationId: kottawa, name: 'Night', percentOff: 30, startsOn: '2026-01-02', endsOn: '2026-01-09', days: [5], fromTime: '22:00', toTime: '06:00',
        }).expect(201);
        const at = async (local: string) => (await priceAt(t.db, kottawa, new Date(`${local}+05:30`), 'all'))?.offer?.name ?? null;
        expect(await at('2026-01-02T21:59:00')).toBeNull();
        expect(await at('2026-01-02T22:00:00')).toBe('Night');
        expect(await at('2026-01-03T05:59:00')).toBe('Night');
        expect(await at('2026-01-03T06:00:00')).toBeNull();
        expect(await at('2026-01-02T03:00:00')).toBeNull(); // Thursday's night
        expect(await at('2026-01-03T23:00:00')).toBeNull(); // Saturday
        expect(await at('2026-01-10T02:00:00')).toBe('Night'); // the last Friday's night
        expect(await at('2026-01-16T23:00:00')).toBeNull(); // after the last day
        expect((await api(netAdmin).get('/offers', { networkId: netA }).expect(200)).body[0]).toMatchObject({ name: 'Night', state: 'ended', fromTime: '22:00' });
    });

    it('scanning the sticker shows the price and offer without signing in, and nothing internal', async () => {
        await t.app.get(LiveStateEvents).apply([
            { identity: 'k1', at: new Date().toISOString(), type: 'connected', protocol: 'ocpp1.6-json' },
            { identity: 'k1', at: new Date().toISOString(), type: 'connector_status', connectorNumber: 1, status: 'Available' },
        ]);
        await api(netAdmin).post('/offers', { networkId: netA, ...everyDay, name: 'Launch week', percentOff: 20 }).expect(201);
        await api(netAdmin).post('/offers', { networkId: netA, ...everyDay, startsOn: '2090-01-01', name: 'Later', percentOff: 50 }).expect(201);
        const page = await scan(code.toLowerCase());
        expect(page).toMatchObject({
            code, station: 'Kottawa', connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60, state: 'available',
            price: { currency: 'LKR', pricePerKwh: 85, startFee: 50 }, offer: { name: 'Launch week', percentOff: 20, requiresScan: true, pricePerKwh: 68, startFee: 40 }, held: null,
        });
        expect(page.otherOffers.map((o: { name: string }) => o.name)).toEqual(['Later']);
        expect(JSON.stringify(page)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

        await api(root).patchStation(kottawa, { status: 'inactive' });
        expect((await scan()).state).toBe('unavailable');
        await api(root).patchStation(kottawa, { status: 'active' });
        await t.http.get('/api/v1/public/connectors/NOSUCH-1').expect(404);
        await t.http.get('/api/v1/public/connectors/rubbish').expect(404);
    });

    it('an offer that needs a scan goes to the next session on the scanned connector, once, and in time', async () => {
        // 'Launch week', 20%, is running and needs a scan
        const hold = (c = code) => t.http.post(`/api/v1/public/connectors/${c}/hold`);
        const offerOf = async (identity: string) => {
            const id = await start(identity);
            await stop(identity, id, 11000);
            return (await sessionOf(id)).price;
        };
        expect(await offerOf('k1')).toMatchObject({ offerName: null, cost: { total: 900 } }); // nobody scanned

        const held = (await hold().expect(200)).body;
        expect(held.held).toMatchObject({ name: 'Launch week', percentOff: 20, pricePerKwh: 68, startFee: 40 });
        expect(new Date(held.held.until).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
        expect((await hold().expect(200)).body.held.until).toBe(held.held.until); // a second tap changes nothing
        expect(JSON.stringify(held)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

        expect((await offerOf('g1')).offerName).toBeNull(); // another charger
        expect(await offerOf('k1')).toMatchObject({ offerName: 'Launch week', discountPercent: 20, cost: { gross: 900, discount: 180, total: 720 } });
        expect((await scan()).held).toBeNull();
        expect((await offerOf('k1')).offerName).toBeNull(); // used up

        // too late
        await hold().expect(200);
        await t.db.query(`UPDATE offer_holds SET held_from = now() - interval '16 minutes', held_until = now() - interval '1 minute'`);
        expect((await scan()).held).toBeNull();
        expect((await offerOf('k1')).offerName).toBeNull();

        // what was promised is kept when the offer ends meanwhile, but nobody new gets it
        expect((await hold().expect(200)).body.held).not.toBeNull(); // replaces the one that ran out
        const list = (await api(netAdmin).get('/offers', { networkId: netA }).expect(200)).body;
        const launch = list.find((o: { name: string }) => o.name === 'Launch week');
        expect(launch).toMatchObject({ requiresScan: true, sessions: 1 });
        await api(netAdmin).post(`/offers/${launch.id}/end`).expect(200);
        expect((await offerOf('k1')).offerName).toBe('Launch week');
        expect((await hold().expect(409)).body.error.code).toBe('NO_OFFER');

        // not while the connector is in use; and an offer for everyone needs no hold
        const next = (await api(netAdmin).post('/offers', { networkId: netA, ...everyDay, name: 'Scan 10', percentOff: 10 }).expect(201)).body;
        const status = (s: string) => t.app.get(LiveStateEvents).apply([
            { identity: 'k1', at: new Date().toISOString(), type: 'connector_status', connectorNumber: 1, status: s },
        ]);
        await status('Charging');
        expect((await hold().expect(409)).body.error.code).toBe('CONNECTOR_NOT_FREE');
        await status('Available');
        await hold().expect(200);
        await api(netAdmin).post('/offers', { networkId: netA, ...everyDay, name: 'All 15', percentOff: 15, requiresScan: false }).expect(201);
        expect(await scan()).toMatchObject({ offer: { name: 'All 15', requiresScan: false }, held: null });
        expect((await offerOf('k1')).offerName).toBe('All 15');
        await api(netAdmin).post(`/offers/${next.id}/end`).expect(200);
        await t.http.post('/api/v1/public/connectors/NOSUCH-1/hold').expect(404);
    });

    it('is for those who manage the network\'s tariffs, and checks what is entered', async () => {
        await api(stationAdmin).get('/pricing', { networkId: netA }).expect(403);
        await api(netAdmin).get('/pricing', { networkId: netB }).expect(404);
        await api(netAdmin).put('/pricing', { networkId: netB, pricePerKwh: 1, startFee: 0 }).expect(404);
        await api(netAdmin).post('/offers', { networkId: netB, ...everyDay, name: 'x', percentOff: 10 }).expect(404);
        const foreign = (await api(root).post('/offers', { networkId: netB, ...everyDay, name: 'B', percentOff: 10 }).expect(201)).body;
        await api(netAdmin).post(`/offers/${foreign.id}/end`).expect(404);

        await api(netAdmin).put('/pricing', { networkId: netA, pricePerKwh: -1, startFee: 0 }).expect(400);
        await api(netAdmin).put('/pricing', { networkId: netA, stationId: kandy, pricePerKwh: 1, startFee: 0 }).expect(400);
        const bad = async (body: object) => api(netAdmin).post('/offers', { networkId: netA, ...everyDay, name: 'x', percentOff: 10, ...body }).expect(400);
        await bad({ percentOff: 101 });
        await bad({ days: [] });
        await bad({ startsOn: '2026-02-30' });
        await bad({ endsOn: '2025-12-31' });
        await bad({ fromTime: '22:00' });
        await bad({ fromTime: '22:00', toTime: '22:00' });
        await bad({ stationId: kandy });
    });
});
