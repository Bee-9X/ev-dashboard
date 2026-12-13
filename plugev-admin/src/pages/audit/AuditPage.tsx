import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ScrollText, Search } from 'lucide-react';
import { api, describeError } from '../../api/client';
import type { AuditRecord, Page } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { Pagination } from '../../components/dialogs';
import { Alert, Button, leadIcon, SelectField, TextField } from '../../components/ui';
import { formatDateTime, roleLabel } from '../format';
import { actionLabel, AREAS, dayRange, detailsSummary, OUTCOMES, resourceLink } from './auditText';

const PAGE_SIZE = 25;
const OUTCOME_BADGES: Record<AuditRecord['outcome'], string> = {
    success: 'badge badge-success badge-dot',
    denied: 'badge badge-warning badge-dot',
    failure: 'badge badge-danger badge-dot',
};

/**
 * Who did what, when and with what outcome (spec 3.2, 11.3). Super Admins see the whole platform; Network Admins see
 * what happened in their own networks.
 */
export function AuditPage() {
    const { me } = useAuth();
    const [params, setParams] = useSearchParams();
    const page = Math.max(1, Number(params.get('page')) || 1);
    const actor = params.get('actor') ?? '';
    const area = params.get('area') ?? '';
    const outcome = params.get('outcome') ?? '';
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';

    const [actorInput, setActorInput] = useState(actor);
    const [data, setData] = useState<Page<AuditRecord> | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const isSuperAdmin = me?.roles.some((r) => r.role === 'SUPER_ADMIN') ?? false;
    const badRange = !!from && !!to && from > to;

    const load = useCallback(async () => {
        if (badRange) return;
        setLoading(true);
        setError(null);
        try {
            setData(await api.auditLogs({ page, pageSize: PAGE_SIZE, actor, area, outcome, ...dayRange(from, to) }));
        } catch (err) {
            setError(describeError(err));
        } finally {
            setLoading(false);
        }
    }, [page, actor, area, outcome, from, to, badRange]);

    useEffect(() => {
        void load();
    }, [load]);

    // search as you type, after a short pause
    useEffect(() => {
        if (actorInput.trim() === actor) return;
        const t = setTimeout(() => update({ actor: actorInput.trim(), page: '' }), 350);
        return () => clearTimeout(t);
    }, [actorInput]);

    function update(changes: Record<string, string>) {
        const next = new URLSearchParams(params);
        for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
        }
        setParams(next, { replace: true });
    }

    const filtered = !!(actor || area || outcome || from || to);

    return (
        <>
            <div className="page-title">
                <h1>Audit Log</h1>
                <p>{isSuperAdmin ? 'Every change made on the platform, and who made it' : 'Every change made in your network, and who made it'}</p>
            </div>

            <section className="widget" aria-labelledby="audit-title">
                <h2 className="widget-title" id="audit-title">
                    <ScrollText size={20} aria-hidden /> Activity
                </h2>

                <div className="toolbar">
                    <div className="grow">
                        <TextField
                            label="Who"
                            type="search"
                            value={actorInput}
                            onChange={setActorInput}
                            icon={leadIcon(Search)}
                            placeholder="Name or email"
                        />
                    </div>
                    <div className="narrow">
                        <SelectField label="What" value={area} onChange={(v) => update({ area: v, page: '' })} placeholder="Everything" options={AREAS} />
                    </div>
                    <div className="narrow">
                        <SelectField label="Outcome" value={outcome} onChange={(v) => update({ outcome: v, page: '' })} placeholder="Any" options={OUTCOMES} />
                    </div>
                    <div className="date-field">
                        <TextField label="From" type="date" value={from} max={to || undefined} onChange={(v) => update({ from: v, page: '' })} />
                    </div>
                    <div className="date-field">
                        <TextField label="To" type="date" value={to} min={from || undefined} onChange={(v) => update({ to: v, page: '' })} />
                    </div>
                    {filtered && (
                        <Button
                            variant="secondary"
                            onClick={() => {
                                setActorInput('');
                                setParams(new URLSearchParams(), { replace: true });
                            }}
                        >
                            Clear
                        </Button>
                    )}
                </div>

                {badRange && <Alert kind="warning">The "From" day is after the "To" day.</Alert>}
                {error && (
                    <Alert kind="error">
                        {error}{' '}
                        <Button variant="link" onClick={() => void load()}>
                            Try again
                        </Button>
                    </Alert>
                )}

                <div className="table-wrap">
                    <table className="table" aria-label="Audit log" aria-busy={loading}>
                        <thead>
                            <tr>
                                <th>When</th>
                                <th>Who</th>
                                <th>What</th>
                                <th>Where</th>
                                <th>Outcome</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data?.items.map((r) => {
                                const link = resourceLink(r);
                                const summary = detailsSummary(r);
                                return (
                                    <tr key={r.id}>
                                        <td className="nowrap">{formatDateTime(r.occurredAt)}</td>
                                        <td>
                                            {r.actor ? (
                                                <>
                                                    <strong className="audit-actor">{r.actor.fullName}</strong>
                                                    <div className="muted small">
                                                        {r.actor.email}
                                                        {r.actorRoles.length > 0 && ` · ${r.actorRoles.map(roleLabel).join(', ')}`}
                                                    </div>
                                                </>
                                            ) : (
                                                <span className="muted">System</span>
                                            )}
                                        </td>
                                        <td>
                                            {actionLabel(r.action)}
                                            {(r.resourceName || r.resourceId) && (
                                                <div>
                                                    {link && r.resourceName ? (
                                                        <Link to={link} className="cell-link">
                                                            {r.resourceName}
                                                        </Link>
                                                    ) : (
                                                        <span className="muted">{r.resourceName ?? 'No longer exists'}</span>
                                                    )}
                                                </div>
                                            )}
                                            {summary && <div className="muted small audit-summary">{summary}</div>}
                                            <details className="audit-more">
                                                <summary>More</summary>
                                                <dl className="details small">
                                                    <dt>Action</dt>
                                                    <dd className="mono">{r.action}</dd>
                                                    <dt>Correlation ID</dt>
                                                    <dd className="mono">{r.correlationId ?? '—'}</dd>
                                                    <dt>IP address</dt>
                                                    <dd className="mono">{r.ip ?? '—'}</dd>
                                                    <dt>Details</dt>
                                                    <dd>
                                                        <pre className="audit-json">{JSON.stringify(r.details, null, 2)}</pre>
                                                    </dd>
                                                </dl>
                                            </details>
                                        </td>
                                        <td>
                                            {r.stationName ?? r.networkName ?? <span className="muted">Platform</span>}
                                            {r.stationName && r.networkName && <div className="muted small">{r.networkName}</div>}
                                        </td>
                                        <td>
                                            <span className={OUTCOME_BADGES[r.outcome]}>{OUTCOMES.find((o) => o.value === r.outcome)?.label ?? r.outcome}</span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {loading && !data && (
                        <div className="empty">
                            <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />
                        </div>
                    )}
                    {data && data.items.length === 0 && <div className="empty">{filtered ? 'Nothing matches these filters.' : 'Nothing recorded yet.'}</div>}
                </div>
                {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} loading={loading} onPage={(p) => update({ page: p > 1 ? String(p) : '' })} />}
            </section>
        </>
    );
}
