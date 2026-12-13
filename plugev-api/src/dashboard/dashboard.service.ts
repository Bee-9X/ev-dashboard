import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AccessContext, Scope } from '../access/access-context';
import { P } from '../access/permissions';
import { APP_CONFIG, AppConfig } from '../config/config';
import { latestReadings } from '../sessions/session-live';

/** What a connector is doing, as the dashboard counts it. */
export type ConnectorState = 'available' | 'in_use' | 'faulted' | 'unavailable' | 'offline' | 'unknown' | 'disabled';
export type ConnectorCounts = Record<ConnectorState, number>;

export interface AttentionItem {
    evseId: string;
    charger: string;
    stationId: string;
    station: string;
    /** offline: no contact for a while; fault: a connector (or the whole charger, connector 0) reports Faulted; never_connected: registered but never heard from. */
    problem: 'offline' | 'fault' | 'never_connected';
    connectorNumber: number | null;
    /** Since when; for never_connected, when the charger was registered. */
    since: Date | null;
    detail: string | null;
}

export interface MapStation {
    id: string;
    name: string;
    networkId: string;
    network: string;
    status: 'active' | 'inactive';
    publicVisible: boolean;
    latitude: number | null;
    longitude: number | null;
    chargers: number;
    connectors: ConnectorCounts;
}

export interface DashboardView {
    generatedAt: Date;
    /** null unless the user oversees the whole platform. */
    networks: number | null;
    stations: number;
    chargers: { total: number; online: number; offline: number; neverConnected: number; disabled: number };
    connectors: ConnectorCounts & { total: number };
    sessions: {
        active: number;
        /** Power of the sessions charging now, from their latest readings. */
        powerKw: number;
        /** Sessions that started today / this month, in each station's time zone. */
        today: number;
        month: number;
        /** Energy of those sessions: finished ones, plus what running ones delivered so far. */
        energyTodayKwh: number;
        energyMonthKwh: number;
    };
    openOutages: number;
    /** The worst problems first: faults, then offline, then never connected; newest first within each. */
    attention: AttentionItem[];
    attentionTotal: number;
    stationsOnMap: MapStation[];
}

const IN_USE = new Set(['Charging', 'Occupied', 'Preparing', 'SuspendedEV', 'SuspendedEVSE', 'Finishing', 'Reserved']);
const ATTENTION_SHOWN = 12;

const emptyCounts = (): ConnectorCounts => ({ available: 0, in_use: 0, faulted: 0, unavailable: 0, offline: 0, unknown: 0, disabled: 0 });

/** `AND (...)` limiting rows to the scope, on a query with stations as `st`; adds its parameters to `params`. */
function scoped(scope: Scope, params: unknown[]): string {
    if (scope.all) return '';
    params.push(scope.networkIds, scope.stationIds);
    return ` AND (st.network_id = ANY($${params.length - 1}::uuid[]) OR st.id = ANY($${params.length}::uuid[]))`;
}

/**
 * The operations overview on the portal's home page (FR MON 001, spec 13.1): what the user's chargers are doing right
 * now, today's charging, and what needs attention. Everything is limited to the networks and stations the user may see;
 * archived networks are left out.
 */
