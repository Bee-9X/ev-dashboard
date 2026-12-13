import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Scope } from '../access/access-context';
import { Errors } from '../common/errors';
import { EnergyGroup, ReportKind, ReportQueryDto } from './reports.dto';

/**
 * How a column's values are given. Values are already in the unit shown, so the CSV holds the same numbers as the
 * screen: kwh in kWh, minutes and hours as numbers, percent 0–100, local times as "YYYY-MM-DD HH:MM" in the station's
 * time zone, dates as "YYYY-MM-DD".
 */
export type ColumnType = 'text' | 'number' | 'kwh' | 'minutes' | 'hours' | 'percent' | 'localtime' | 'date';
export interface ReportColumn { key: string; label: string; type: ColumnType }
export type ReportCell = string | number | null;
export type ReportRow = Record<string, ReportCell>;

/** A report as a table: the portal shows it, the CSV export writes it (FR REP 001–004). */
export interface ReportView {
    kind: ReportKind;
    from: string;
    to: string;
    groupBy: EnergyGroup | null;
    columns: ReportColumn[];
    rows: ReportRow[];
    /** The sums (or averages) of the whole report, in the same columns; null if not meaningful. */
    totals: ReportRow | null;
    /** How many rows the report has; more than rows.length when the list was cut short. */
    totalRows: number;
    truncated: boolean;
}

/** Longest period one report covers. */
const MAX_DAYS = 400;
/** Rows returned to the screen; the CSV export takes up to EXPORT_ROWS. */
export const VIEW_ROWS = 500;
export const EXPORT_ROWS = 100_000;

const TZ = `COALESCE(st.time_zone, n.time_zone, 'UTC')`;
const LOCAL = (col: string) => `to_char(${col} AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI')`;
const CHARGER = `COALESCE(e.name, e.protocol_identity)`;
const round = (v: string | number | null, digits: number): number | null =>
    v === null ? null : Math.round(Number(v) * 10 ** digits) / 10 ** digits;

/** Builds the WHERE conditions (on aliases n, st and optionally e) that every report shares. */
class Conditions {
    readonly params: unknown[] = [];
    private readonly parts: string[] = [];

    constructor(scopes: Scope[], q: ReportQueryDto, withCharger: boolean) {
        for (const scope of scopes) {
            if (scope.all) continue;
            this.parts.push(`(st.network_id = ANY(${this.p(scope.networkIds)}::uuid[]) OR st.id = ANY(${this.p(scope.stationIds)}::uuid[]))`);
        }
        if (q.networkId) this.parts.push(`st.network_id = ${this.p(q.networkId)}`);
        if (q.stationId) this.parts.push(`st.id = ${this.p(q.stationId)}`);
        if (q.evseId && withCharger) this.parts.push(`e.id = ${this.p(q.evseId)}`);
    }

    /** Adds a parameter; returns its placeholder. */
    p(value: unknown): string {
        this.params.push(value);
        return `$${this.params.length}`;
    }

    sql(): string {
        return this.parts.length ? this.parts.join(' AND ') : 'true';
    }
}

/**
 * Operational reports (FR REP 001–004, AC 10): charging sessions, energy delivered, and charger uptime and outages.
 * Every report is limited to what the caller may see: the scopes passed in are all applied (for an export, the read
 * permission's and report.export's).
 */
@Injectable()
export class ReportsService {
    constructor(private readonly db: DataSource) {}

    async report(kind: ReportKind, scopes: Scope[], q: ReportQueryDto, maxRows: number): Promise<ReportView> {
        const from = new Date(q.from);
        const to = new Date(q.to);
        if (!(to > from)) throw Errors.badRequest('INVALID_PERIOD', 'The end of the period must be after its start');
        if (to.getTime() - from.getTime() > MAX_DAYS * 86_400_000) {
            throw Errors.badRequest('INVALID_PERIOD', `A report covers at most ${MAX_DAYS} days`);
        }
        const base = { kind, from: from.toISOString(), to: to.toISOString(), groupBy: null };
        switch (kind) {
            case 'sessions': return { ...base, ...await this.sessions(scopes, q, from, to, maxRows) };
            case 'energy': return { ...base, ...await this.energy(scopes, q, from, to), groupBy: q.groupBy ?? 'station' };
            case 'uptime': return { ...base, ...await this.uptime(scopes, q, from, to) };
        }
    }

