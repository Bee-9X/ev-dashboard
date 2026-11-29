import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link, useNavigate } from 'react-router';
import { Bell, CircleCheck, TriangleAlert, Wifi, WifiOff } from 'lucide-react';
import { api } from '../api/client';
import type { AppNotification, NotificationKind, NotificationPage } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { useLiveRefresh } from '../live/LiveProvider';
import { formatDateTime } from '../pages/format';
import { timeAgo } from '../pages/stations/equipment';

// without live updates the count is re-read this often
const FALLBACK_REFRESH_MS = 60_000;
const SHOWN = 8;

const ICONS: Record<NotificationKind, typeof Bell> = {
    charger_offline: WifiOff,
    charger_online: Wifi,
    charger_fault: TriangleAlert,
    fault_cleared: CircleCheck,
};

/** Closes a menu on a click outside it, or on Escape. */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void): void {
    useEffect(() => {
        if (!open) return;
        const handle = (e: MouseEvent | KeyboardEvent) => {
            if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) close();
        };
        document.addEventListener('mousedown', handle);
        document.addEventListener('keydown', handle);
        return () => {
            document.removeEventListener('mousedown', handle);
            document.removeEventListener('keydown', handle);
        };
    }, [open, ref, close]);
}

/**
 * Alerts about the chargers the user manages (offline, faults, recoveries), in the header. Network Admins and Station
 * Admins get them; they also come by email unless turned off in My Profile.
 */
export function NotificationBell() {
    const { can } = useAuth();
    const enabled = can('evse.read');
    const navigate = useNavigate();
    const [data, setData] = useState<NotificationPage | null>(null);
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useDismiss(open, ref, close);

    const load = useCallback(() => {
        api.notifications({ pageSize: SHOWN }).then(setData, () => undefined);
    }, []);

    useEffect(() => {
        if (enabled) load();
    }, [enabled, load]);
    useLiveRefresh((c) => c.kind === 'notification', load, { fallbackMs: FALLBACK_REFRESH_MS, enabled });

    if (!enabled) return null;
    const unread = data?.unread ?? 0;

    const openOne = (n: AppNotification) => {
        setOpen(false);
        if (!n.readAt) {
            setData((d) => d && { ...d, unread: Math.max(0, d.unread - 1), items: d.items.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) });
            api.markNotificationRead(n.id).catch(() => undefined);
        }
        navigate(`/stations/chargers/${n.evseId}`);
    };

    const markAll = async () => {
        await api.markAllNotificationsRead().catch(() => undefined);
        load();
    };

    return (
        <div className="user-menu notifications" ref={ref}>
            <button
                type="button"
                className="icon-btn bell"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={unread ? `Alerts, ${unread} unread` : 'Alerts'}
                onClick={() => {
                    if (!open) load();
                    setOpen((o) => !o);
                }}
            >
                <Bell size={20} aria-hidden />
                {unread > 0 && <span className="bell-count" aria-hidden>{unread > 99 ? '99+' : unread}</span>}
            </button>
            {open && (
                <div className="menu notification-menu" role="menu" aria-label="Alerts">
                    <div className="menu-header notification-head">
                        <strong>Alerts</strong>
                        {unread > 0 && (
                            <button type="button" className="btn-link small" onClick={() => void markAll()}>
                                Mark all as read
                            </button>
                        )}
                    </div>
                    {!data || data.items.length === 0 ? (
                        <p className="notification-empty">
                            No alerts. You are told here when a charger you manage goes offline or reports a fault, and when it recovers.
                        </p>
                    ) : (
                        <ul className="notification-list">
                            {data.items.map((n) => {
                                const Icon = ICONS[n.kind];
                                return (
                                    <li key={n.id}>
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className={`notification-item kind-${n.kind}${n.readAt ? '' : ' unread'}`}
                                            onClick={() => openOne(n)}
                                        >
                                            <Icon size={18} aria-hidden />
                                            <span>
                                                <strong>{n.title}</strong>
                                                <span className="notification-body">{n.body}</span>
                                                <span className="notification-time" title={formatDateTime(n.createdAt)}>
                                                    {timeAgo(n.createdAt)}
                                                    {!n.readAt && ' · new'}
                                                </span>
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    <div className="notification-foot">
                        {data && data.total > data.items.length && <span className="muted small">{data.total - data.items.length} older not shown</span>}
                        <Link to="/profile" className="small" onClick={() => setOpen(false)}>
                            Alert emails
                        </Link>
                    </div>
                </div>
            )}
        </div>
    );
}