@Injectable()
export class DashboardService {
    constructor(
        private readonly db: DataSource,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    async overview(ctx: AccessContext): Promise<DashboardView> {
        const stationScope = ctx.scopeFor(P.STATION_READ);
        const evseScope = ctx.scopeFor(P.EVSE_READ);
        const sessionScope = ctx.scopeFor(P.SESSION_READ);
        const canEvses = ctx.has(P.EVSE_READ);
        const canSessions = ctx.has(P.SESSION_READ);

        const sp: unknown[] = [];
        const stations = await this.db.query(
            `SELECT st.id, st.name, st.network_id, n.name AS network, st.status, st.public_visible, st.latitude, st.longitude
             FROM stations st JOIN networks n ON n.id = st.network_id
             WHERE n.status <> 'archived'${scoped(stationScope, sp)}
             ORDER BY st.name, st.id`,
            sp,
        ) as {
            id: string; name: string; network_id: string; network: string; status: 'active' | 'inactive'; public_visible: boolean;
            latitude: string | null; longitude: string | null;
        }[];

        const chargers = canEvses ? await this.chargers(evseScope) : [];
        const sessions = canSessions ? await this.sessions(sessionScope) : null;

        const ep: unknown[] = [];
        const [{ open }] = canEvses
            ? await this.db.query(
                `SELECT count(*)::int AS open FROM charger_outages o
                 JOIN evses e ON e.id = o.evse_id JOIN stations st ON st.id = e.station_id JOIN networks n ON n.id = st.network_id
                 WHERE o.ended_at IS NULL AND n.status <> 'archived'${scoped(evseScope, ep)}`,
                ep,
            ) as { open: number }[]
            : [{ open: 0 }];

        const staleBefore = Date.now() - this.config.chargerOfflineAfterSec * 1000;
        const totals = { ...emptyCounts(), total: 0 };
        const chargerTotals = { total: 0, online: 0, offline: 0, neverConnected: 0, disabled: 0 };
        const perStation = new Map<string, { chargers: number; connectors: ConnectorCounts }>();
        const attention: AttentionItem[] = [];

        for (const c of chargers) {
            const online = c.connection_state === 'online' && !!c.last_seen_at && c.last_seen_at.getTime() >= staleBefore;
            const neverConnected = c.connection_state === null;
            chargerTotals.total++;
            if (c.status === 'disabled') chargerTotals.disabled++;
            else if (neverConnected) chargerTotals.neverConnected++;
            else if (online) chargerTotals.online++;
            else chargerTotals.offline++;

            const station = perStation.get(c.station_id) ?? { chargers: 0, connectors: emptyCounts() };
            station.chargers++;
            perStation.set(c.station_id, station);
            const where = { evseId: c.id, charger: c.name ?? c.protocol_identity, stationId: c.station_id, station: c.station };

            for (const k of c.connectors ?? []) {
                let state: ConnectorState;
                if (c.status === 'disabled' || k.s === 'disabled') state = 'disabled';
                else if (neverConnected) state = 'unknown';
                else if (!online) state = 'offline';
                else if (!k.live) state = 'unknown';
                else if (k.live === 'Available') state = 'available';
                else if (k.live === 'Faulted') state = 'faulted';
                else if (k.live === 'Unavailable') state = 'unavailable';
                else if (IN_USE.has(k.live)) state = 'in_use';
                else state = 'unknown';
                totals[state]++;
                totals.total++;
                station.connectors[state]++;
            }

            if (c.status === 'disabled') continue;
            if (neverConnected) {
                attention.push({ ...where, problem: 'never_connected', connectorNumber: null, since: c.created_at, detail: null });
            } else if (!online) {
                attention.push({
                    ...where, problem: 'offline', connectorNumber: null, since: c.disconnected_at ?? c.last_seen_at, detail: c.disconnect_reason,
                });
            } else {
                for (const f of c.faults ?? []) {
                    // a fault on a disabled connector is not watched (outages do the same)
                    if (f.n > 0 && (c.connectors ?? []).some(k => k.n === f.n && k.s === 'disabled')) continue;
                    attention.push({
                        ...where, problem: 'fault', connectorNumber: f.n, since: new Date(f.at),
                        detail: [f.code, f.info].filter(x => x && x !== 'NoError').join(': ') || null,
                    });
                }
            }
        }

        const rank = { fault: 0, offline: 1, never_connected: 2 } as const;
        attention.sort((a, b) => rank[a.problem] - rank[b.problem] || (b.since?.getTime() ?? 0) - (a.since?.getTime() ?? 0));

        return {
            generatedAt: new Date(),
            networks: stationScope.all ? new Set(stations.map(s => s.network_id)).size : null,
            stations: stations.length,
            chargers: chargerTotals,
            connectors: totals,
            sessions: sessions ?? { active: 0, powerKw: 0, today: 0, month: 0, energyTodayKwh: 0, energyMonthKwh: 0 },
            openOutages: open,
            attention: attention.slice(0, ATTENTION_SHOWN),
            attentionTotal: attention.length,
            stationsOnMap: stations.map(s => ({
                id: s.id, name: s.name, networkId: s.network_id, network: s.network, status: s.status, publicVisible: s.public_visible,
                latitude: s.latitude === null ? null : Number(s.latitude),
                longitude: s.longitude === null ? null : Number(s.longitude),
                chargers: perStation.get(s.id)?.chargers ?? 0,
                connectors: perStation.get(s.id)?.connectors ?? emptyCounts(),
            })),
        };
    }

    private async chargers(scope: Scope) {
        const p: unknown[] = [];
        return await this.db.query(
            `SELECT e.id, e.name, e.protocol_identity, e.status, e.created_at, e.station_id, st.name AS station,
                    l.connection_state, l.last_seen_at, l.disconnected_at, l.disconnect_reason,
                    (SELECT json_agg(json_build_object('n', c.connector_number, 's', c.status, 'live', cl.status) ORDER BY c.connector_number)
                     FROM connectors c LEFT JOIN connector_live_states cl ON cl.evse_id = c.evse_id AND cl.connector_number = c.connector_number
                     WHERE c.evse_id = e.id) AS connectors,
                    (SELECT json_agg(json_build_object('n', cl.connector_number, 'code', cl.error_code, 'info', cl.info, 'at', cl.status_at)
                                     ORDER BY cl.connector_number)
                     FROM connector_live_states cl WHERE cl.evse_id = e.id AND cl.status = 'Faulted') AS faults
             FROM evses e JOIN stations st ON st.id = e.station_id JOIN networks n ON n.id = st.network_id
             LEFT JOIN evse_live_states l ON l.evse_id = e.id
             WHERE n.status <> 'archived'${scoped(scope, p)}`,
            p,
        ) as {
            id: string; name: string | null; protocol_identity: string; status: 'active' | 'disabled'; created_at: Date;
            station_id: string; station: string;
            connection_state: 'online' | 'offline' | null; last_seen_at: Date | null; disconnected_at: Date | null; disconnect_reason: string | null;
            connectors: { n: number; s: 'active' | 'disabled'; live: string | null }[] | null;
            faults: { n: number; code: string | null; info: string | null; at: string }[] | null;
        }[];
    }

    private async sessions(scope: Scope): Promise<DashboardView['sessions']> {
        const p: unknown[] = [];
        // "today" and "this month" in the station's own time zone (spec 8.2)
        const rows = await this.db.query(
            `WITH x AS (
                 SELECT s.id, s.status, s.meter_start_wh, s.energy_wh, s.started_at,
                        COALESCE(st.time_zone, n.time_zone, 'UTC') AS tz
                 FROM charging_sessions s JOIN stations st ON st.id = s.station_id JOIN networks n ON n.id = st.network_id
                 WHERE n.status <> 'archived' AND (s.status = 'active' OR s.started_at >= now() - interval '32 days')${scoped(scope, p)}
             )
             SELECT id, status, meter_start_wh, energy_wh,
                    started_at >= (date_trunc('day', now() AT TIME ZONE tz) AT TIME ZONE tz) AS today,
                    started_at >= (date_trunc('month', now() AT TIME ZONE tz) AT TIME ZONE tz) AS month
             FROM x`,
            p,
        ) as { id: string; status: string; meter_start_wh: string | null; energy_wh: string | null; today: boolean; month: boolean }[];

        const active = rows.filter(r => r.status === 'active');
        const live = await latestReadings(this.db, active.map(r => ({ id: r.id, meterStartWh: r.meter_start_wh === null ? null : Number(r.meter_start_wh) })));
        const energyWh = (r: (typeof rows)[number]) => (r.status === 'active' ? live.get(r.id)?.energyWh ?? 0 : Number(r.energy_wh ?? 0));
        const kwh = (wh: number) => Math.round(wh / 10) / 100;
        return {
            active: active.length,
            powerKw: kwh(active.reduce((sum, r) => sum + (live.get(r.id)?.powerW ?? 0), 0)),
            today: rows.filter(r => r.today).length,
            month: rows.filter(r => r.month).length,
            energyTodayKwh: kwh(rows.filter(r => r.today).reduce((sum, r) => sum + energyWh(r), 0)),
            energyMonthKwh: kwh(rows.filter(r => r.month).reduce((sum, r) => sum + energyWh(r), 0)),
        };
    }
}