    /** One row per charging session that started in the period (or, without a start, stopped in it). */
    private async sessions(scopes: Scope[], q: ReportQueryDto, from: Date, to: Date, maxRows: number) {
        const c = new Conditions(scopes, q, true);
        const time = 'COALESCE(s.started_at, s.stopped_at, s.created_at)';
        let where = `${c.sql()} AND ${time} >= ${c.p(from)} AND ${time} < ${c.p(to)}`;
        if (q.status) where += ` AND s.status = ${c.p(q.status)}`;
        const fromSql = `FROM charging_sessions s
            JOIN networks n ON n.id = s.network_id JOIN stations st ON st.id = s.station_id JOIN evses e ON e.id = s.evse_id
            WHERE ${where}`;
        const minutes = `extract(epoch FROM COALESCE(s.stopped_at, CASE WHEN s.status = 'active' THEN now() END) - s.started_at) / 60`;

        const [rows, [sum]] = await Promise.all([
            this.db.query(
                `SELECT ${LOCAL('s.started_at')} AS started, ${LOCAL('s.stopped_at')} AS stopped, n.name AS network, st.name AS station,
                        ${CHARGER} AS charger, e.protocol_identity AS charger_id, s.connector_number, s.id_tag, s.status, s.stop_reason,
                        ${minutes} AS minutes, s.energy_wh
                 ${fromSql}
                 ORDER BY ${time} DESC, s.id DESC
                 LIMIT ${c.p(maxRows)}`,
                c.params,
            ) as Promise<{
                started: string | null; stopped: string | null; network: string; station: string; charger: string; charger_id: string;
                connector_number: number; id_tag: string | null; status: string; stop_reason: string | null; minutes: string | null;
                energy_wh: string | null;
            }[]>,
            this.db.query(
                `SELECT count(*)::int AS n, sum(s.energy_wh) AS wh, sum(${minutes}) AS minutes ${fromSql}`,
                c.params.slice(0, -1),
            ) as Promise<{ n: number; wh: string | null; minutes: string | null }[]>,
        ]);

        return {
            columns: [
                { key: 'started', label: 'Started', type: 'localtime' },
                { key: 'stopped', label: 'Stopped', type: 'localtime' },
                { key: 'network', label: 'Network', type: 'text' },
                { key: 'station', label: 'Station', type: 'text' },
                { key: 'charger', label: 'Charger', type: 'text' },
                { key: 'chargerId', label: 'Charger ID', type: 'text' },
                { key: 'connector', label: 'Connector', type: 'number' },
                { key: 'idTag', label: 'Card / ID tag', type: 'text' },
                { key: 'status', label: 'Status', type: 'text' },
                { key: 'stopReason', label: 'Stop reason', type: 'text' },
                { key: 'minutes', label: 'Duration (min)', type: 'minutes' },
                { key: 'energyKwh', label: 'Energy (kWh)', type: 'kwh' },
            ] satisfies ReportColumn[],
            rows: rows.map(r => ({
                started: r.started, stopped: r.stopped, network: r.network, station: r.station, charger: r.charger,
                chargerId: r.charger_id, connector: r.connector_number, idTag: r.id_tag, status: r.status, stopReason: r.stop_reason,
                minutes: round(r.minutes, 1), energyKwh: r.energy_wh === null ? null : round(Number(r.energy_wh) / 1000, 3),
            })),
            totals: { started: `${sum!.n} sessions`, minutes: round(sum!.minutes ?? 0, 1), energyKwh: round(Number(sum!.wh ?? 0) / 1000, 3) },
            totalRows: sum!.n,
            truncated: sum!.n > rows.length,
        };
    }

