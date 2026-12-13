// Live updates from plugev-api (GET /live, Server-Sent Events).
//
// - The stream carries ids only ("this charger changed"); pages re-read what they show through the normal endpoints.
// - It is read with fetch, not EventSource, so the access token goes in the Authorization header, never in the URL.
// - It reconnects by itself with a growing delay. After any gap it announces a resync, because changes made meanwhile
//   were not announced.
// - It closes while the tab has been hidden for a minute (browsers allow only a few connections per server), and
//   opens again when the tab is shown.

import { API_URL, refreshAccessToken } from './client';
import { session } from './session';

export type LiveStatus = 'connecting' | 'live' | 'offline';

export interface LiveChange {
    /** notification: one of my own notifications (the server sends those only to their user). */
    kind: 'charger' | 'session' | 'command' | 'notification' | 'ticket';
    evseId: string | null;
    stationId: string;
    networkId: string;
    /** The session, command, notification or ticket, for those kinds. */
    id: string | null;
}

export type LiveMessage = { type: 'change'; change: LiveChange } | { type: 'resync' };

const RETRY_MS = [1000, 2000, 5000, 10000, 30000];
const HIDDEN_CLOSE_MS = 60_000;

/** Splits a Server-Sent Events stream into (event, data) pairs. */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: string, data: string) => void): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            let event = 'message';
            const data: string[] = [];
            for (const line of block.split('\n')) {
                if (line.startsWith(':')) continue; // keepalive comment
                const colon = line.indexOf(':');
                const field = colon < 0 ? line : line.slice(0, colon);
                const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
                if (field === 'event') event = value;
                else if (field === 'data') data.push(value);
            }
            if (data.length) onEvent(event, data.join('\n'));
        }
    }
}

/**
 * Opens the live stream and keeps it open until the returned function is called. `onMessage` gets the changes,
 * `onStatus` whether they are arriving.
 */
export function openLive(onMessage: (m: LiveMessage) => void, onStatus: (s: LiveStatus) => void): () => void {
    let stopped = false;
    let abort: AbortController | null = null;
    let attempt = 0;
    let connectedBefore = false;
    let wake: (() => void) | null = null;
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
    let paused = false;

    const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
            const timer = setTimeout(done, ms);
            function done() {
                clearTimeout(timer);
                wake = null;
                resolve();
            }
            wake = done;
        });

    const onVisibility = () => {
        if (document.visibilityState === 'hidden') {
            hiddenTimer ??= setTimeout(() => {
                paused = true;
                abort?.abort();
            }, HIDDEN_CLOSE_MS);
        } else {
            if (hiddenTimer) clearTimeout(hiddenTimer);
            hiddenTimer = null;
            if (paused) {
                paused = false;
                attempt = 0;
                wake?.();
            }
        }
    };
    document.addEventListener('visibilitychange', onVisibility);

    async function connectOnce(): Promise<'again' | 'later' | 'stop'> {
        let token = session.getAccessToken() ?? (await refreshAccessToken().catch(() => null));
        if (!token) return session.hasSession() ? 'later' : 'stop';
        abort = new AbortController();
        let res: Response;
        try {
            res = await fetch(`${API_URL}/live`, {
                headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
                cache: 'no-store',
                signal: abort.signal,
            });
        } catch {
            return 'later';
        }
        if (res.status === 401) {
            await res.text().catch(() => undefined);
            token = await refreshAccessToken().catch(() => null);
            return token ? 'later' : 'stop';
        }
        // the user's roles show nothing live
        if (res.status === 403) return 'stop';
        if (!res.ok || !res.body) {
            await res.text().catch(() => undefined);
            return 'later';
        }
        let expired = false;
        try {
            await readEvents(res.body, (event, data) => {
                if (event === 'ready') {
                    attempt = 0;
                    onStatus('live');
                    if (connectedBefore) onMessage({ type: 'resync' });
                    connectedBefore = true;
                } else if (event === 'change') {
                    try {
                        onMessage({ type: 'change', change: JSON.parse(data) as LiveChange });
                    } catch {
                        // not for us
                    }
                } else if (event === 'resync') {
                    onMessage({ type: 'resync' });
                } else if (event === 'expired') {
                    expired = true;
                }
            });
        } catch {
            // the connection broke, or we closed it
        }
        // a token that ran out: reconnect at once with a fresh one
        return expired ? 'again' : 'later';
    }

    void (async () => {
        onStatus('connecting');
        while (!stopped) {
            if (paused) {
                onStatus('offline');
                await sleep(24 * 3600_000);
                continue;
            }
            const next = await connectOnce();
            if (stopped) break;
            if (next === 'stop') {
                onStatus('offline');
                break;
            }
            if (paused) continue;
            if (next === 'again') {
                onStatus('connecting');
                continue;
            }
            onStatus('offline');
            const base = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!;
            attempt++;
            await sleep(base + Math.random() * base * 0.2);
        }
    })();

    return () => {
        stopped = true;
        document.removeEventListener('visibilitychange', onVisibility);
        if (hiddenTimer) clearTimeout(hiddenTimer);
        abort?.abort();
        wake?.();
    };
}
