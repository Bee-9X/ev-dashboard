import { LiveEvent, LiveStateEvents } from '../src/charging/live-events';
import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/** The operations overview on the portal's home page (FR MON 001, spec 13.1), within each user's scope. */
describe('Dashboard', () => {
    let t: TestApp;
    let root: Session, netAdmin: Session, stationAdmin: Session;
    let netA: string, kottawa: string, galle: string, kandy: string;
    let bay1: string, bay2: string, kandyCharger: string;

    const send = (identity: string, events: Omit<LiveEvent, 'identity' | 'at'>[]) =>
        t.app.get(LiveStateEvents).apply(events.map(e => ({ identity, at: new Date().toISOString(), ...e })));
    const dashboard = async (who: Session) => (await t.http.get('/api/v1/dashboard').set(bearer(who)).expect(200)).body;
    const session = (evseId: string, stationId: string, networkId: string, over: Record<string, unknown>) => {
        const row = { connector_number: 1, status: 'completed', started_at: new Date(), meter_start_wh: 0, energy_wh: null, ...over };
        return t.db.query(
            `INSERT INTO charging_sessions (network_id, station_id, evse_id, connector_number, status, started_at, meter_start_wh, energy_wh)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [networkId, stationId, evseId, row.connector_number, row.status, row.started_at, row.meter_start_wh, row.energy_wh],
        ).then((r: { id: string }[]) => r[0].id);
    };

    beforeAll(async () => {
        t = await createTestApp({ env: { CHARGER_OFFLINE_AFTER_SEC: '120' } });
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await t.http.post(`/api/v1${path}`).set(bearer(root)).send(body).expect(201)).body.id;
        netA = await post('/networks', { name: 'Net A', timeZone: 'Asia/Colombo' });
        const netB = await post('/networks', { name: 'Net B' });
        kottawa = await post('/stations', { networkId: netA, name: 'Kottawa' });
        galle = await post('/stations', { networkId: netA, name: 'Galle' });
        kandy = await post('/stations', { networkId: netB, name: 'Kandy' });
        await t.http.patch(`/api/v1/stations/${kottawa}`).set(bearer(root)).send({ latitude: 6.8418, longitude: 79.9654 }).expect(200);
        const charger = (stationId: string, identity: string, name: string, connectors = 2) => post('/evses', {
            stationId, protocol: 'OCPP_1_6_J', protocolIdentity: identity, vendor: 'SETEC', model: 'EVC', name,
            connectors: Array.from({ length: connectors }, (_, i) => ({ connectorNumber: i + 1, connectorType: 'CCS2', maxPowerKw: 60 })),
        });
        bay1 = await charger(kottawa, 'k1', 'Bay 1');
        bay2 = await charger(kottawa, 'k2', 'Bay 2', 1);
        await charger(galle, 'g1', 'Galle 1', 1); // never connects
        kandyCharger = await charger(kandy, 'y1', 'Kandy 1', 1);
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', role: 'NETWORK_ADMIN', networkId: netA });
        stationAdmin = await inviteAndActivate(t, root, { email: 'kottawa@plugev.test', role: 'STATION_ADMIN', stationId: kottawa });

        // Bay 1: one connector charging, the other faulted; Bay 2: connected, then gone; Kandy 1: available
        await send('k1', [
            { type: 'connected', protocol: 'ocpp1.6-json' },
            { type: 'connector_status', connectorNumber: 1, status: 'Charging' },
            { type: 'connector_status', connectorNumber: 2, status: 'Faulted', errorCode: 'GroundFailure' },
        ]);
        await send('k2', [{ type: 'connected', protocol: 'ocpp1.6-json' }, { type: 'connector_status', connectorNumber: 1, status: 'Available' }]);
        await send('k2', [{ type: 'disconnected', reason: 'WebSocket closed' }]);
        await send('y1', [{ type: 'connected', protocol: 'ocpp1.6-json' }, { type: 'connector_status', connectorNumber: 1, status: 'Available' }]);

        // charging now on Bay 1 (2.5 kWh so far, 7.2 kW), one finished today (10 kWh), one 40 days ago, one in Kandy
        const active = await session(bay1, kottawa, netA, { status: 'active', meter_start_wh: 1000 });
        await t.db.query(
            `INSERT INTO meter_values (evse_id, connector_number, session_id, measured_at, measurand, unit, value, numeric_value, source)
             VALUES ($1, 1, $2, now(), 'Energy.Active.Import.Register', 'Wh', '3500', 3500, 'MeterValues'),
                    ($1, 1, $2, now(), 'Power.Active.Import', 'W', '7200', 7200, 'MeterValues')`,
            [bay1, active],
        );
        await session(bay1, kottawa, netA, { energy_wh: 10000 });
        await session(bay1, kottawa, netA, { energy_wh: 50000, started_at: new Date(Date.now() - 40 * 86400_000) });
        await session(kandyCharger, kandy, netB, { energy_wh: 7000 });
    });
    afterAll(() => t.close());

    it('sums up a Network Admin\'s network: chargers, connectors, charging today, and what needs attention', async () => {
        const d = await dashboard(netAdmin);
        expect(d.networks).toBeNull();
        expect(d.stations).toBe(2);
        expect(d.chargers).toEqual({ total: 3, online: 1, offline: 1, neverConnected: 1, disabled: 0 });
        expect(d.connectors).toMatchObject({ total: 4, in_use: 1, faulted: 1, offline: 1, unknown: 1, available: 0 });
        expect(d.sessions).toMatchObject({ active: 1, powerKw: 7.2, today: 2, energyTodayKwh: 12.5 });
        expect(d.sessions.month).toBeGreaterThanOrEqual(2);
        expect(d.attention.map((a: { charger: string; problem: string }) => `${a.charger}: ${a.problem}`)).toEqual([
            'Bay 1: fault', 'Bay 2: offline', 'Galle 1: never_connected',
        ]);
        expect(d.attention[0]).toMatchObject({ connectorNumber: 2, detail: 'GroundFailure', station: 'Kottawa' });
        expect(d.attention[1]).toMatchObject({ detail: 'WebSocket closed' });

        const k = d.stationsOnMap.find((s: { id: string }) => s.id === kottawa);
        expect(k).toMatchObject({ latitude: 6.8418, longitude: 79.9654, chargers: 2, network: 'Net A' });
        expect(k.connectors).toMatchObject({ in_use: 1, faulted: 1, offline: 1 });
        expect(d.stationsOnMap.find((s: { id: string }) => s.id === galle)).toMatchObject({ latitude: null, chargers: 1 });
    });

    it('limits a Station Admin to their station, and shows a Super Admin everything', async () => {
        const mine = await dashboard(stationAdmin);
        expect(mine.stationsOnMap.map((s: { name: string }) => s.name)).toEqual(['Kottawa']);
        expect(mine.chargers.total).toBe(2);
        expect(mine.attention.map((a: { charger: string }) => a.charger)).toEqual(['Bay 1', 'Bay 2']);

        const all = await dashboard(root);
        expect(all.networks).toBe(2);
        expect(all.stations).toBe(3);
        expect(all.chargers.total).toBe(4);
        expect(all.connectors.available).toBe(1);
        expect(all.sessions.today).toBe(3);
    });

    it('counts a disabled charger as disabled, not as a problem; archived networks drop out', async () => {
        await t.http.patch(`/api/v1/evses/${bay2}`).set(bearer(root)).send({ status: 'disabled' }).expect(200);
        const d = await dashboard(netAdmin);
        expect(d.chargers).toMatchObject({ offline: 0, disabled: 1 });
        expect(d.connectors.disabled).toBe(1);
        expect(d.attention.map((a: { charger: string }) => a.charger)).not.toContain('Bay 2');
        await t.http.patch(`/api/v1/evses/${bay2}`).set(bearer(root)).send({ status: 'active' }).expect(200);

        const before = await dashboard(root);
        await t.http.patch(`/api/v1/networks/${netA}`).set(bearer(root)).send({ status: 'archived' }).expect(200);
        const after = await dashboard(root);
        expect(after.stations).toBe(before.stations - 2);
        expect(after.chargers.total).toBe(1);
    });
});
