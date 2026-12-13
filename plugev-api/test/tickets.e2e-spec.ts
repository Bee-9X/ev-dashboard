import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

/** Maintenance tickets (FR SUP 002): raise, assign, update and close, within each user's scope. */
describe('Maintenance tickets', () => {
    let t: TestApp;
    let root: Session, netAdmin: Session, kottawaAdmin: Session, otherNetAdmin: Session;
    let netA: string, kottawa: string, galle: string, kandy: string, bay1: string, galle1: string, outageId: string;

    const api = (who: Session) => ({
        get: (path: string, q: Record<string, string> = {}) => t.http.get(`/api/v1${path}`).query(q).set(bearer(who)),
        post: (path: string, body: object) => t.http.post(`/api/v1${path}`).set(bearer(who)).send(body),
        patch: (path: string, body: object) => t.http.patch(`/api/v1${path}`).set(bearer(who)).send(body),
    });

    beforeAll(async () => {
        t = await createTestApp();
        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        const post = async (path: string, body: object) => (await api(root).post(path, body).expect(201)).body.id;
        netA = await post('/networks', { name: 'Net A' });
        const netB = await post('/networks', { name: 'Net B' });
        kottawa = await post('/stations', { networkId: netA, name: 'Kottawa' });
        galle = await post('/stations', { networkId: netA, name: 'Galle' });
        kandy = await post('/stations', { networkId: netB, name: 'Kandy' });
        const charger = (stationId: string, identity: string, name: string) => post('/evses', {
            stationId, protocol: 'OCPP_1_6_J', protocolIdentity: identity, vendor: 'SETEC', model: 'EVC', name,
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 60 }, { connectorNumber: 2, connectorType: 'CCS2', maxPowerKw: 60 }],
        });
        bay1 = await charger(kottawa, 'k1', 'Bay 1');
        galle1 = await charger(galle, 'g1', 'Galle 1');
        netAdmin = await inviteAndActivate(t, root, { email: 'net@plugev.test', fullName: 'Nimal Perera', role: 'NETWORK_ADMIN', networkId: netA });
        kottawaAdmin = await inviteAndActivate(t, root, { email: 'kottawa@plugev.test', fullName: 'Kamal Silva', role: 'STATION_ADMIN', stationId: kottawa });
        otherNetAdmin = await inviteAndActivate(t, root, { email: 'b@plugev.test', fullName: 'Bimal', role: 'NETWORK_ADMIN', networkId: netB });
        const [o] = await t.db.query(
            `INSERT INTO charger_outages (evse_id, kind, connector_number, started_at, reason) VALUES ($1, 'fault', 2, now() - interval '1 hour', 'GroundFailure') RETURNING id`,
            [bay1],
        ) as { id: string }[];
        outageId = o!.id;
    });
    afterAll(() => t.close());

    it('raises a ticket from an outage, assigns it, and emails the assignee', async () => {
        const assignees = (await api(netAdmin).get('/tickets/assignees', { stationId: kottawa }).expect(200)).body;
        expect(assignees.map((a: { fullName: string }) => a.fullName)).toEqual(expect.arrayContaining(['Kamal Silva', 'Nimal Perera']));
        expect(assignees.map((a: { fullName: string }) => a.fullName)).not.toContain('Bimal');
        const kamal = assignees.find((a: { fullName: string }) => a.fullName === 'Kamal Silva');

        const res = await api(netAdmin).post('/tickets', {
            stationId: kottawa, outageId, category: 'fault', priority: 'high', title: '  Connector 2 ground fault  ',
            description: 'Trips on every start', assigneeId: kamal.id,
        }).expect(201);
        const ticket = res.body;
        expect(ticket).toMatchObject({
            number: 1, title: 'Connector 2 ground fault', evseId: bay1, chargerName: 'Bay 1', connectorNumber: 2, status: 'open', priority: 'high',
            stationName: 'Kottawa', networkName: 'Net A', assignee: { fullName: 'Kamal Silva' }, createdBy: { fullName: 'Nimal Perera' }, canManage: true,
        });
        expect(ticket.outage).toMatchObject({ id: outageId, kind: 'fault', endedAt: null });
        expect(ticket.events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'assigned']);
        expect(t.mail.tickets).toEqual([expect.objectContaining({ to: 'kottawa@plugev.test', number: 1, assignedBy: 'Nimal Perera' })]);
        expect(t.mail.tickets[0]!.link).toMatch(new RegExp(`/tickets/${ticket.id}$`));

        // the charger's outage list points at the ticket
        const outages = (await api(netAdmin).get(`/evses/${bay1}/outages`).expect(200)).body;
        expect(outages.items[0].ticket).toEqual({ id: ticket.id, number: 1, status: 'open' });

        const audit = (await api(netAdmin).get('/audit-logs', { area: 'ticket' }).expect(200)).body;
        expect(audit.items[0]).toMatchObject({ action: 'ticket.create', resourceName: 'T-1: Connector 2 ground fault', networkId: netA });
    });

    it('works a ticket through to closed, keeping a timeline, and can reopen it', async () => {
        const { body: created } = await api(kottawaAdmin).post('/tickets', {
            stationId: kottawa, evseId: bay1, category: 'inspection', priority: 'normal', title: 'Monthly check',
        }).expect(201);
        const path = `/tickets/${created.id}`;
        expect(created.assignee).toBeNull();

        const me = (await api(kottawaAdmin).get('/tickets/assignees', { stationId: kottawa }).expect(200)).body
            .find((a: { email: string }) => a.email === 'kottawa@plugev.test');
        t.mail.tickets = [];
        await api(kottawaAdmin).patch(path, { status: 'in_progress', assigneeId: me.id, priority: 'low' }).expect(200);
        expect(t.mail.tickets).toEqual([]); // assigned to themselves: no email
        await api(kottawaAdmin).post(`${path}/comments`, { body: 'Cable checked, looks fine' }).expect(201);

        await api(kottawaAdmin).patch(path, { status: 'closed' }).expect(400);
        const { body: closed } = await api(kottawaAdmin).patch(path, { status: 'closed', resolution: 'Inspected; no issues' }).expect(200);
        expect(closed).toMatchObject({ status: 'closed', resolution: 'Inspected; no issues', closedBy: { fullName: 'Kamal Silva' } });
        expect(closed.closedAt).not.toBeNull();
        expect(closed.events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'priority', 'assigned', 'status', 'comment', 'status']);
        expect(closed.events.at(-1)).toMatchObject({ body: 'Inspected; no issues', data: { from: 'in_progress', to: 'closed' } });

        const { body: reopened } = await api(netAdmin).patch(path, { status: 'open' }).expect(200);
        expect(reopened).toMatchObject({ status: 'open', closedAt: null, resolution: null });

        // nothing changed: no new event
        const again = (await api(netAdmin).patch(path, { status: 'open', priority: 'low' }).expect(200)).body;
        expect(again.events).toHaveLength(reopened.events.length);
    });

    it('lists tickets in scope, most urgent first, with filters and counts', async () => {
        await api(netAdmin).post('/tickets', { stationId: galle, evseId: galle1, category: 'repair', priority: 'urgent', title: 'Screen broken' }).expect(201);
        await api(root).post('/tickets', { stationId: kandy, category: 'other', priority: 'urgent', title: 'Kandy signage' }).expect(201);

        const net = (await api(netAdmin).get('/tickets').expect(200)).body;
        expect(net.items.map((x: { title: string }) => x.title)).toEqual(['Screen broken', 'Connector 2 ground fault', 'Monthly check']);
        expect(net.counts).toEqual({ open: 3, inProgress: 0, closed: 0, mine: 0 });

        const station = (await api(kottawaAdmin).get('/tickets').expect(200)).body;
        expect(station.items.map((x: { title: string }) => x.title)).toEqual(['Connector 2 ground fault', 'Monthly check']);
        expect(station.counts.mine).toBe(2);
        expect((await api(kottawaAdmin).get('/tickets', { assignee: 'me' }).expect(200)).body.total).toBe(2);
        expect((await api(netAdmin).get('/tickets', { assignee: 'none' }).expect(200)).body.items.map((x: { title: string }) => x.title)).toEqual(['Screen broken']);
        expect((await api(netAdmin).get('/tickets', { q: 'T-1' }).expect(200)).body.items.map((x: { number: number }) => x.number)).toEqual([1]);
        expect((await api(netAdmin).get('/tickets', { q: 'screen' }).expect(200)).body.total).toBe(1);
        expect((await api(root).get('/tickets', { status: 'active', priority: 'urgent' }).expect(200)).body.total).toBe(2);
        expect((await api(netAdmin).get('/tickets', { evseId: galle1 }).expect(200)).body.total).toBe(1);
    });

    it('keeps tickets within scope and checks what is raised', async () => {
        const list = (await api(netAdmin).get('/tickets').expect(200)).body;
        const galleTicket = list.items.find((x: { title: string }) => x.title === 'Screen broken');

        // a Station Admin cannot see or touch another station's ticket, nor raise one there
        await api(kottawaAdmin).get(`/tickets/${galleTicket.id}`).expect(404);
        await api(kottawaAdmin).patch(`/tickets/${galleTicket.id}`, { priority: 'low' }).expect(404);
        await api(kottawaAdmin).post('/tickets', { stationId: galle, category: 'other', priority: 'low', title: 'x' }).expect(404);
        await api(otherNetAdmin).get(`/tickets/${galleTicket.id}`).expect(404);

        // the charger, connector, outage and assignee must fit the station
        const base = { stationId: kottawa, category: 'fault', priority: 'normal', title: 'x' };
        expect((await api(netAdmin).post('/tickets', { ...base, evseId: galle1 }).expect(400)).body.error.code).toBe('INVALID_CHARGER');
        expect((await api(netAdmin).post('/tickets', { ...base, evseId: bay1, connectorNumber: 7 }).expect(400)).body.error.code).toBe('INVALID_CONNECTOR');
        expect((await api(netAdmin).post('/tickets', { ...base, stationId: galle, outageId }).expect(400)).body.error.code).toBe('INVALID_OUTAGE');
        const bimal = (await api(root).get('/tickets/assignees', { stationId: kandy }).expect(200)).body.find((a: { fullName: string }) => a.fullName === 'Bimal');
        expect((await api(netAdmin).post('/tickets', { ...base, assigneeId: bimal.id }).expect(400)).body.error.code).toBe('INVALID_ASSIGNEE');
        await api(netAdmin).post('/tickets', { ...base, priority: 'whenever' }).expect(400);
        await api(kottawaAdmin).get('/tickets/assignees', { stationId: galle }).expect(404);
    });
});
