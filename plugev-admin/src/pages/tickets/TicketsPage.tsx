import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Plus, Search, Wrench } from 'lucide-react';
import { api, describeError } from '../../api/client';
import type { Station, Ticket, TicketPage, TicketQuery } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { Pagination } from '../../components/dialogs';
import { Alert, Button, leadIcon, SelectField, TextField } from '../../components/ui';
import { useLiveRefresh } from '../../live/LiveProvider';
import { formatDate } from '../format';
import { NewTicketDialog, type TicketDraft } from './TicketDialogs';
import { PRIORITIES, PRIORITY_BADGES, priorityLabel, STATUS_BADGES, statusLabel, ticketRef } from './ticketText';

const PAGE_SIZE = 25;
// without live updates, re-read now and then
const FALLBACK_REFRESH_MS = 30000;

type View = 'active' | 'mine' | 'closed' | 'all';

/** Where the ticket is, in words: station, and charger and connector if any. */
export function ticketWhere(t: Pick<Ticket, 'stationName' | 'chargerName' | 'connectorNumber'>, withStation = true): string {
    const charger = t.chargerName ? `${t.chargerName}${t.connectorNumber ? `, connector ${t.connectorNumber}` : ''}` : null;
    return [withStation ? t.stationName : null, charger].filter(Boolean).join(' · ') || 'The station as a whole';
}

