import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Activity, BatteryCharging, Map as MapIcon, PlugZap, ShieldCheck, ShieldOff, TriangleAlert, UserRound, Zap } from 'lucide-react';
import { api, describeError } from '../api/client';
import type { AttentionItem, ConnectorState, Dashboard } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { Alert, Button } from '../components/ui';
import { useLiveRefresh } from '../live/LiveProvider';
import { StationsMap } from './dashboard/StationsMap';
import { formatDateTime, roleLabel, roleScope } from './format';
import { timeAgo } from './stations/equipment';

// without live updates the figures are re-read this often
const FALLBACK_REFRESH_MS = 30_000;
// power and energy of running sessions change between notices
const LIVE_REFRESH_MS = 60_000;

const BAR: { state: ConnectorState; label: string }[] = [
    { state: 'available', label: 'Available' },
    { state: 'in_use', label: 'In use' },
    { state: 'faulted', label: 'Fault' },
    { state: 'unavailable', label: 'Unavailable' },
    { state: 'offline', label: 'Offline' },
    { state: 'unknown', label: 'No status' },
    { state: 'disabled', label: 'Disabled' },
];

const PROBLEMS: Record<AttentionItem['problem'], string> = {
    fault: 'Fault',
    offline: 'Offline',
    never_connected: 'Never connected',
};

const num = (n: number, digits = 0) => n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });

