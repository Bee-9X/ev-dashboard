import { Client } from 'pg';
import { SERVER_RESTART_REASON } from '../src/charging/charging.server';
import { LiveEvent, LiveStateEvents } from '../src/charging/live-events';
import { OutageMonitor } from '../src/outages/outage-monitor';
import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/**
 * Outages and alerts (spec 5.4, FR NOT 001, E3.4): a charger offline or a connector faulted is recorded with its
 * duration, and the charger's Network Admins and Station Admins are told, in the portal and by email.
 */
describe('Outages and alerts', () => {
    let t: TestApp;
    let monitor: OutageMonitor;
    let root: Session;
    let netAdmin: Session;
    let stationAdmin: Session;
    let otherStationAdmin: Session;
    let otherNetworkAdmin: Session;
    let evseId: string;

    const send = (events: Omit<LiveEvent, 'identity' | 'at'>[]) =>
        t.app.get(LiveStateEvents).apply(events.map(e => ({ identity: 'c1', at: new Date().toISOString(), ...e })));
    const outages = async (who: Session = root) => (await t.http.get(`/api/v1/evses/${evseId}/outages`).set(bearer(who)).expect(200)).body;
    const notifications = async (who: Session, query = '') => (await t.http.get(`/api/v1/notifications${query}`).set(bearer(who)).expect(200)).body;
    const alertTitles = () => t.mail.alerts.flatMap(m => m.items.map(i => `${m.to}: ${i.title}`)).sort();
    const pause = () => new Promise(r => setTimeout(r, 20));

    beforeAll(async () => {
        t = await createTestApp({ env: { ALERT_OFFLINE_AFTER_SEC: '60', CHARGER_OFFLINE_AFTER_SEC: '120' } });
        monitor = t.app.get(OutageMonitor);
        monitor.onApplicationShutdown(); // the tests run each check themselves
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await t.http.post(`/api/v1${path}`).set(bearer(root)).send(body).expect(201)).body.id;
        const net = await post('/networks', { name: 'Net A', timeZone: 'Asia/Colombo' });
        const other = await post('/networks', { name: 'Net B' });
        const kottawa = await post('/stations', { networkId: net, name: 'Kottawa' });
        const galle = await post('/stations', { networkId: net, name: 'Galle' });
        const kandy = await post('/stations', { networkId: other, name: 'Kandy' });
        evseId = await post('/evses', {
            stationId: kottawa, protocol: 'OCPP_1_6_J', protocolIdentity: 'c1', vendor: 'SETEC', model: 'EVC', name: 'Bay 1',
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60 }, { connectorNumber: 2, connectorType: 'CHADEMO', maxPowerKw: 50 }],
        });
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', role: 'NETWORK_ADMIN', networkId: net });
        stationAdmin = await inviteAndActivate(t, root, { email: 'kottawa@plugev.test', role: 'STATION_ADMIN', stationId: kottawa });
        otherStationAdmin = await inviteAndActivate(t, root, { email: 'galle@plugev.test', role: 'STATION_ADMIN', stationId: galle });
        otherNetworkAdmin = await inviteAndActivate(t, root, { email: 'netb@plugev.test', role: 'NETWORK_ADMIN', networkId: other });
        void kandy;
        await send([{ type: 'connected', protocol: 'ocpp1.6-json' }]);
    });
    afterAll(() => t.close());

    beforeEach(() => {
        t.mail.alerts = [];
    });

    it('records a short drop-out as an outage, without alerting anyone', async () => {
        await send([{ type: 'disconnected', reason: 'WebSocket closed' }]);
        expect(await monitor.check()).toEqual({ opened: 1, closed: 0, alerts: 0 });
        expect((await outages()).items).toEqual([
            expect.objectContaining({ kind: 'offline', connectorNumber: null, endedAt: null, resolution: null, reason: 'WebSocket closed', alertedAt: null }),
        ]);

        await pause();
        await send([{ type: 'connected', protocol: 'ocpp1.6-json' }]);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 1, alerts: 0 });
        const [o] = (await outages()).items;
        expect(o).toMatchObject({ resolution: 'recovered', alertedAt: null });
        expect(new Date(o.endedAt).getTime()).toBeGreaterThan(new Date(o.startedAt).getTime());
        expect(t.mail.alerts).toEqual([]);
        expect((await notifications(netAdmin)).total).toBe(0);
    });

    it('alerts the Network Admin and Station Admin once the charger has been offline for ALERT_OFFLINE_AFTER_SEC, once', async () => {
        const listener = new Client({ connectionString: process.env.DATABASE_URL });
        await listener.connect();
        const notices: Record<string, unknown>[] = [];
        listener.on('notification', n => notices.push(JSON.parse(n.payload!)));
        await listener.query('LISTEN plugev_live');
        try {
            await send([{ type: 'disconnected', reason: 'no message for more than 120s' }]);
            expect(await monitor.check()).toMatchObject({ opened: 1, alerts: 0 });
            await t.db.query(`UPDATE charger_outages SET started_at = now() - interval '2 minutes' WHERE ended_at IS NULL`);
            expect(await monitor.check()).toMatchObject({ alerts: 1 });
            expect(await monitor.check()).toMatchObject({ alerts: 0 }); // once

            expect(alertTitles()).toEqual(['kottawa@plugev.test: Charger offline: Bay 1', 'net@plugev.test: Charger offline: Bay 1']);
            const mail = t.mail.alerts[0].items[0];
            expect(mail.body).toMatch(/^Bay 1 at Kottawa has been offline since .*\(no message for more than 120s\)/);
            expect(mail.link).toMatch(new RegExp(`^https?://[^/]+/stations/chargers/${evseId}$`));

            const mine = await notifications(stationAdmin);
            expect(mine).toMatchObject({ total: 1, unread: 1, items: [{ kind: 'charger_offline', evseId, title: 'Charger offline: Bay 1', readAt: null }] });
            // not the admins of another station or network, and not Super Admins (they oversee everything)
            for (const s of [otherStationAdmin, otherNetworkAdmin, root]) expect((await notifications(s)).total).toBe(0);
            expect((await outages()).items[0].alertedAt).not.toBeNull();

            // each new notification is a live update for its own user only
            await new Promise(r => setTimeout(r, 100));
            const users = notices.filter(n => n.k === 'notification').map(n => n.u).sort();
            expect(users).toEqual([netAdmin.userId, stationAdmin.userId].sort());
        } finally {
            await listener.end();
        }
    });

    it('tells them again when it is back online, with how long it was away', async () => {
        await send([{ type: 'connected', protocol: 'ocpp1.6-json' }]);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 1, alerts: 1 });
        expect(alertTitles()).toEqual(['kottawa@plugev.test: Charger back online: Bay 1', 'net@plugev.test: Charger back online: Bay 1']);
        expect(t.mail.alerts[0].items[0].body).toBe('Bay 1 at Kottawa is back online after 2 min offline.');
        const [latest] = (await notifications(netAdmin)).items;
        expect(latest.kind).toBe('charger_online');
    });

    it('alerts a fault at once, and when it clears, naming the connector', async () => {
        await send([{ type: 'connector_status', connectorNumber: 2, status: 'Faulted', errorCode: 'GroundFailure', info: 'RCD tripped' }]);
        expect(await monitor.check()).toEqual({ opened: 1, closed: 0, alerts: 1 });
        expect(t.mail.alerts[0].items[0]).toMatchObject({
            title: 'Fault on Bay 1', body: expect.stringMatching(/^Connector 2 of Bay 1 at Kottawa reported a fault at .*: GroundFailure · RCD tripped\.$/),
        });
        expect((await outages()).items[0]).toMatchObject({ kind: 'fault', connectorNumber: 2, endedAt: null, reason: 'GroundFailure · RCD tripped' });

        await pause();
        t.mail.alerts = [];
        await send([{ type: 'connector_status', connectorNumber: 2, status: 'Available', errorCode: 'NoError' }]);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 1, alerts: 1 });
        expect(t.mail.alerts[0].items[0]).toMatchObject({ title: 'Fault cleared on Bay 1', body: expect.stringMatching(/^Connector 2 of Bay 1 at Kottawa no longer reports a fault\./) });
    });

    it('a user who turns alert emails off still gets them in the portal', async () => {
        expect((await t.http.get('/api/v1/notifications/preferences').set(bearer(stationAdmin)).expect(200)).body).toEqual({ email: true });
        await t.http.put('/api/v1/notifications/preferences').set(bearer(stationAdmin)).send({ email: 'no' }).expect(400);
        expect((await t.http.put('/api/v1/notifications/preferences').set(bearer(stationAdmin)).send({ email: false }).expect(200)).body).toEqual({ email: false });

        const before = (await notifications(stationAdmin)).total;
        await send([{ type: 'connector_status', connectorNumber: 0, status: 'Faulted', errorCode: 'PowerMeterFailure' }]);
        await monitor.check();
        expect(alertTitles()).toEqual(['net@plugev.test: Fault on Bay 1']);
        const mine = await notifications(stationAdmin);
        expect(mine.total).toBe(before + 1);
        expect(mine.items[0].body).toMatch(/^Bay 1 at Kottawa reported a fault at .*: PowerMeterFailure\.$/); // connector 0: the whole charger

        await t.http.put('/api/v1/notifications/preferences').set(bearer(stationAdmin)).send({ email: true }).expect(200);
    });

    it('stops watching a charger that is disabled: open outages end without a recovery alert', async () => {
        await t.http.patch(`/api/v1/evses/${evseId}`).set(bearer(root)).send({ status: 'disabled' }).expect(200);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 1, alerts: 0 });
        expect((await outages()).items[0]).toMatchObject({ kind: 'fault', connectorNumber: 0, resolution: 'stopped' });
        await send([{ type: 'disconnected', reason: 'WebSocket closed' }]);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 0, alerts: 0 });

        await t.http.patch(`/api/v1/evses/${evseId}`).set(bearer(root)).send({ status: 'active' }).expect(200);
        await pause();
        await send([
            { type: 'connected', protocol: 'ocpp1.6-json' },
            { type: 'connector_status', connectorNumber: 0, status: 'Available', errorCode: 'NoError' },
        ]);
        expect(await monitor.check()).toEqual({ opened: 0, closed: 0, alerts: 0 });
    });

    it('does not count an API restart as an outage, unless the charger stays away', async () => {
        await send([{ type: 'disconnected', reason: SERVER_RESTART_REASON }]);
        expect(await monitor.check()).toMatchObject({ opened: 0 });

        // still not back after CHARGER_OFFLINE_AFTER_SEC: an outage since the restart (and overdue for an alert)
        await t.db.query(`UPDATE evse_live_states SET disconnected_at = now() - interval '3 minutes'`);
        expect(await monitor.check()).toEqual({ opened: 1, closed: 0, alerts: 1 });
        expect((await outages()).items[0]).toMatchObject({ kind: 'offline', reason: SERVER_RESTART_REASON, endedAt: null });

        await send([{ type: 'connected', protocol: 'ocpp1.6-json' }]);
        expect(await monitor.check()).toMatchObject({ closed: 1, alerts: 1 });
    });

    it('lists a charger’s outages only to those who may see the charger, ongoing ones first', async () => {
        for (const s of [otherStationAdmin, otherNetworkAdmin]) {
            await t.http.get(`/api/v1/evses/${evseId}/outages`).set(bearer(s)).expect(404);
        }
        const page = await outages(stationAdmin);
        expect(page.total).toBe(5);
        expect(page.items.every((o: { durationSec: number }) => o.durationSec >= 0)).toBe(true);

        await send([{ type: 'connector_status', connectorNumber: 1, status: 'Faulted', errorCode: 'OverVoltage' }]);
        await monitor.check();
        expect((await outages()).items[0]).toMatchObject({ kind: 'fault', connectorNumber: 1, endedAt: null });
        expect((await t.http.get(`/api/v1/evses/${evseId}/outages?page=2&pageSize=5`).set(bearer(root)).expect(200)).body)
            .toMatchObject({ page: 2, pageSize: 5, total: 6 });
    });

    it('marks notifications read, one or all, and only the user’s own', async () => {
        const mine = await notifications(netAdmin, '?unread=true');
        expect(mine.unread).toBeGreaterThan(1);
        expect(mine.total).toBe(mine.unread);

        await t.http.patch(`/api/v1/notifications/${mine.items[0].id}/read`).set(bearer(stationAdmin)).expect(404); // someone else's
        await t.http.patch(`/api/v1/notifications/${mine.items[0].id}/read`).set(bearer(netAdmin)).expect(204);
        expect((await notifications(netAdmin)).unread).toBe(mine.unread - 1);
        expect((await notifications(netAdmin, '?unread=true')).items.map((n: { id: string }) => n.id)).not.toContain(mine.items[0].id);

        await t.http.post('/api/v1/notifications/read-all').set(bearer(netAdmin)).expect(204);
        expect(await notifications(netAdmin, '?unread=true')).toMatchObject({ total: 0, unread: 0, items: [] });
        expect((await notifications(stationAdmin)).unread).toBeGreaterThan(0); // theirs are untouched
        await t.http.get('/api/v1/notifications').expect(401);
    });

    it('hides alerts about chargers the user may no longer see', async () => {
        const me = (await t.http.get('/api/v1/users/me').set(bearer(stationAdmin)).expect(200)).body;
        await t.http.delete(`/api/v1/users/${me.id}/roles/${me.roles[0].assignmentId}`).set(bearer(root)).expect(200);
        // without a role there is no evse.read at all
        expect((await notifications(stationAdmin)).total).toBe(0);
    });
});