    /**
     * Sessions that started in the period and the energy they delivered, per station, charger or day (the station's
     * local date). Energy counts finished sessions; one still charging counts as a session without its energy yet.
     */
    private async energy(scopes: Scope[], q: ReportQueryDto, from: Date, to: Date) {
        const groupBy = q.groupBy ?? 'station';
        // per station, the chargers are not joined: a charger filter goes on the sessions instead
        const c = new Conditions(scopes, q, groupBy !== 'station');
        let period = `s.started_at >= ${c.p(from)} AND s.started_at < ${c.p(to)}`;
        if (groupBy === 'station' && q.evseId) period += ` AND s.evse_id = ${c.p(q.evseId)}`;
        const measures = `count(s.id)::int AS sessions, sum(s.energy_wh) AS wh,
                          sum(extract(epoch FROM s.stopped_at - s.started_at)) FILTER (WHERE s.stopped_at IS NOT NULL) AS sec,
                          count(s.id) FILTER (WHERE s.energy_wh IS NOT NULL)::int AS measured,
                          count(s.id) FILTER (WHERE s.stopped_at IS NOT NULL)::int AS timed`;

        let sql: string;
        let keyColumns: ReportColumn[];
        if (groupBy === 'day') {
            keyColumns = [{ key: 'date', label: 'Date', type: 'date' }];
            sql = `SELECT to_char((s.started_at AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS date, ${measures}
                   FROM charging_sessions s JOIN stations st ON st.id = s.station_id JOIN networks n ON n.id = st.network_id
                   JOIN evses e ON e.id = s.evse_id
                   WHERE ${c.sql()} AND ${period}
                   GROUP BY 1 ORDER BY 1`;
        } else if (groupBy === 'charger') {
            keyColumns = [
                { key: 'network', label: 'Network', type: 'text' },
                { key: 'station', label: 'Station', type: 'text' },
                { key: 'charger', label: 'Charger', type: 'text' },
                { key: 'chargerId', label: 'Charger ID', type: 'text' },
            ];
            sql = `SELECT n.name AS network, st.name AS station, ${CHARGER} AS charger, e.protocol_identity AS "chargerId", ${measures}
                   FROM evses e JOIN stations st ON st.id = e.station_id JOIN networks n ON n.id = st.network_id
                   LEFT JOIN charging_sessions s ON s.evse_id = e.id AND ${period}
                   WHERE ${c.sql()}
                   GROUP BY n.name, st.name, e.id ORDER BY n.name, st.name, charger, e.id`;
        } else {
            keyColumns = [
                { key: 'network', label: 'Network', type: 'text' },
                { key: 'station', label: 'Station', type: 'text' },
            ];
            sql = `SELECT n.name AS network, st.name AS station, ${measures}
                   FROM stations st JOIN networks n ON n.id = st.network_id
                   LEFT JOIN charging_sessions s ON s.station_id = st.id AND ${period}
                   WHERE ${c.sql()}
                   GROUP BY n.name, st.id ORDER BY n.name, st.name, st.id`;
        }

        const rows = await this.db.query(sql, c.params) as (Record<string, string | null> & {
            sessions: number; wh: string | null; sec: string | null; measured: number; timed: number;
        })[];
        const measured = (r: { sessions: number; wh: string | null; sec: string | null; measured: number; timed: number }) => ({
            sessions: r.sessions,
            energyKwh: round(Number(r.wh ?? 0) / 1000, 3),
            hours: round(Number(r.sec ?? 0) / 3600, 2),
            avgKwh: r.measured ? round(Number(r.wh ?? 0) / 1000 / r.measured, 3) : null,
            avgMinutes: r.timed ? round(Number(r.sec ?? 0) / 60 / r.timed, 1) : null,
        });
        const all = rows.reduce((t, r) => ({
            sessions: t.sessions + r.sessions, wh: String(Number(t.wh) + Number(r.wh ?? 0)), sec: String(Number(t.sec) + Number(r.sec ?? 0)),
            measured: t.measured + r.measured, timed: t.timed + r.timed,
        }), { sessions: 0, wh: '0', sec: '0', measured: 0, timed: 0 });

        return {
            columns: [
                ...keyColumns,
                { key: 'sessions', label: 'Sessions', type: 'number' },
                { key: 'energyKwh', label: 'Energy (kWh)', type: 'kwh' },
                { key: 'hours', label: 'Charging time (h)', type: 'hours' },
                { key: 'avgKwh', label: 'Average per session (kWh)', type: 'kwh' },
                { key: 'avgMinutes', label: 'Average duration (min)', type: 'minutes' },
            ] satisfies ReportColumn[],
            rows: rows.map(r => ({ ...Object.fromEntries(keyColumns.map(k => [k.key, r[k.key] ?? null])), ...measured(r) })),
            totals: { [keyColumns[0]!.key]: 'Total', ...measured(all) },
            totalRows: rows.length,
            truncated: false,
        };
    }