export function DashboardPage() {
    const { me, can } = useAuth();
    const overview = can('station.read');
    const [data, setData] = useState<Dashboard | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            setData(await api.dashboard());
            setError(null);
        } catch (err) {
            setError(describeError(err));
        }
    }, []);
    useEffect(() => {
        if (overview) void load();
    }, [overview, load]);
    useLiveRefresh((c) => c.kind === 'charger' || c.kind === 'session', () => void load(), {
        fallbackMs: FALLBACK_REFRESH_MS,
        liveMs: LIVE_REFRESH_MS,
        enabled: overview,
    });

    if (!me) return null;
    const firstName = me.fullName.split(/\s+/)[0];

    return (
        <>
            <div className="page-title">
                <h1>Welcome back, {firstName}</h1>
                <p>PLUG EV management portal</p>
            </div>

            {error && (
                <Alert kind="error">
                    The overview could not be loaded: {error}{' '}
                    <Button variant="link" onClick={() => void load()}>
                        Try again
                    </Button>
                </Alert>
            )}

            {overview && !data && !error && (
                <div className="page-status">
                    <span className="spinner" aria-label="Loading" />
                </div>
            )}

            {overview && data && (
                <>
                    <div className="dash-top">
                        <section className="widget" aria-labelledby="map-title">
                            <h2 className="widget-title" id="map-title">
                                <MapIcon size={20} aria-hidden /> Charging stations in Sri Lanka
                            </h2>
                            <StationsMap stations={data.stationsOnMap} />
                        </section>

                        <section className="widget" aria-labelledby="live-title">
                            <h2 className="widget-title" id="live-title">
                                <Activity size={20} aria-hidden /> Live status
                            </h2>
                            <ConnectorBar data={data} />
                            <h3 className="dash-subhead">
                                <TriangleAlert size={16} aria-hidden /> Needs attention
                            </h3>
                            <AttentionTable data={data} />
                        </section>
                    </div>

                    <div className="dash-stats">
                        <StatWidget
                            icon={<BatteryCharging size={20} aria-hidden />}
                            title="Charging"
                            stats={[
                                ['Active now', num(data.sessions.active)],
                                ['Power now', `${num(data.sessions.powerKw, 1)} kW`],
                                ['Sessions today', num(data.sessions.today)],
                            ]}
                        />
                        <StatWidget
                            icon={<Zap size={20} aria-hidden />}
                            title="Energy delivered"
                            stats={[
                                ['Today', `${num(data.sessions.energyTodayKwh, 1)} kWh`],
                                ['This month', `${num(data.sessions.energyMonthKwh, 1)} kWh`],
                                ['Sessions this month', num(data.sessions.month)],
                            ]}
                        />
                        <StatWidget
                            icon={<PlugZap size={20} aria-hidden />}
                            title="Equipment"
                            stats={[
                                data.networks === null ? ['Stations', num(data.stations)] : ['Networks · stations', `${num(data.networks)} · ${num(data.stations)}`],
                                ['Chargers online', `${num(data.chargers.online)} / ${num(data.chargers.total - data.chargers.disabled)}`],
                                ['Open outages', num(data.openOutages)],
                            ]}
                        />
                    </div>
                    <p className="muted small dash-updated">
                        Today and this month count sessions by when they started, in each station's time zone. Updated {timeAgo(data.generatedAt)}.
                    </p>
                </>
            )}

            <Alert kind="info">
                The portal is moving to the new platform screen by screen. The menu items marked “Soon” follow next.
            </Alert>

            <div className="grid">
                <section className="widget" aria-labelledby="access-title">
                    <h2 className="widget-title" id="access-title">
                        <UserRound size={20} aria-hidden /> Your access
                    </h2>
                    {me.roles.length === 0 ? (
                        <p className="muted">No roles assigned yet. Ask an administrator for access.</p>
                    ) : (
                        <dl className="details">
                            {me.roles.map((r) => (
                                <div key={r.assignmentId} style={{ display: 'contents' }}>
                                    <dt>{roleLabel(r.role)}</dt>
                                    <dd>{roleScope(r)}</dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    <p className="muted" style={{ marginTop: 14, marginBottom: 0 }}>
                        {me.permissions.length} permissions
                    </p>
                </section>

                <section className="widget" aria-labelledby="security-title">
                    <h2 className="widget-title" id="security-title">
                        {me.mfaEnabled ? <ShieldCheck size={20} aria-hidden /> : <ShieldOff size={20} aria-hidden />} Account
                        security
                    </h2>
                    <dl className="details">
                        <dt>Two-step verification</dt>
                        <dd>
                            {me.mfaEnabled ? (
                                <span className="badge badge-success badge-dot">On</span>
                            ) : (
                                <span className="badge badge-warning badge-dot">Off</span>
                            )}
                        </dd>
                        <dt>Last sign-in</dt>
                        <dd>{formatDateTime(me.lastLoginAt)}</dd>
                    </dl>
                    <p style={{ marginTop: 14, marginBottom: 0 }}>
                        <Link to="/profile">Manage security settings</Link>
                    </p>
                </section>
            </div>
        </>
    );
}

/** Every connector the user may see, by what it is doing now. */
function ConnectorBar({ data }: { data: Dashboard }) {
    const total = data.connectors.total;
    if (total === 0) return <p className="muted">No connectors registered yet.</p>;
    const parts = BAR.filter((b) => data.connectors[b.state] > 0);
    return (
        <>
            <div className="status-bar" role="img" aria-label={parts.map((p) => `${data.connectors[p.state]} ${p.label.toLowerCase()}`).join(', ')}>
                {parts.map((p) => (
                    <span key={p.state} className={`state-${p.state}`} style={{ flexGrow: data.connectors[p.state] }} />
                ))}
            </div>
            <ul className="status-legend" aria-label="Connectors">
                {parts.map((p) => (
                    <li key={p.state}>
                        <span className={`legend-dot state-${p.state}`} aria-hidden />
                        <strong>{data.connectors[p.state]}</strong> {p.label}
                    </li>
                ))}
                <li className="muted">of {total} connectors</li>
            </ul>
        </>
    );
}

function AttentionTable({ data }: { data: Dashboard }) {
    if (data.attention.length === 0) {
        return <div className="empty">Nothing needs attention: every charger is online, without faults.</div>;
    }
    return (
        <>
            <div className="table-wrap">
                <table className="table" aria-label="Needs attention">
                    <thead>
                        <tr>
                            <th>Charger</th>
                            <th>Problem</th>
                            <th>Since</th>
                        </tr>
                    </thead>
                    <tbody>
                        {data.attention.map((a) => (
                            <tr key={`${a.evseId}-${a.problem}-${a.connectorNumber ?? ''}`}>
                                <td>
                                    <Link to={`/stations/chargers/${a.evseId}`} className="cell-link">
                                        {a.charger}
                                    </Link>
                                    <div className="muted small">{a.station}</div>
                                </td>
                                <td>
                                    <span className={`badge badge-dot ${a.problem === 'fault' ? 'badge-danger' : a.problem === 'offline' ? 'badge-neutral' : 'badge-warning'}`}>
                                        {PROBLEMS[a.problem]}
                                        {a.problem === 'fault' && (a.connectorNumber ? ` · connector ${a.connectorNumber}` : ' · whole charger')}
                                    </span>
                                    {a.detail && <div className="muted small">{a.detail}</div>}
                                </td>
                                <td title={a.since ? formatDateTime(a.since) : undefined}>
                                    {a.problem === 'never_connected' ? `registered ${timeAgo(a.since)}` : timeAgo(a.since)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {data.attentionTotal > data.attention.length && (
                <p className="muted small">
                    {data.attentionTotal - data.attention.length} more not shown. <Link to="/stations">See all stations</Link>
                </p>
            )}
        </>
    );
}

function StatWidget({ icon, title, stats }: { icon: ReactNode; title: string; stats: [string, string][] }) {
    const id = `stat-${title.toLowerCase().replace(/\W+/g, '-')}`;
    return (
        <section className="widget" aria-labelledby={id}>
            <h2 className="widget-title" id={id}>
                {icon} {title}
            </h2>
            <dl className="stats stat-row">
                {stats.map(([label, value]) => (
                    <div className="stat" key={label}>
                        <dt className="stat-label">{label}</dt>
                        <dd className="stat-value">{value}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}
