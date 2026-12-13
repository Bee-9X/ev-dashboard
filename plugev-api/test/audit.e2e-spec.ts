import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/** The audit log as the portal reads it (spec 3.2, 11.3): names for the ids, filters, and each admin's scope. */
describe('Audit log', () => {
    let t: TestApp;
    let root: Session, netAdmin: Session, stationAdmin: Session;
    let netA: string, kottawa: string, evseId: string;

    const list = async (who: Session, query = '') => (await t.http.get(`/api/v1/audit-logs?pageSize=100${query}`).set(bearer(who)).expect(200)).body;

    beforeAll(async () => {
        t = await createTestApp();
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await t.http.post(`/api/v1${path}`).set(bearer(root)).send(body).expect(201)).body.id;
        netA = await post('/networks', { name: 'Net A' });
        const netB = await post('/networks', { name: 'Net B' });
        kottawa = await post('/stations', { networkId: netA, name: 'Kottawa' });
        await post('/stations', { networkId: netB, name: 'Kandy' });
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', role: 'NETWORK_ADMIN', networkId: netA });
        stationAdmin = await inviteAndActivate(t, root, { email: 'kottawa@plugev.test', role: 'STATION_ADMIN', stationId: kottawa });
        evseId = (await t.http.post('/api/v1/evses').set(bearer(netAdmin)).send({
            stationId: kottawa, protocol: 'OCPP_1_6_J', protocolIdentity: 'K-1', vendor: 'SETEC', model: 'EVC', name: 'Bay 1',
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60 }],
        }).expect(201)).body.id;
        await t.http.patch(`/api/v1/evses/${evseId}`).set(bearer(netAdmin)).send({ status: 'disabled' }).expect(200);
    });
    afterAll(() => t.close());

    it('names who did it, what it was done to, and where', async () => {
        const { items } = await list(root, '&action=evse.status_change');
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            actor: { fullName: expect.any(String), email: 'net@plugev.test' },
            actorRoles: ['NETWORK_ADMIN'],
            resourceType: 'evse', resourceId: evseId, resourceName: 'Bay 1',
            networkName: 'Net A', stationName: 'Kottawa', outcome: 'success',
            details: { changes: { status: { from: 'active', to: 'disabled' } } },
        });
        const [created] = (await list(root, '&action=station.create&networkId=' + netA)).items;
        expect(created).toMatchObject({ resourceName: 'Kottawa', actor: { email: 'root@plugev.test' } });
    });

    it('filters by area, by person (name or email), by station and by time', async () => {
        const evse = await list(root, '&area=evse');
        expect(evse.items.length).toBeGreaterThanOrEqual(2);
        expect(evse.items.every((a: { action: string }) => a.action.startsWith('evse.'))).toBe(true);

        const byNet = await list(root, '&actor=NET@plugev');
        expect(byNet.items.length).toBeGreaterThan(0);
        expect(byNet.items.every((a: { actor: { email: string } }) => a.actor.email === 'net@plugev.test')).toBe(true);
        expect((await list(root, '&actor=nobody_like_this')).total).toBe(0);
        expect((await list(root, '&actor=%25')).total).toBe(0); // a % is looked for, not a wildcard

        expect((await list(root, `&stationId=${kottawa}`)).items.every((a: { stationId: string }) => a.stationId === kottawa)).toBe(true);

        const now = Date.now();
        const recent = await list(root, `&from=${new Date(now - 60_000).toISOString()}&to=${new Date(now + 60_000).toISOString()}`);
        expect(recent.total).toBe((await list(root)).total);
        expect((await list(root, `&to=${new Date(now - 3600_000).toISOString()}`)).total).toBe(0);

        await t.http.get('/api/v1/audit-logs?area=nonsense').set(bearer(root)).expect(400);
        await t.http.get('/api/v1/audit-logs?from=yesterday').set(bearer(root)).expect(400);
    });

    it('shows a Network Admin only their network; Station Admins cannot read it', async () => {
        const mine = await list(netAdmin);
        expect(mine.total).toBeGreaterThan(0);
        expect(mine.items.every((a: { networkId: string }) => a.networkId === netA)).toBe(true);
        expect(mine.items.some((a: { networkName: string }) => a.networkName === 'Net B')).toBe(false);
        await t.http.get('/api/v1/audit-logs').set(bearer(stationAdmin)).expect(403);
    });
});
