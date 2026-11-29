import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { openLive, type LiveChange, type LiveMessage, type LiveStatus } from '../api/live';
import { useAuth } from '../auth/AuthProvider';

interface LiveState {
    status: LiveStatus;
    subscribe(listener: (m: LiveMessage) => void): () => void;
}

// without a provider (e.g. a page rendered on its own) nothing is live, so pages fall back to re-reading on a timer
const NOT_LIVE: LiveState = { status: 'offline', subscribe: () => () => undefined };
const LiveContext = createContext<LiveState>(NOT_LIVE);

/** One live stream for the signed-in portal (FR MON 005). */
export function LiveProvider({ children }: { children: ReactNode }) {
    const { can, me } = useAuth();
    const wanted = !!me && (can('evse.read') || can('session.read'));
    const [status, setStatus] = useState<LiveStatus>(wanted ? 'connecting' : 'offline');
    const listeners = useRef(new Set<(m: LiveMessage) => void>());
    const [value] = useState<Omit<LiveState, 'status'>>(() => ({
        subscribe(listener) {
            listeners.current.add(listener);
            return () => listeners.current.delete(listener);
        },
    }));

    useEffect(() => {
        if (!wanted) {
            setStatus('offline');
            return;
        }
        return openLive(
            (m) => listeners.current.forEach((l) => l(m)),
            setStatus,
        );
    }, [wanted, me?.id]);

    return <LiveContext.Provider value={{ status, subscribe: value.subscribe }}>{children}</LiveContext.Provider>;
}

export function useLiveStatus(): LiveStatus {
    return useContext(LiveContext).status;
}

// changes often come in a burst (status, meter reading, session): re-read once for all of them
const DEBOUNCE_MS = 400;

/**
 * Re-reads what a page shows when it changes.
 * - `match`: which changes concern the page.
 * - `fallbackMs`: re-read this often while live updates are not arriving (null: not at all).
 * - `liveMs`: re-read this often even while they are (for things that change with time alone).
 * Re-reads are skipped while the tab is hidden; after a resync (changes may have been missed) the page re-reads at once.
 */
export function useLiveRefresh(
    match: (c: LiveChange) => boolean,
    refresh: () => void,
    { fallbackMs = null, liveMs = null, enabled = true }: { fallbackMs?: number | null; liveMs?: number | null; enabled?: boolean } = {},
): void {
    const { status, subscribe } = useContext(LiveContext);
    const latest = useRef({ match, refresh });
    latest.current = { match, refresh };

    useEffect(() => {
        if (!enabled) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const soon = () => {
            timer ??= setTimeout(() => {
                timer = null;
                latest.current.refresh();
            }, DEBOUNCE_MS);
        };
        const unsubscribe = subscribe((m) => {
            if (m.type === 'resync' || latest.current.match(m.change)) soon();
        });
        return () => {
            unsubscribe();
            if (timer) clearTimeout(timer);
        };
    }, [enabled, subscribe]);

    const every = status === 'live' ? liveMs : fallbackMs;
    useEffect(() => {
        if (!enabled || !every) return;
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') latest.current.refresh();
        }, every);
        return () => clearInterval(timer);
    }, [enabled, every]);
}
