import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, CheckCircle2, Info, MessageSquare, Pencil, Play, RotateCcw } from 'lucide-react';
import { api, ApiError, describeError } from '../../api/client';
import type { TicketDetail, TicketPerson, TicketPriority } from '../../api/types';
import { Alert, Button, SelectField, TextAreaField } from '../../components/ui';
import { useLiveRefresh } from '../../live/LiveProvider';
import { formatDateTime } from '../format';
import { outageLabel } from '../stations/chargers/Outages';
import { CloseTicketDialog, EditTicketDialog } from './TicketDialogs';
import { ticketWhere } from './TicketsPage';
import { categoryLabel, eventText, PRIORITIES, PRIORITY_BADGES, priorityLabel, STATUS_BADGES, statusLabel, ticketRef } from './ticketText';

// without live updates, re-read now and then
const FALLBACK_REFRESH_MS = 30000;

/** One maintenance ticket: what, where, who, and its timeline of changes and comments (FR SUP 002). */
export function TicketDetailPage() {
    const { ticketId = '' } = useParams();
    const [ticket, setTicket] = useState<TicketDetail | null>(null);
    const [assignees, setAssignees] = useState<TicketPerson[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [notFound, setNotFound] = useState(false);
    const [busy, setBusy] = useState(false);
    const [dialog, setDialog] = useState<'edit' | 'close' | null>(null);
    const [comment, setComment] = useState('');

    const load = useCallback(
        async (quiet = false) => {
            try {
                setTicket(await api.getTicket(ticketId));
                setError(null);
            } catch (err) {
                if (err instanceof ApiError && err.status === 404) setNotFound(true);
                else if (!quiet) setError(describeError(err));
            }
        },
        [ticketId],
    );

    useEffect(() => {
        void load();
    }, [load]);
    useLiveRefresh((c) => c.kind === 'ticket' && c.id === ticketId, () => void load(true), { fallbackMs: FALLBACK_REFRESH_MS });

    const stationId = ticket?.stationId;
    const canManage = ticket?.canManage ?? false;
    useEffect(() => {
        if (stationId && canManage) api.ticketAssignees(stationId).then(setAssignees, () => setAssignees([]));
    }, [stationId, canManage]);

    async function act(fn: () => Promise<TicketDetail>) {
        setBusy(true);
        setActionError(null);
        try {
            setTicket(await fn());
            return true;
        } catch (err) {
            setActionError(describeError(err));
            return false;
        } finally {
            setBusy(false);
        }
    }

    if (notFound) {
        return (
            <div className="widget" style={{ maxWidth: 560 }}>
                <h1>Ticket not found</h1>
                <p className="muted">It does not exist, or it belongs to a station you do not look after.</p>
                <Link to="/tickets">Back to Maintenance</Link>
            </div>
        );
    }

    const t = ticket;
    // the assignee may since have lost access to the station: still show them
    const assigneeOptions = [...assignees, ...(t?.assignee && !assignees.some((a) => a.id === t.assignee!.id) ? [t.assignee] : [])];

    return (
        <>
            <Link to="/tickets" className="back-link">
                <ArrowLeft size={16} aria-hidden /> Maintenance
            </Link>
            {error && <Alert kind="error">{error}</Alert>}
            {!t ? (
                !error && <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />
            ) : (
                <>
                    <div className="page-title">
                        <h1>
                            <span className="ticket-ref">{ticketRef(t)}</span> {t.title}
                        </h1>
                        <p>
                            <span className={STATUS_BADGES[t.status]}>{statusLabel(t.status)}</span>{' '}
                            <span className={PRIORITY_BADGES[t.priority]}>{priorityLabel(t.priority)}</span> · {categoryLabel(t.category)} ·{' '}
                            {t.stationName} · {t.networkName}
                        </p>
                    </div>

                    {actionError && <Alert kind="error">{actionError}</Alert>}

                    <div className="grid">
                        <section className="widget" aria-labelledby="ticket-info">
                            <h2 className="widget-title" id="ticket-info">
                                <Info size={20} aria-hidden /> Ticket
                            </h2>
                            {t.description ? <p className="ticket-description">{t.description}</p> : <p className="muted">No description.</p>}
                            <dl className="details">
                                <dt>Station</dt>
                                <dd>
                                    <Link to={`/stations/${t.stationId}`}>{t.stationName}</Link>
                                </dd>
                                <dt>Charger</dt>
                                <dd>
                                    {t.evseId ? (
                                        <Link to={`/stations/chargers/${t.evseId}`}>{ticketWhere(t, false)}</Link>
                                    ) : (
                                        <span className="muted">{t.chargerId ? 'Removed' : 'The station as a whole'}</span>
                                    )}
                                </dd>
                                {t.outage && (
                                    <>
                                        <dt>Outage</dt>
                                        <dd>
                                            {outageLabel({ kind: t.outage.kind, connectorNumber: t.connectorNumber })} since {formatDateTime(t.outage.startedAt)}
                                            <div className="muted small">{t.outage.endedAt ? `Ended ${formatDateTime(t.outage.endedAt)}` : 'Still ongoing'}</div>
                                        </dd>
                                    </>
                                )}
                                <dt>Raised</dt>
                                <dd>
                                    {formatDateTime(t.createdAt)}
                                    {t.createdBy && ` by ${t.createdBy.fullName}`}
                                </dd>
                                {t.closedAt && (
                                    <>
                                        <dt>Closed</dt>
                                        <dd>
                                            {formatDateTime(t.closedAt)}
                                            {t.closedBy && ` by ${t.closedBy.fullName}`}
                                        </dd>
                                        <dt>What was done</dt>
                                        <dd className="ticket-description">{t.resolution}</dd>
                                    </>
                                )}
                            </dl>
                            {canManage && (
                                <div className="row" style={{ marginTop: 14 }}>
                                    <Button variant="secondary" onClick={() => setDialog('edit')} disabled={busy}>
                                        <Pencil size={16} aria-hidden /> Edit
                                    </Button>
                                </div>
                            )}
                        </section>

                        <section className="widget" aria-labelledby="ticket-work">
                            <h2 className="widget-title" id="ticket-work">
                                <Play size={20} aria-hidden /> Progress
                            </h2>
                            {canManage ? (
                                <>
                                    <SelectField
                                        label="Assigned to"
                                        value={t.assignee?.id ?? ''}
                                        onChange={(v) => void act(() => api.updateTicket(t.id, { assigneeId: v || null }))}
                                        placeholder="Nobody yet"
                                        options={assigneeOptions.map((a) => ({ value: a.id, label: a.fullName }))}
                                        disabled={busy}
                                        hint="The person assigned gets an email."
                                    />
                                    <SelectField
                                        label="Priority"
                                        value={t.priority}
                                        onChange={(v) => void act(() => api.updateTicket(t.id, { priority: v as TicketPriority }))}
                                        options={PRIORITIES}
                                        disabled={busy}
                                    />
                                    <div className="row">
                                        {t.status === 'open' && (
                                            <Button variant="secondary" onClick={() => void act(() => api.updateTicket(t.id, { status: 'in_progress' }))} disabled={busy}>
                                                <Play size={16} aria-hidden /> Start work
                                            </Button>
                                        )}
                                        {t.status !== 'closed' ? (
                                            <Button onClick={() => setDialog('close')} disabled={busy}>
                                                <CheckCircle2 size={16} aria-hidden /> Close ticket
                                            </Button>
                                        ) : (
                                            <Button variant="secondary" onClick={() => void act(() => api.updateTicket(t.id, { status: 'open' }))} disabled={busy}>
                                                <RotateCcw size={16} aria-hidden /> Reopen
                                            </Button>
                                        )}
                                    </div>
                                </>
                            ) : (
                                <dl className="details">
                                    <dt>Assigned to</dt>
                                    <dd>{t.assignee?.fullName ?? 'Nobody yet'}</dd>
                                    <dt>Priority</dt>
                                    <dd>{priorityLabel(t.priority)}</dd>
                                </dl>
                            )}
                        </section>
                    </div>

                    <section className="widget" aria-labelledby="ticket-timeline">
                        <h2 className="widget-title" id="ticket-timeline">
                            <MessageSquare size={20} aria-hidden /> Timeline
                        </h2>
                        <ol className="timeline" aria-label="Timeline">
                            {t.events.map((e) => (
                                <li key={e.id} className={e.kind === 'comment' ? 'timeline-comment' : undefined}>
                                    <div>
                                        <strong>{e.user?.fullName ?? 'System'}</strong> {eventText(e)}
                                        <span className="muted small"> · {formatDateTime(e.at)}</span>
                                    </div>
                                    {e.body && <p className="ticket-description">{e.body}</p>}
                                </li>
                            ))}
                        </ol>
                        {canManage && (
                            <form
                                className="timeline-form"
                                onSubmit={async (ev: FormEvent) => {
                                    ev.preventDefault();
                                    if (!comment.trim()) return;
                                    if (await act(() => api.commentTicket(t.id, comment.trim()))) setComment('');
                                }}
                            >
                                <TextAreaField label="Add a comment" value={comment} onChange={setComment} maxLength={4000} />
                                <Button type="submit" variant="secondary" loading={busy} disabled={!comment.trim()}>
                                    Comment
                                </Button>
                            </form>
                        )}
                    </section>

                    {dialog === 'edit' && (
                        <EditTicketDialog
                            ticket={t}
                            onClose={() => setDialog(null)}
                            onSaved={(x) => {
                                setTicket(x);
                                setDialog(null);
                            }}
                        />
                    )}
                    {dialog === 'close' && (
                        <CloseTicketDialog
                            ticket={t}
                            onClose={() => setDialog(null)}
                            onClosed={(x) => {
                                setTicket(x);
                                setDialog(null);
                            }}
                        />
                    )}
                </>
            )}
        </>
    );
}
