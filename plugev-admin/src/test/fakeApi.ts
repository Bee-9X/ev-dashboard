import { vi } from 'vitest';
import type { Dashboard, Me } from '../api/types';

const NONE = { available: 0, in_use: 0, faulted: 0, unavailable: 0, offline: 0, unknown: 0, disabled: 0 };
export const EMPTY_DASHBOARD: Dashboard = {
    generatedAt: '2026-12-13T08:00:00Z', networks: null, stations: 0,
    chargers: { total: 0, online: 0, offline: 0, neverConnected: 0, disabled: 0 },
    connectors: { ...NONE, total: 0 },
    sessions: { active: 0, powerKw: 0, today: 0, month: 0, energyTodayKwh: 0, energyMonthKwh: 0 },
    openOutages: 0, attention: [], attentionTotal: 0, stationsOnMap: [],
};

type Reply = { status?: number; body?: unknown; stream?: ReadableStream<Uint8Array> };
export type Handler = (body: any, init: RequestInit, url: URL) => Reply | Promise<Reply>;

/**
 * Replaces fetch with a tiny fake of plugev-api. Routes are "METHOD /path" (path after /api/v1).
 * Returns the mock so tests can inspect calls.
 */
export function fakeApi(routes: Record<string, Handler>) {
    const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api\/v1/, '');
        const key = `${init.method ?? 'GET'} ${path}`;
        const handler = routes[key];
        // pages work without live updates (they re-read on a timer): tests that want them pass liveStream().handler
        if (!handler && key === 'GET /live') return new Response(null, { status: 503 });
        // the alert bell and a charger's outages, for tests about something else: nothing to show
        if (!handler && (key === 'GET /notifications' || /^GET \/evses\/[^/]+\/outages$/.test(key))) {
            const empty = { items: [], page: 1, pageSize: 10, total: 0, unread: 0 };
            return new Response(JSON.stringify(empty), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        // the home page's overview, for tests about something else: an empty platform
        if (!handler && key === 'GET /dashboard') {
            return new Response(JSON.stringify(EMPTY_DASHBOARD), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (!handler) throw new Error(`fakeApi: no route for ${key}`);
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        const res = await handler(body, init, url);
        const status = res.status ?? 200;
        if (res.stream) return new Response(res.stream, { status, headers: { 'Content-Type': 'text/event-stream' } });
        return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    vi.stubGlobal('fetch', fn);
    return fn;
}

export const apiError = (status: number, code: string, message = code) => ({
    status,
    body: { error: { code, message, correlationId: 'test-correlation' } },
});

export const tokens = (n = 1) => ({
    tokenType: 'Bearer',
    accessToken: `access-${n}`,
    expiresIn: 900,
    refreshToken: `refresh-${n}`,
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});

export const ME: Me = {
    id: 'u1',
    email: 'ada@plugev.test',
    fullName: 'Ada Lovelace',
    phone: null,
    status: 'active',
    mfaEnabled: true,
    mfaRequired: true,
    lastLoginAt: '2026-11-22T08:00:00.000Z',
    createdAt: '2026-11-01T08:00:00.000Z',
    roles: [{ assignmentId: 'a1', role: 'SUPER_ADMIN', networkId: null, stationId: null, effectiveFrom: '2026-11-01T08:00:00.000Z' }],
    permissions: ['user.read', 'user.create'],
};

export function authHeader(init: RequestInit): string | undefined {
    return (init.headers as Record<string, string> | undefined)?.Authorization;
}

/** A fake GET /live: an event stream that stays open; `send` pushes an event to every open one. */
export function liveStream() {
    const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
    const encoder = new TextEncoder();
    const frame = (event: string, data: unknown) => encoder.encode(`event: ${event}
data: ${JSON.stringify(data)}

`);
    const handler: Handler = (_body, init) => {
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start(c) {
                controller = c;
                open.add(c);
                c.enqueue(frame('ready', { listening: true }));
            },
            cancel() {
                open.delete(controller);
            },
        });
        init.signal?.addEventListener('abort', () => {
            open.delete(controller);
            try {
                controller.error(new DOMException('Aborted', 'AbortError'));
            } catch {
                // already closed
            }
        });
        return { stream };
    };
    return {
        handler,
        send(event: string, data: unknown) {
            for (const c of open) c.enqueue(frame(event, data));
        },
        /** Ends every open stream, as when the server goes away. */
        end() {
            for (const c of open) c.close();
            open.clear();
        },
        get openCount() {
            return open.size;
        },
    };
}