    /**
     * Per charger: how much of the period it was online, and its outages (FR MON 004, spec 5.4): how often it went
     * offline or reported a fault, for how long, and how long a repair took on average (mean time to repair: outages
     * that ended, by their whole length). The period of a charger starts when it was registered, and ends now at the
     * latest. Outages are recorded from Phase 3 on.
     */
    private async uptime(scopes: Scope[], q: ReportQueryDto, from: Date, to: Date) {
        const c = new Conditions(scopes, q, true);
        const rows = await this.db.query(
            `WITH w AS (
                 SELECT e.id, n.name AS network, st.name AS station, ${CHARGER} AS charger, e.protocol_identity AS charger_id,
                        e.status, l.connection_state,
                        GREATEST(${c.p(from)}::timestamptz, e.created_at) AS a, LEAST(${c.p(to)}::timestamptz, now()) AS b
                 FROM evses e JOIN stations st ON st.id = e.station_id JOIN networks n ON n.id = st.network_id
                 LEFT JOIN evse_live_states l ON l.evse_id = e.id
                 WHERE ${c.sql()}
             ), o AS (
                 SELECT w.id, x.kind, x.ended_at,
                        GREATEST(0, extract(epoch FROM LEAST(COALESCE(x.ended_at, now()), w.b) - GREATEST(x.started_at, w.a))) AS overlap,
                        extract(epoch FROM COALESCE(x.ended_at, now()) - x.started_at) AS length
                 FROM w JOIN charger_outages x ON x.evse_id = w.id AND x.started_at < w.b AND COALESCE(x.ended_at, now()) > w.a
             )
             SELECT w.network, w.station, w.charger, w.charger_id, w.status, w.connection_state,
                    GREATEST(0, extract(epoch FROM w.b - w.a)) AS period,
                    count(o.id) FILTER (WHERE o.kind = 'offline')::int AS offline_count,
                    COALESCE(sum(o.overlap) FILTER (WHERE o.kind = 'offline'), 0) AS offline_sec,
                    count(o.id) FILTER (WHERE o.kind = 'fault')::int AS fault_count,
                    COALESCE(sum(o.overlap) FILTER (WHERE o.kind = 'fault'), 0) AS fault_sec,
                    count(o.id) FILTER (WHERE o.ended_at IS NOT NULL)::int AS repaired,
                    COALESCE(sum(o.length) FILTER (WHERE o.ended_at IS NOT NULL), 0) AS repair_sec,
                    max(o.length) AS longest,
                    count(o.id) FILTER (WHERE o.ended_at IS NULL)::int AS open
             FROM w LEFT JOIN o ON o.id = w.id
             GROUP BY w.id, w.network, w.station, w.charger, w.charger_id, w.status, w.connection_state, w.a, w.b
             ORDER BY w.network, w.station, w.charger, w.id`,
            c.params,
        ) as {
            network: string; station: string; charger: string; charger_id: string; status: string; connection_state: string | null;
            period: string; offline_count: number; offline_sec: string; fault_count: number; fault_sec: string;
            repaired: number; repair_sec: string; longest: string | null; open: number;
        }[];

        // a charger that never connected has no outages on record, so it has no uptime to report
        const uptime = (period: number, offline: number) => (period > 0 ? round(100 * (1 - offline / period), 2) : null);
        const counted = rows.filter(r => r.connection_state !== null);
        const sum = (f: (r: (typeof rows)[number]) => number) => counted.reduce((t, r) => t + f(r), 0);
        const repaired = sum(r => r.repaired);

        return {
            columns: [
                { key: 'network', label: 'Network', type: 'text' },
                { key: 'station', label: 'Station', type: 'text' },
                { key: 'charger', label: 'Charger', type: 'text' },
                { key: 'chargerId', label: 'Charger ID', type: 'text' },
                { key: 'state', label: 'State', type: 'text' },
                { key: 'uptime', label: 'Online (%)', type: 'percent' },
                { key: 'offlineCount', label: 'Times offline', type: 'number' },
                { key: 'offlineMinutes', label: 'Offline time (min)', type: 'minutes' },
                { key: 'faultCount', label: 'Faults', type: 'number' },
                { key: 'faultMinutes', label: 'Fault time (min)', type: 'minutes' },
                { key: 'mttrMinutes', label: 'Mean time to repair (min)', type: 'minutes' },
                { key: 'longestMinutes', label: 'Longest outage (min)', type: 'minutes' },
                { key: 'open', label: 'Open now', type: 'number' },
            ] satisfies ReportColumn[],
            rows: rows.map(r => ({
                network: r.network, station: r.station, charger: r.charger, chargerId: r.charger_id,
                state: r.status === 'disabled' ? 'Disabled' : r.connection_state === null ? 'Never connected' : 'Active',
                uptime: r.connection_state === null ? null : uptime(Number(r.period), Number(r.offline_sec)),
                offlineCount: r.offline_count,
                offlineMinutes: round(Number(r.offline_sec) / 60, 1),
                faultCount: r.fault_count,
                faultMinutes: round(Number(r.fault_sec) / 60, 1),
                mttrMinutes: r.repaired ? round(Number(r.repair_sec) / 60 / r.repaired, 1) : null,
                longestMinutes: r.longest === null ? null : round(Number(r.longest) / 60, 1),
                open: r.open,
            })),
            totals: {
                network: 'Total',
                uptime: uptime(sum(r => Number(r.period)), sum(r => Number(r.offline_sec))),
                offlineCount: sum(r => r.offline_count),
                offlineMinutes: round(sum(r => Number(r.offline_sec)) / 60, 1),
                faultCount: sum(r => r.fault_count),
                faultMinutes: round(sum(r => Number(r.fault_sec)) / 60, 1),
                mttrMinutes: repaired ? round(sum(r => Number(r.repair_sec)) / 60 / repaired, 1) : null,
                open: sum(r => r.open),
            },
            totalRows: rows.length,
            truncated: false,
        };
    }
}

/** Formula characters a spreadsheet would run; a text cell starting with one gets a leading apostrophe. */
const FORMULA = /^[=+\-@\t\r]/;

/** The report as CSV (RFC 4180, CRLF), with a byte-order mark so Excel reads it as UTF-8. */
export function toCsv(report: ReportView): string {
    const cell = (v: ReportCell): string => {
        if (v === null) return '';
        if (typeof v === 'number') return String(v);
        const s = FORMULA.test(v) ? `'${v}` : v;
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [report.columns.map(c => cell(c.label)).join(',')];
    for (const row of report.rows) lines.push(report.columns.map(c => cell(row[c.key] ?? null)).join(','));
    return `﻿${lines.join('\r\n')}\r\n`;
}
