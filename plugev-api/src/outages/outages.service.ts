import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AccessContext } from '../access/access-context';
import { P } from '../access/permissions';
import { Errors } from '../common/errors';
import { Page, PageQueryDto, toPage } from '../common/pagination';
import type { AlertKind } from './alert-text';

/** One time a charger was offline, or a connector reported a fault (spec 5.4 step 28). */
export interface OutageView {
    id: string;
    kind: 'offline' | 'fault';
    /** Faults: the connector that reported it (0 = the charger as a whole). */
    connectorNumber: number | null;
    startedAt: Date;
    /** null while it lasts. */
    endedAt: Date | null;
    /** How long it lasted, or has lasted so far. */
    durationSec: number;
    /** recovered: back online or the fault cleared; stopped: no longer watched because the charger or connector was disabled. */
    resolution: 'recovered' | 'stopped' | null;
    reason: string | null;
    /** When the admins were told; null if it ended before an alert was due. */
    alertedAt: Date | null;
    /** The latest maintenance ticket raised for this outage. */
    ticket: { id: string; number: number; status: string } | null;
}

export interface NotificationView {
    id: string;
    kind: AlertKind;
    title: string;
    body: string;
    evseId: string;
    createdAt: Date;
    readAt: Date | null;
}

export type NotificationPage = Page<NotificationView> & { unread: number };

interface OutageRow {
    id: string; kind: 'offline' | 'fault'; connector_number: number | null; started_at: Date; ended_at: Date | null;
    resolution: 'recovered' | 'stopped' | null; reason: string | null; alerted_at: Date | null; duration_sec: string;
    ticket: { id: string; number: number; status: string } | null;
}

interface NotificationRow { id: string; kind: AlertKind; title: string; body: string; evse_id: string; created_at: Date; read_at: Date | null }

@Injectable()
export class OutagesService {
    constructor(private readonly db: DataSource) {}

    async listForCharger(ctx: AccessContext, evseId: string, q: PageQueryDto): Promise<Page<OutageView>> {
        const [evse] = await this.db.query('SELECT station_id, network_id FROM evses WHERE id = $1', [evseId]) as { station_id: string; network_id: string }[];
        if (!evse || !ctx.canOnStation(P.EVSE_READ, evse.station_id, evse.network_id)) throw Errors.notFound('Charger');
        const [rows, [{ total }]] = await Promise.all([
            this.db.query(
                `SELECT o.id, o.kind, o.connector_number, o.started_at, o.ended_at, o.resolution, o.reason, o.alerted_at,
                        floor(extract(epoch FROM COALESCE(o.ended_at, now()) - o.started_at)) AS duration_sec,
                        (SELECT json_build_object('id', t.id, 'number', t.number, 'status', t.status) FROM maintenance_tickets t
                         WHERE t.outage_id = o.id ORDER BY t.created_at DESC LIMIT 1) AS ticket
                 FROM charger_outages o WHERE o.evse_id = $1
                 ORDER BY (ended_at IS NULL) DESC, started_at DESC
                 LIMIT $2 OFFSET $3`,
                [evseId, q.pageSize, (q.page - 1) * q.pageSize],
            ) as Promise<OutageRow[]>,
            this.db.query('SELECT count(*)::int AS total FROM charger_outages WHERE evse_id = $1', [evseId]) as Promise<{ total: number }[]>,
        ]);
        return toPage(rows.map(r => ({
            id: r.id, kind: r.kind, connectorNumber: r.connector_number, startedAt: r.started_at, endedAt: r.ended_at,
            durationSec: Math.max(0, Number(r.duration_sec)), resolution: r.resolution, reason: r.reason, alertedAt: r.alerted_at,
            ticket: r.ticket,
        })), total, q);
    }

    /**
     * The user's own notifications, newest first. Only about chargers the user may still see: after a role is removed,
     * its alerts disappear with it.
     */
    async notifications(ctx: AccessContext, q: PageQueryDto & { unread?: boolean }): Promise<NotificationPage> {
        const scope = ctx.scopeFor(P.EVSE_READ);
        const params: unknown[] = [ctx.userId];
        let from = 'FROM notifications x JOIN evses e ON e.id = x.evse_id WHERE x.user_id = $1';
        if (!scope.all) {
            params.push(scope.networkIds, scope.stationIds);
            from += ' AND (e.network_id = ANY($2::uuid[]) OR e.station_id = ANY($3::uuid[]))';
        }
        const n = params.length;
        const [rows, [{ total, unread }]] = await Promise.all([
            this.db.query(
                `SELECT x.id, x.kind, x.title, x.body, x.evse_id, x.created_at, x.read_at ${from}
                 ${q.unread ? 'AND x.read_at IS NULL' : ''}
                 ORDER BY x.created_at DESC, x.id LIMIT $${n + 1} OFFSET $${n + 2}`,
                [...params, q.pageSize, (q.page - 1) * q.pageSize],
            ) as Promise<NotificationRow[]>,
            this.db.query(
                `SELECT count(*) FILTER (WHERE ${q.unread ? 'x.read_at IS NULL' : 'true'})::int AS total,
                        count(*) FILTER (WHERE x.read_at IS NULL)::int AS unread ${from}`,
                params,
            ) as Promise<{ total: number; unread: number }[]>,
        ]);
        return {
            ...toPage(rows.map(r => ({
                id: r.id, kind: r.kind, title: r.title, body: r.body, evseId: r.evse_id, createdAt: r.created_at, readAt: r.read_at,
            })), total, q),
            unread,
        };
    }

    async markRead(ctx: AccessContext, id: string): Promise<void> {
        const [, count] = await this.db.query(
            'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2',
            [id, ctx.userId],
        ) as [unknown, number];
        if (!count) throw Errors.notFound('Notification');
    }

    async markAllRead(ctx: AccessContext): Promise<void> {
        await this.db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [ctx.userId]);
    }

    async preferences(ctx: AccessContext): Promise<{ email: boolean }> {
        const [row] = await this.db.query('SELECT alert_emails FROM users WHERE id = $1', [ctx.userId]) as { alert_emails: boolean }[];
        return { email: row?.alert_emails ?? true };
    }

    async setPreferences(ctx: AccessContext, prefs: { email: boolean }): Promise<{ email: boolean }> {
        await this.db.query('UPDATE users SET alert_emails = $2, updated_at = now() WHERE id = $1', [ctx.userId, prefs.email]);
        return this.preferences(ctx);
    }
}
