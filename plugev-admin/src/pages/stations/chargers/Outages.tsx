import { useCallback, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { api, describeError } from '../../../api/client';
import type { Outage, Page } from '../../../api/types';
import { Pagination } from '../../../components/dialogs';
import { Alert, Button } from '../../../components/ui';
import { useLiveRefresh } from '../../../live/LiveProvider';
import { formatDateTime } from '../../format';
import { formatDuration } from '../sessions/sessionFormat';

// outages start and end with the charger's live state; without live updates, re-read now and then
const FALLBACK_REFRESH_MS = 30000;
// an ongoing outage's duration grows by itself
const ONGOING_REFRESH_MS = 60000;

export function outageLabel(o: Pick<Outage, 'kind' | 'connectorNumber'>): string {
    if (o.kind === 'offline') return 'Offline';
    return o.connectorNumber ? `Fault on connector ${o.connectorNumber}` : 'Fault (whole charger)';
}

/**
 * Each time the charger was offline, or a connector reported a fault: when, for how long, and why (spec 5.4).
 * Its Network Admins and Station Admins are alerted about the longer ones.
 */
export function OutagesSection({ evseId }: { evseId: string }) {
    const [page, setPage] = useState(1);
    const [data, setData] = useState<Page<Outage> | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    const load = useCallback(
        async (quiet = false) => {
            if (!quiet) setLoading(true);
            setError(null);
            try {
                setData(await api.outagesPage(evseId, { page, pageSize: 10 }));
            } catch (err) {
                if (!quiet) setError(describeError(err));
            } finally {
                if (!quiet) setLoading(false);
            }
        },
        [evseId, page],
    );

    useEffect(() => {
        void load();
    }, [load]);

    const ongoing = data?.items.some((o) => !o.endedAt) ?? false;
    useLiveRefresh((c) => c.kind === 'charger' && c.evseId === evseId, () => void load(true), {
        fallbackMs: FALLBACK_REFRESH_MS,
        liveMs: ongoing ? ONGOING_REFRESH_MS : null,
    });

    return (
        <section className="widget" aria-labelledby="outages-title">
            <h2 className="widget-title" id="outages-title">
                <History size={20} aria-hidden /> Outages
            </h2>
            {error && (
                <Alert kind="error">
                    {error}{' '}
                    <Button variant="link" onClick={() => void load()}>
                        Try again
                    </Button>
                </Alert>
            )}
            {data ? (
                <div className="table-wrap">
                    <table className="table" aria-label="Outages">
                        <thead>
                            <tr>
                                <th>What</th>
                                <th>Started</th>
                                <th>Ended</th>
                                <th className="num">Lasted</th>
                                <th>Details</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.items.map((o) => (
                                <tr key={o.id}>
                                    <td>
                                        <span className={`badge badge-dot ${o.endedAt ? 'badge-neutral' : 'badge-danger'}`}>{outageLabel(o)}</span>
                                    </td>
                                    <td>{formatDateTime(o.startedAt)}</td>
                                    <td>
                                        {o.endedAt ? (
                                            <>
                                                {formatDateTime(o.endedAt)}
                                                {o.resolution === 'stopped' && <div className="muted small">No longer watched: disabled</div>}
                                            </>
                                        ) : (
                                            <strong>Ongoing</strong>
                                        )}
                                    </td>
                                    <td className="num">{formatDuration(o.durationSec)}</td>
                                    <td>
                                        {o.reason ?? <span className="muted">—</span>}
                                        <div className="muted small">{o.alertedAt ? `Admins alerted ${formatDateTime(o.alertedAt)}` : 'No alert sent'}</div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {data.items.length === 0 && (
                        <div className="empty">No outages recorded. Times this charger is offline, or reports a fault, appear here.</div>
                    )}
                </div>
            ) : (
                loading && (
                    <div className="empty">
                        <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />
                    </div>
                )
            )}
            {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} loading={loading} onPage={setPage} />}
        </section>
    );
}
