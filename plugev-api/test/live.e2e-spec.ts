import type { AddressInfo } from 'node:net';
import { ChargingServer } from '../src/charging/charging.server';
import { MAX_STREAMS_PER_USER } from '../src/live/live.controller';
import { bearer, createTestApp, inviteAndActivate, login, seedSuperAdmin, Session, TestApp } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createSimulator } = require('../tools/simulate-charger.js') as {
    createSimulator(o: object): { start(): Promise<void>; stop(): void; plugIn(c: number): Promise<void>; unplug(c: number): Promise<void> };
};

interface LiveEvent { event: string; data: Record<string, unknown> }

/** An open /live stream that collects its events. */
class Stream {
    readonly events: LiveEvent[] = [];
    status = 0;
    contentType: string | null = null;
    private readonly abort = new AbortController();
    private done: Promise<void> = Promise.resolve();

    static async open(base: string, token: string | null): Promise<Stream> {
        const s = new Stream();
        const res = await fetch(`${base}/api/v1/live`, {
            headers: token ? { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } : {},
            signal: s.abort.signal,
        });
        s.status = res.status;
        s.contentType = res.headers.get('content-type');
        if (res.ok && res.body) s.done = s.read(res.body);
        else await res.text();
        return s;
    }

    private async read(body: ReadableStream<Uint8Array>) {
        const decoder = new TextDecoder();
        let buffer = '';
        try {
            for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
                buffer += decoder.decode(chunk, { stream: true });
                let end: number;
                while ((end = buffer.indexOf('\n\n')) >= 0) {
                    const block = buffer.slice(0, end);
                    buffer = buffer.slice(end + 2);
                    const event = /^event: (.*)$/m.exec(block)?.[1];
                    const data = /^data: (.*)$/m.exec(block)?.[1];
                    if (event && data) this.events.push({ event, data: JSON.parse(data) });
                }
            }
        } catch {
            // aborted
        }
    }

    changes(filter: Partial<Record<string, unknown>> = {}) {
        return this.events.filter(e => e.event === 'change' && Object.entries(filter).every(([k, v]) => e.data[k] === v)).map(e => e.data);
    }

    async waitFor(what: string, test: () => boolean, ms = 5000): Promise<void> {
        const end = Date.now() + ms;
        while (!test()) {
            if (Date.now() > end) throw new Error(`timed out waiting for ${what}; got ${JSON.stringify(this.events)}`);
            await new Promise(r => setTimeout(r, 25));
        }
    }

    async close() {
        this.abort.abort();
        await this.done;
    }
}

const quiet = (ms = 700) => new Promise(r => setTimeout(r, ms));

/**
 * Live updates (FR MON 005, E3.7): the database announces changes, the API streams them to users who may see them,
 * and the portal re-reads what changed.
 */
