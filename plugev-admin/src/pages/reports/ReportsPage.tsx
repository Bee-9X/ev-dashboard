import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Download, FileBarChart } from 'lucide-react';
import { api, describeError } from '../../api/client';
import type { EnergyGroup, Network, Report, ReportKind, ReportQuery, Station } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button, SelectField, TextField } from '../../components/ui';
import { dayRange } from '../audit/auditText';
import { csvName, formatCell, GROUPS, isNumeric, PRESETS, presetDays, REPORTS, SESSION_STATUSES, type Preset } from './reportText';

/**
 * Operational reports (FR REP 001–004): energy, sessions, and charger uptime and outages, for a period, within the
 * user's networks or stations. Those allowed to export (report.export) can download each report as a CSV file.
 */
export function ReportsPage() {
    const { can } = useAuth();
    const [params, setParams] = useSearchParams();
    const available = REPORTS.filter((r) => can(r.permission));
    const asked = params.get('report') as ReportKind | null;
    const kind = available.find((r) => r.kind === asked)?.kind ?? available[0]?.kind ?? 'energy';
    const month = presetDays('month');
    const from = params.get('from') || month.from;
    const to = params.get('to') || month.to;
    const networkId = params.get('network') ?? '';
    const stationId = params.get('station') ?? '';
    const groupBy = (params.get('groupBy') as EnergyGroup | null) || 'station';
    const status = params.get('status') ?? '';
    const canExport = can('report.export');
    const canNetworks = can('network.read');

    const [networks, setNetworks] = useState<Network[]>([]);
    const [stations, setStations] = useState<Station[]>([]);
    const [report, setReport] = useState<Report | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState<string | null>(null);
    const badRange = from > to;

    useEffect(() => {
        if (canNetworks) api.listNetworks().then((p) => setNetworks(p.items), () => setNetworks([]));
    }, [canNetworks]);
    useEffect(() => {
        api.listStations(networkId || undefined).then((p) => setStations(p.items), () => setStations([]));
    }, [networkId]);

    const query = useMemo((): ReportQuery => {
        const range = dayRange(from, to) as { from: string; to: string };
        return {
            ...range,
            networkId: networkId || undefined,
            stationId: stationId || undefined,
            groupBy: kind === 'energy' ? groupBy : undefined,
            status: kind === 'sessions' && status ? status : undefined,
        };
    }, [from, to, networkId, stationId, kind, groupBy, status]);

    const load = useCallback(async () => {
        if (badRange || available.length === 0) return;
        setLoading(true);
        setError(null);
        try {
            setReport(await api.report(kind, query));
        } catch (err) {
            setReport(null);
            setError(describeError(err));
        } finally {
            setLoading(false);
        }
    }, [kind, query, badRange, available.length]);

    useEffect(() => {
        void load();
    }, [load]);

    function update(changes: Record<string, string>) {
        const next = new URLSearchParams(params);
        for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
        }
        setParams(next, { replace: true });
    }

    async function exportCsv() {
        setExporting(true);
        setExportError(null);
        try {
            const blob = await api.exportReport(kind, query);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = csvName(kind, kind === 'energy' ? groupBy : null, from, to);
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setExportError(describeError(err));
        } finally {
            setExporting(false);
        }
    }

    const preset = PRESETS.find((p) => {
        const d = presetDays(p.value);
        return d.from === from && d.to === to;
    })?.value;
    const about = REPORTS.find((r) => r.kind === kind)?.about;

    if (available.length === 0) {
        return (
            <div className="widget" style={{ maxWidth: 560 }}>
                <h1>No access</h1>
                <p className="muted">Your role does not include any reports.</p>
            </div>
        );
    }

    return (
        <>
            <div className="page-title">
                <h1>Reports</h1>
                <p>Charging, energy and charger availability for a period, for the networks and stations you look after</p>
            </div>

            <div className="tabs" role="tablist">
                {available.map((r) => (
                    <button key={r.kind} type="button" role="tab" className="tab" aria-selected={kind === r.kind} onClick={() => update({ report: r.kind })}>
                        {r.label}
                    </button>
                ))}
            </div>

            <section className="widget" aria-labelledby="report-title">
                <div className="report-head">
                    <h2 className="widget-title" id="report-title">
                        <FileBarChart size={20} aria-hidden /> {REPORTS.find((r) => r.kind === kind)?.label}
                    </h2>
                    {canExport && (
                        <Button variant="secondary" onClick={() => void exportCsv()} disabled={exporting || loading || !report || badRange}>
                            <Download size={16} aria-hidden /> {exporting ? 'Exporting…' : 'Export CSV'}
                        </Button>
                    )}
                </div>
                <p className="muted small">{about}</p>

                <div className="report-presets" role="group" aria-label="Period">
                    {PRESETS.map((p) => (
                        <button
                            key={p.value}
                            type="button"
                            className="chip"
                            aria-pressed={preset === p.value}
                            onClick={() => update(presetDays(p.value as Preset))}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                <div className="toolbar">
                    <div className="date-field">
                        <TextField label="From" type="date" value={from} max={to} onChange={(v) => update({ from: v })} />
                    </div>
                    <div className="date-field">
                        <TextField label="To" type="date" value={to} min={from} onChange={(v) => update({ to: v })} />
                    </div>
                    {networks.length > 1 && (
                        <div className="narrow">
                            <SelectField
                                label="Network"
                                value={networkId}
                                onChange={(v) => update({ network: v, station: '' })}
                                placeholder="All networks"
                                options={networks.map((n) => ({ value: n.id, label: n.name }))}
                            />
                        </div>
                    )}
                    {stations.length > 1 && (
                        <div className="narrow">
                            <SelectField
                                label="Station"
                                value={stationId}
                                onChange={(v) => update({ station: v })}
                                placeholder="All stations"
                                options={stations.map((s) => ({ value: s.id, label: s.name }))}
                            />
                        </div>
                    )}
                    {kind === 'energy' && (
                        <div className="narrow">
                            <SelectField label="One row per" value={groupBy} onChange={(v) => update({ groupBy: v === 'station' ? '' : v })} options={GROUPS} />
                        </div>
                    )}
                    {kind === 'sessions' && (
                        <div className="narrow">
                            <SelectField label="Status" value={status} onChange={(v) => update({ status: v })} placeholder="Any" options={SESSION_STATUSES} />
                        </div>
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
                {exportError && <Alert kind="error">The export failed: {exportError}</Alert>}
                {report?.truncated && (
                    <Alert kind="info">
                        Showing the latest {report.rows.length.toLocaleString()} of {report.totalRows.toLocaleString()} rows.
                        {canExport ? ' The CSV export has them all.' : ' Choose a shorter period to see the rest.'}
                    </Alert>
                )}

                <div className="table-wrap">
                    <table className="table report-table" aria-label={`${REPORTS.find((r) => r.kind === kind)?.label} report`} aria-busy={loading}>
                        <thead>
                            <tr>
                                {report?.columns.map((c) => (
                                    <th key={c.key} className={isNumeric(c.type) ? 'num' : undefined}>
                                        {c.label}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {report?.rows.map((row, i) => (
                                <tr key={i}>
                                    {report.columns.map((c) => (
                                        <td key={c.key} className={isNumeric(c.type) ? 'num' : c.type === 'localtime' ? 'nowrap' : undefined}>
                                            {formatCell(row[c.key], c.type)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                        {report && report.totals && report.rows.length > 0 && (
                            <tfoot>
                                <tr>
                                    {report.columns.map((c) => {
                                        const v = report.totals![c.key];
                                        return (
                                            <td key={c.key} className={isNumeric(c.type) ? 'num' : undefined}>
                                                {v === undefined ? '' : formatCell(v, c.type)}
                                            </td>
                                        );
                                    })}
                                </tr>
                            </tfoot>
                        )}
                    </table>
                    {loading && !report && (
                        <div className="empty">
                            <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />
                        </div>
                    )}
                    {report && report.rows.length === 0 && <div className="empty">Nothing in this period.</div>}
                </div>
                {kind === 'uptime' && (
                    <p className="muted small report-note">
                        Online (%) is the share of the period the charger was connected, counted from when it was registered. Mean time to repair is
                        the average length of the outages that ended. Fault time adds up the time each connector reported a fault.
                    </p>
                )}
                {kind !== 'uptime' && (
                    <p className="muted small report-note">
                        Times are in each station's time zone. Energy counts finished sessions; a session still charging is counted without its energy.
                    </p>
                )}
            </section>
        </>
    );
}
