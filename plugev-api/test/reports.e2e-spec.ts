import { LiveEvent, LiveStateEvents } from '../src/charging/live-events';
import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/** Operational reports and their CSV export (FR REP 001–004, AC 10), within each user's scope. */
describe('Reports', () => {
    let t: TestApp;
    let root: Session, netAdmin: Session, stationAdmin: Session;
    let netA: string, kottawa: string, galle: string, kandy: string;
    let bay1: string, bay2: string, galle1: string;

    const HOUR = 3600_000;
    const now = Date.now();
    const period = { from: new Date(now - 24 * HOUR).toISOString(), to: new Date(now + 24 * HOUR).toISOString() };
    const send = (identity: string, events: Omit<LiveEvent, 'identity' | 'at'>[]) =>
        t.app.get(LiveStateEvents).apply(events.map(e => ({ identity, at: new Date().toISOString(), ...e })));
    const report = async (who: Session, kind: string, q: Record<string, string> = {}, status = 200) =>
        (await t.http.get(`/api/v1/reports/${kind}`).query({ ...period, ...q }).set(bearer(who)).expect(status)).body;
    const session = (evseId: string, stationId: string, networkId: string, over: Record<string, unknown>) => {
        const r = { status: 'completed', started_at: new Date(now - 3 * HOUR), stopped_at: new Date(now - 2 * HOUR), energy_wh: 10000, id_tag: 'CARD1', ...over };
        return t.db.query(
            `INSERT INTO charging_sessions (network_id, station_id, evse_id, connector_number, status, started_at, stopped_at, meter_start_wh, energy_wh, id_tag)
             VALUES ($1, $2, $3, 1, $4, $5, $6, 0, $7, $8)`,
            [networkId, stationId, evseId, r.status, r.started_at, r.stopped_at, r.energy_wh, r.id_tag],
        );
    };
    const outage = (evseId: string, kind: string, startedAgoH: number, endedAgoH: number | null) => t.db.query(
        `INSERT INTO charger_outages (evse_id, kind, connector_number, started_at, ended_at, resolution) VALUES ($1, $2, $3, $4, $5, $6)`,
        [evseId, kind, kind === 'fault' ? 1 : null, new Date(now - startedAgoH * HOUR),
            endedAgoH === null ? null : new Date(now - endedAgoH * HOUR), endedAgoH === null ? null : 'recovered'],
    );

    beforeAll(async () => {
        t = await createTestApp();
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await t.http.post(`/api/v1${path}`).set(bearer(root)).send(body).expect(201)).body.id;
        netA = await post('/networks', { name: 'Net A', timeZone: 'Asia/Colombo' });
        const netB = await post('/networks', { name: 'Net B' });
        kottawa = await post('/stations', { networkId: netA, name: 'Kottawa' });
        galle = await post('/stations', { networkId: netA, name: '=Galle' }); // a name a spreadsheet would run as a formula
        kandy = await post('/stations', { networkId: netB, name: 'Kandy' });
        const charger = (stationId: string, identity: string, name: string) => post('/evses', {
            stationId, protocol: 'OCPP_1_6_J', protocolIdentity: identity, vendor: 'SETEC', model: 'EVC', name,
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60 }],
        });
        bay1 = await charger(kottawa, 'k1', 'Bay 1');
        bay2 = await charger(kottawa, 'k2', 'Bay 2');
        galle1 = await charger(galle, 'g1', 'Galle 1'); // never connects
        const kandy1 = await charger(kandy, 'y1', 'Kandy 1');
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', role: 'NETWORK_ADMIN', networkId: netA });
        stationAdmin = await inviteAndActivate(t, root, { email: 'kottawa@plugev.test', role: 'STATION_ADMIN', stationId: kottawa });

        // registered 10 days ago, so the whole report period counts
        await t.db.query(`UPDATE evses SET created_at = now() - interval '10 days'`);
        for (const id of ['k1', 'k2', 'y1']) await send(id, [{ type: 'connected', protocol: 'ocpp1.6-json' }]);

        // Bay 1: two finished sessions (10 and 5 kWh, 1 h each) and one charging now; Bay 2: one of 2 kWh;
        // Kandy: one of 7 kWh; one 3 days ago, outside the period
        await session(bay1, kottawa, netA, {});
        await session(bay1, kottawa, netA, { energy_wh: 5000, id_tag: 'CARD2' });
        await session(bay1, kottawa, netA, { status: 'active', started_at: new Date(now - HOUR / 2), stopped_at: null, energy_wh: null });
        await session(bay2, kottawa, netA, { energy_wh: 2000 });
        await session(kandy1, kandy, netB, { energy_wh: 7000 });
        await session(bay1, kottawa, netA, { started_at: new Date(now - 72 * HOUR), stopped_at: new Date(now - 71 * HOUR), energy_wh: 99000 });

        // Bay 1: offline 2 h (ended), a fault of 1 h (ended); offline for the last 30 min (still open).
        // Bay 2: offline 30 h ago to 23 h ago (only the last hour falls in the period)
        await outage(bay1, 'offline', 6, 4);
        await outage(bay1, 'fault', 3, 2);
        await outage(bay1, 'offline', 0.5, null);
        await outage(bay2, 'offline', 30, 23);
    });
    afterAll(() => t.close());

    it('sums energy per station, per charger and per day, within a Network Admin\'s network', async () => {
        const byStation = await report(netAdmin, 'energy');
        expect(byStation.groupBy).toBe('station');
        expect(byStation.rows).toEqual([
            { network: 'Net A', station: '=Galle', sessions: 0, energyKwh: 0, hours: 0, avgKwh: null, avgMinutes: null },
            { network: 'Net A', station: 'Kottawa', sessions: 4, energyKwh: 17, hours: 3, avgKwh: 5.667, avgMinutes: 60 },
        ]);
        expect(byStation.totals).toMatchObject({ network: 'Total', sessions: 4, energyKwh: 17 });

        const byCharger = await report(netAdmin, 'energy', { groupBy: 'charger' });
        expect(byCharger.rows.map((r: { charger: string; energyKwh: number }) => `${r.charger}: ${r.energyKwh}`))
            .toEqual(['Galle 1: 0', 'Bay 1: 15', 'Bay 2: 2']);

        const byDay = await report(root, 'energy', { groupBy: 'day' });
        expect(byDay.columns[0]).toEqual({ key: 'date', label: 'Date', type: 'date' });
        expect(byDay.totals).toMatchObject({ date: 'Total', sessions: 5, energyKwh: 24 });

        const oneCharger = await report(netAdmin, 'energy', { evseId: bay2 });
        expect(oneCharger.totals).toMatchObject({ sessions: 1, energyKwh: 2 });
    });

    it('lists sessions in the station\'s local time, with a status filter; a Station Admin sees only their station', async () => {
        const all = await report(netAdmin, 'sessions');
        expect(all.totalRows).toBe(4);
        expect(all.totals).toMatchObject({ started: '4 sessions', energyKwh: 17 });
        const first = all.rows[0];
        expect(first).toMatchObject({ station: 'Kottawa', charger: 'Bay 1', chargerId: 'k1', status: 'active', stopped: null, energyKwh: null });
        // Asia/Colombo is UTC+05:30
        const local = new Date(now - HOUR / 2 + 5.5 * HOUR).toISOString();
        expect(first.started).toBe(`${local.slice(0, 10)} ${local.slice(11, 16)}`);

        const done = await report(netAdmin, 'sessions', { status: 'completed' });
        expect(done.totalRows).toBe(3);

        const mine = await report(stationAdmin, 'energy', { groupBy: 'charger' });
        expect(mine.rows.map((r: { charger: string }) => r.charger)).toEqual(['Bay 1', 'Bay 2']);
        const theirs = await report(stationAdmin, 'sessions', { stationId: kandy });
        expect(theirs.totalRows).toBe(0);
    });

    it('reports uptime, outages and time to repair per charger', async () => {
        const r = await report(netAdmin, 'uptime');
        const rows = Object.fromEntries(r.rows.map((x: { charger: string }) => [x.charger, x]));
        expect(rows['Bay 1']).toMatchObject({ offlineCount: 2, faultCount: 1, faultMinutes: 60, open: 1, mttrMinutes: 90, longestMinutes: 120 });
        expect(rows['Bay 1'].offlineMinutes).toBeCloseTo(150, 0);
        expect(rows['Bay 1'].uptime).toBeCloseTo(100 * (1 - 2.5 / 24), 1);
        expect(rows['Bay 2']).toMatchObject({ offlineCount: 1, open: 0 });
        expect(rows['Bay 2'].offlineMinutes).toBeCloseTo(60, 0);
        expect(rows['Galle 1']).toMatchObject({ state: 'Never connected', uptime: null, offlineCount: 0 });
        expect(r.totals).toMatchObject({ offlineCount: 3, faultCount: 1, open: 1 });
        expect(r.rows.map((x: { network: string }) => x.network)).not.toContain('Net B');
        expect(galle1).toBeDefined();
    });

    it('exports CSV for Network and Super Admins, records each export, and refuses Station Admins', async () => {
        const res = await t.http.get('/api/v1/reports/energy/export').query({ ...period, groupBy: 'station' }).set(bearer(netAdmin)).expect(200);
        expect(res.headers['content-type']).toMatch(/^text\/csv/);
        expect(res.headers['content-disposition']).toMatch(/attachment; filename="plugev-energy-by-station-.*\.csv"/);
        const lines = res.text.replace(/^﻿/, '').trimEnd().split('\r\n');
        expect(lines[0]).toBe('Network,Station,Sessions,Energy (kWh),Charging time (h),Average per session (kWh),Average duration (min)');
        expect(lines.slice(1)).toEqual(["Net A,'=Galle,0,0,0,,", 'Net A,Kottawa,4,17,3,5.667,60']);
        expect(res.text.charCodeAt(0)).toBe(0xfeff);

        const audit = (await t.http.get('/api/v1/audit-logs').query({ area: 'report' }).set(bearer(netAdmin)).expect(200)).body;
        expect(audit.items[0]).toMatchObject({ action: 'report.export', resourceId: 'energy', resourceName: 'Energy report', networkId: netA, outcome: 'success' });
        expect(audit.items[0].details).toMatchObject({ groupBy: 'station', rows: 2 });

        const sessions = await t.http.get('/api/v1/reports/sessions/export').query(period).set(bearer(root)).expect(200);
        expect(sessions.text.trimEnd().split('\r\n')).toHaveLength(1 + 5);

        await t.http.get('/api/v1/reports/sessions/export').query(period).set(bearer(stationAdmin)).expect(403);
    });

    it('checks the period and the report kind', async () => {
        await report(root, 'energy', { from: period.to, to: period.from }, 400);
        await report(root, 'energy', { from: '2025-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' }, 400);
        await report(root, 'energy', { groupBy: 'week' }, 400);
        await report(root, 'revenue', {}, 400);
        await t.http.get('/api/v1/reports/energy').set(bearer(root)).expect(400);
        expect(kottawa && galle).toBeTruthy();
    });
});