/** A table of tickets; the charger page shows the same, without the station. */
export function TicketsTable({ tickets, showStation = true, label = 'Tickets' }: { tickets: Ticket[]; showStation?: boolean; label?: string }) {
    return (
        <table className="table" aria-label={label}>
            <thead>
                <tr>
                    <th>Ticket</th>
                    <th>Where</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Assigned to</th>
                    <th>Raised</th>
                </tr>
            </thead>
            <tbody>
                {tickets.map((t) => (
                    <tr key={t.id}>
                        <td>
                            <Link to={`/tickets/${t.id}`} className="cell-link">
                                <span className="ticket-ref">{ticketRef(t)}</span> {t.title}
                            </Link>
                        </td>
                        <td>{ticketWhere(t, showStation)}</td>
                        <td>
                            <span className={PRIORITY_BADGES[t.priority]}>{priorityLabel(t.priority)}</span>
                        </td>
                        <td>
                            <span className={STATUS_BADGES[t.status]}>{statusLabel(t.status)}</span>
                        </td>
                        <td>{t.assignee?.fullName ?? <span className="muted">Nobody yet</span>}</td>
                        <td className="nowrap">
                            {formatDate(t.createdAt)}
                            {t.createdBy && <div className="muted small">{t.createdBy.fullName}</div>}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/** Maintenance tickets (FR SUP 002): fault and repair records for the stations the user looks after. */
export function TicketsPage() {
    const { can } = useAuth();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const view = (['active', 'mine', 'closed', 'all'] as View[]).find((v) => v === params.get('view')) ?? 'active';
    const page = Math.max(1, Number(params.get('page')) || 1);
    const priority = params.get('priority') ?? '';
    const stationId = params.get('station') ?? '';
    const q = params.get('q') ?? '';
    const canManage = can('ticket.manage');

    const [search, setSearch] = useState(q);
    const [stations, setStations] = useState<Station[]>([]);
    const [data, setData] = useState<TicketPage | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [raising, setRaising] = useState<TicketDraft | null>(null);

    useEffect(() => {
        api.listStations().then((p) => setStations(p.items), () => setStations([]));
    }, []);

    const load = useCallback(
        async (quiet = false) => {
            if (!quiet) setLoading(true);
            setError(null);
            const query: TicketQuery = {
                page,
                pageSize: PAGE_SIZE,
                priority: (priority || undefined) as TicketQuery['priority'],
                stationId: stationId || undefined,
                q: q || undefined,
                status: view === 'active' || view === 'mine' ? 'active' : view === 'closed' ? 'closed' : undefined,
                assignee: view === 'mine' ? 'me' : undefined,
            };
            try {
                setData(await api.tickets(query));
            } catch (err) {
                if (!quiet) setError(describeError(err));
            } finally {
                if (!quiet) setLoading(false);
            }
        },
        [page, priority, stationId, q, view],
    );

    useEffect(() => {
        void load();
    }, [load]);
    useLiveRefresh((c) => c.kind === 'ticket', () => void load(true), { fallbackMs: FALLBACK_REFRESH_MS });

    useEffect(() => {
        if (search.trim() === q) return;
        const t = setTimeout(() => update({ q: search.trim(), page: '' }), 350);
        return () => clearTimeout(t);
    }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

    function update(changes: Record<string, string>) {
        const next = new URLSearchParams(params);
        for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
        }
        setParams(next, { replace: true });
    }

    const counts = data?.counts;
    const tabs: { view: View; label: string; count?: number }[] = [
        { view: 'active', label: 'Open', count: counts && counts.open + counts.inProgress },
        { view: 'mine', label: 'Assigned to me', count: counts?.mine },
        { view: 'closed', label: 'Closed', count: counts?.closed },
        { view: 'all', label: 'All' },
    ];
    const filtered = !!(priority || stationId || q);

    return (
        <>
            <div className="page-title">
                <h1>Maintenance</h1>
                <p>Fault and repair tickets for the chargers you look after</p>
            </div>

            <div className="tabs" role="tablist">
                {tabs.map((t) => (
                    <button key={t.view} type="button" role="tab" className="tab" aria-selected={view === t.view} onClick={() => update({ view: t.view === 'active' ? '' : t.view, page: '' })}>
                        {t.label}
                        {t.count !== undefined && <span className="tab-count">{t.count}</span>}
                    </button>
                ))}
            </div>

            <section className="widget" aria-labelledby="tickets-title">
                <div className="widget-head">
                    <h2 className="widget-title" id="tickets-title">
                        <Wrench size={20} aria-hidden /> Tickets
                    </h2>
                    {canManage && (
                        <Button onClick={() => setRaising(stationId ? { stationId } : {})}>
                            <Plus size={18} aria-hidden /> Raise ticket
                        </Button>
                    )}
                </div>

                <div className="toolbar">
                    <div className="grow">
                        <TextField label="Search" type="search" value={search} onChange={setSearch} icon={leadIcon(Search)} placeholder="Title or number, e.g. T-12" />
                    </div>
                    <div className="narrow">
                        <SelectField label="Priority" value={priority} onChange={(v) => update({ priority: v, page: '' })} placeholder="Any" options={PRIORITIES} />
                    </div>
                    {stations.length > 1 && (
                        <div className="narrow">
                            <SelectField
                                label="Station"
                                value={stationId}
                                onChange={(v) => update({ station: v, page: '' })}
                                placeholder="All stations"
                                options={stations.map((s) => ({ value: s.id, label: s.name }))}
                            />
                        </div>
                    )}
                </div>

                {error && (
                    <Alert kind="error">
                        {error}{' '}
                        <Button variant="link" onClick={() => void load()}>
                            Try again
                        </Button>
                    </Alert>
                )}

                <div className="table-wrap">
                    {data && <TicketsTable tickets={data.items} />}
                    {loading && !data && (
                        <div className="empty">
                            <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />
                        </div>
                    )}
                    {data && data.items.length === 0 && (
                        <div className="empty">
                            {filtered
                                ? 'No tickets match these filters.'
                                : view === 'mine'
                                  ? 'Nothing assigned to you.'
                                  : view === 'closed'
                                    ? 'No closed tickets yet.'
                                    : 'No open tickets.'}
                        </div>
                    )}
                </div>
                {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} loading={loading} onPage={(p) => update({ page: p > 1 ? String(p) : '' })} />}
            </section>

            {raising && <NewTicketDialog draft={raising} onClose={() => setRaising(null)} onCreated={(t) => navigate(`/tickets/${t.id}`)} />}
        </>
    );
}