describe('Live updates', () => {
    let t: TestApp;
    let base: string;
    let root: Session, adminA: Session, adminB: Session, stationAdmin: Session;
    let netA: string, stA: string, stA2: string;
    let evseA: string, evseA2: string;
    let ocppPort: number;
    const streams: Stream[] = [];
    const open = async (s: Session | null) => {
        const stream = await Stream.open(base, s?.accessToken ?? null);
        streams.push(stream);
        return stream;
    };

    const api = (s: Session) => ({
        post: (path: string, body: object = {}) => t.http.post(`/api/v1${path}`).set(bearer(s)).send(body),
        patch: (path: string, body: object) => t.http.patch(`/api/v1${path}`).set(bearer(s)).send(body),
    });

    beforeAll(async () => {
        t = await createTestApp({ env: { OCPP_ENABLED: 'true', OCPP_PORT: '0' } });
        ocppPort = t.app.get(ChargingServer).port!;
        await new Promise<void>(resolve => t.app.getHttpServer().listen(0, () => resolve()));
        base = `http://localhost:${(t.app.getHttpServer().address() as AddressInfo).port}`;

        await seedSuperAdmin(t.db);
        root = await login(t, 'root@plugev.test');
        netA = (await api(root).post('/networks', { name: 'Network A' }).expect(201)).body.id;
        const netB = (await api(root).post('/networks', { name: 'Network B' }).expect(201)).body.id;
        stA = (await api(root).post('/stations', { networkId: netA, name: 'A1' }).expect(201)).body.id;
        stA2 = (await api(root).post('/stations', { networkId: netA, name: 'A2' }).expect(201)).body.id;
        await api(root).post('/stations', { networkId: netB, name: 'B1' }).expect(201);
        const charger = (stationId: string, identity: string) => api(root).post('/evses', {
            stationId, protocol: 'OCPP_1_6_J', protocolIdentity: identity, vendor: 'PlugEV', model: 'Sim',
            connectors: [{ connectorNumber: 1, connectorType: 'CCS2', maxPowerKw: 50 }],
        }).expect(201).then(r => r.body.id as string);
        evseA = await charger(stA, 'LIVE-A1');
        evseA2 = await charger(stA2, 'LIVE-A2');
        adminA = await inviteAndActivate(t, root, { email: 'admin-a@plugev.test', role: 'NETWORK_ADMIN', networkId: netA });
        adminB = await inviteAndActivate(t, root, { email: 'admin-b@plugev.test', role: 'NETWORK_ADMIN', networkId: netB });
        stationAdmin = await inviteAndActivate(t, adminA, { email: 'st-a1@plugev.test', role: 'STATION_ADMIN', stationId: stA });
    });
    afterEach(async () => {
        await Promise.all(streams.splice(0).map(s => s.close()));
    });
    afterAll(() => t.close());

    it('needs a signed-in user, and answers with an event stream', async () => {
        expect((await open(null)).status).toBe(401);
        const s = await open(adminA);
        expect(s.status).toBe(200);
        expect(s.contentType).toMatch(/^text\/event-stream/);
        await s.waitFor('ready', () => s.events[0]?.event === 'ready');
        expect(s.events[0]!.data).toEqual({ listening: true });
    });

    it('streams a real charger\'s changes, as they happen, to whoever may see that charger', async () => {
        const [a, b, st] = [await open(adminA), await open(adminB), await open(stationAdmin)];
        for (const s of [a, b, st]) await s.waitFor('ready', () => s.events.length > 0);

        const sim = createSimulator({ url: `ws://localhost:${ocppPort}/ocpp/LIVE-A1`, log: () => undefined, reconnect: false, meterIntervalSec: 1 });
        try {
            await sim.start();
            await a.waitFor('the charger online', () => a.changes({ kind: 'charger', evseId: evseA }).length > 0);
            expect(a.changes({ kind: 'charger' })[0]).toEqual({ kind: 'charger', evseId: evseA, stationId: stA, networkId: netA, id: null });
            await st.waitFor('the station admin told', () => st.changes({ kind: 'charger', evseId: evseA }).length > 0);

            await sim.plugIn(1);
            await a.waitFor('the session', () => a.changes({ kind: 'session', evseId: evseA }).length > 0);
            const sessionId = a.changes({ kind: 'session' })[0]!.id as string;
            expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
            await st.waitFor('the station admin told of the session', () => st.changes({ kind: 'session', id: sessionId }).length > 0);
            // the meter readings that follow are news about the session too
            const before = a.changes({ kind: 'session', id: sessionId }).length;
            await a.waitFor('meter readings', () => a.changes({ kind: 'session', id: sessionId }).length > before, 6000);
            await sim.unplug(1);
        } finally {
            sim.stop();
        }
        await quiet();
        // another network's admin heard nothing of it
        expect(b.changes()).toEqual([]);
    });

    it('streams remote commands and their answers, and keeps other stations\' news from a Station Admin', async () => {
        const [a, st] = [await open(adminA), await open(stationAdmin)];
        for (const s of [a, st]) await s.waitFor('ready', () => s.events.length > 0);

        // A2 is in the same network, but not the station admin's station
        const cmd = (await api(adminA).post(`/evses/${evseA2}/commands/reset`, { type: 'Soft' }).expect(202)).body;
        await a.waitFor('the command', () => a.changes({ kind: 'command', id: cmd.id }).length > 0);
        expect(a.changes({ kind: 'command', id: cmd.id })[0]).toMatchObject({ evseId: evseA2, stationId: stA2 });
        await api(adminA).patch(`/evses/${evseA2}`, { name: 'Bay 2' }).expect(200);
        await a.waitFor('the edit', () => a.changes({ kind: 'charger', evseId: evseA2 }).length > 0);
        await quiet();
        expect(st.changes({ evseId: evseA2 })).toEqual([]);
    });

    it('tells the old station\'s viewers when a charger is moved away from it', async () => {
        const st = await open(stationAdmin);
        await st.waitFor('ready', () => st.events.length > 0);
        await api(adminA).patch(`/evses/${evseA}`, { stationId: stA2 }).expect(200);
        await st.waitFor('the move', () => st.changes({ kind: 'charger', evseId: evseA }).length > 0);
        expect(st.changes({ evseId: evseA })[0]).toMatchObject({ stationId: stA });
        await api(adminA).patch(`/evses/${evseA}`, { stationId: stA }).expect(200);
        await quiet(); // let the move back reach no later test
    });

    it('does not announce a charger that was only seen again, and sends one notice per change', async () => {
        const a = await open(adminA);
        await a.waitFor('ready', () => a.events.length > 0);
        await t.db.query('UPDATE evse_live_states SET last_seen_at = now(), updated_at = now() WHERE evse_id = $1', [evseA]);
        await quiet();
        expect(a.changes()).toEqual([]);

        await t.db.query(`UPDATE evse_live_states SET connection_state = 'offline', disconnected_at = now() WHERE evse_id = $1`, [evseA]);
        await t.db.query(`UPDATE evse_live_states SET disconnect_reason = 'test' WHERE evse_id = $1`, [evseA]);
        await a.waitFor('offline', () => a.changes({ evseId: evseA }).length > 0);
        await quiet();
        // two updates close together: one batch, one notice
        expect(a.changes({ evseId: evseA })).toHaveLength(1);
    });

    it('tells streams to re-read everything after it lost the database connection', async () => {
        const a = await open(adminA);
        await a.waitFor('ready', () => a.events.length > 0);
        await t.db.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'plugev-api live'`);
        await a.waitFor('resync', () => a.events.some(e => e.event === 'resync'), 8000);
        // and it hears changes again
        await api(adminA).patch(`/evses/${evseA}`, { name: 'Bay 1' }).expect(200);
        await a.waitFor('a change after reconnecting', () => a.changes({ evseId: evseA }).length > 0);
    });

    it(`limits how many streams one user may hold open (${MAX_STREAMS_PER_USER})`, async () => {
        const all = await Promise.all(Array.from({ length: MAX_STREAMS_PER_USER }, () => open(adminB)));
        expect(all.every(s => s.status === 200)).toBe(true);
        expect((await open(adminB)).status).toBe(429);
        await all[0]!.close();
        await quiet(200);
        expect((await open(adminB)).status).toBe(200);
    });
});
