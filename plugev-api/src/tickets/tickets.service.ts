import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AccessContext } from '../access/access-context';
import { P } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/errors';
import { Page, toPage } from '../common/pagination';
import { APP_CONFIG, AppConfig } from '../config/config';
import { MailService } from '../mail/mail.service';
import {
    CreateTicketDto, TicketCategory, TicketListQueryDto, TicketPriority, TicketStatus, UpdateTicketDto,
} from './tickets.dto';

export interface PersonRef { id: string; fullName: string; email: string }

/** A maintenance ticket (FR SUP 002), with the names an admin needs to read it. */
export interface TicketView {
    id: string;
    number: number;
    networkId: string;
    networkName: string;
    stationId: string;
    stationName: string;
    /** null if the ticket is about the station, or its charger was removed. */
    evseId: string | null;
    chargerName: string | null;
    /** The Charger ID the charger connects with. */
    chargerId: string | null;
    connectorNumber: number | null;
    outage: { id: string; kind: 'offline' | 'fault'; startedAt: Date; endedAt: Date | null } | null;
    category: TicketCategory;
    priority: TicketPriority;
    status: TicketStatus;
    title: string;
    description: string;
    assignee: PersonRef | null;
    createdBy: PersonRef | null;
    createdAt: Date;
    updatedAt: Date;
    closedAt: Date | null;
    closedBy: PersonRef | null;
    resolution: string | null;
}

export interface TicketEventView {
    id: string;
    at: Date;
    kind: 'created' | 'comment' | 'status' | 'assigned' | 'priority' | 'edited';
    user: PersonRef | null;
    body: string | null;
    data: Record<string, unknown>;
}

export type TicketDetailView = TicketView & { events: TicketEventView[]; canManage: boolean };

/** How many tickets the user can see, by status, and how many open ones are theirs (for the tabs). */
export type TicketPage = Page<TicketView> & { counts: { open: number; inProgress: number; closed: number; mine: number } };

const PRIORITY_RANK = `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;

const person = (prefix: string) =>
    `CASE WHEN ${prefix}.id IS NULL THEN NULL ELSE json_build_object('id', ${prefix}.id, 'fullName', ${prefix}.full_name, 'email', ${prefix}.email) END`;

const SELECT = `
    SELECT t.id, t.number::int AS number, t.network_id, n.name AS network_name, t.station_id, st.name AS station_name, t.evse_id,
           e.name AS charger_name, e.protocol_identity AS charger_id, t.connector_number,
           CASE WHEN o.id IS NULL THEN NULL
                ELSE json_build_object('id', o.id, 'kind', o.kind, 'startedAt', o.started_at, 'endedAt', o.ended_at) END AS outage,
           t.category, t.priority, t.status, t.title, t.description,
           ${person('ua')} AS assignee, ${person('uc')} AS created_by, ${person('ux')} AS closed_by,
           t.created_at, t.updated_at, t.closed_at, t.resolution
    FROM maintenance_tickets t
    JOIN networks n ON n.id = t.network_id
    JOIN stations st ON st.id = t.station_id
    LEFT JOIN evses e ON e.id = t.evse_id
    LEFT JOIN charger_outages o ON o.id = t.outage_id
    LEFT JOIN users ua ON ua.id = t.assignee_id
    LEFT JOIN users uc ON uc.id = t.created_by
    LEFT JOIN users ux ON ux.id = t.closed_by`;

interface TicketRow {
    id: string; number: number; network_id: string; network_name: string; station_id: string; station_name: string;
    evse_id: string | null; charger_name: string | null; charger_id: string | null; connector_number: number | null;
    outage: { id: string; kind: 'offline' | 'fault'; startedAt: string; endedAt: string | null } | null;
    category: TicketCategory; priority: TicketPriority; status: TicketStatus; title: string; description: string;
    assignee: PersonRef | null; created_by: PersonRef | null; closed_by: PersonRef | null;
    created_at: Date; updated_at: Date; closed_at: Date | null; resolution: string | null;
}

const view = (r: TicketRow): TicketView => ({
    id: r.id, number: r.number, networkId: r.network_id, networkName: r.network_name, stationId: r.station_id,
    stationName: r.station_name, evseId: r.evse_id, chargerName: r.charger_name ?? r.charger_id, chargerId: r.charger_id,
    connectorNumber: r.connector_number,
    outage: r.outage && {
        id: r.outage.id, kind: r.outage.kind, startedAt: new Date(r.outage.startedAt), endedAt: r.outage.endedAt ? new Date(r.outage.endedAt) : null,
    },
    category: r.category, priority: r.priority, status: r.status, title: r.title, description: r.description,
    assignee: r.assignee, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    closedAt: r.closed_at, closedBy: r.closed_by, resolution: r.resolution,
});

/**
 * Maintenance tickets (FR SUP 002): fault and repair records per station and charger, raised by hand or from an outage,
 * assigned to someone who looks after the station, and closed with what was done. Everyone sees the tickets of the
 * stations in their scope (ticket.read); ticket.manage lets them raise, assign, update, comment and close.
 */
@Injectable()
export class TicketsService {
    constructor(
        private readonly db: DataSource,
        private readonly audit: AuditService,
        private readonly mail: MailService,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    async list(ctx: AccessContext, q: TicketListQueryDto): Promise<TicketPage> {
        const scope = ctx.scopeFor(P.TICKET_READ);
        const params: unknown[] = [];
        const p = (v: unknown) => {
            params.push(v);
            return `$${params.length}`;
        };
        const scopeWhere: string[] = [];
        if (!scope.all) {
            if (!scope.networkIds.length && !scope.stationIds.length) {
                return { ...toPage([], 0, q), counts: { open: 0, inProgress: 0, closed: 0, mine: 0 } };
            }
            scopeWhere.push(`(t.network_id = ANY(${p(scope.networkIds)}::uuid[]) OR t.station_id = ANY(${p(scope.stationIds)}::uuid[]))`);
        }
        const where = [...scopeWhere];
        if (q.status === 'active') where.push(`t.status <> 'closed'`);
        else if (q.status) where.push(`t.status = ${p(q.status)}`);
        if (q.priority) where.push(`t.priority = ${p(q.priority)}`);
        if (q.networkId) where.push(`t.network_id = ${p(q.networkId)}`);
        if (q.stationId) where.push(`t.station_id = ${p(q.stationId)}`);
        if (q.evseId) where.push(`t.evse_id = ${p(q.evseId)}`);
        if (q.assignee === 'none') where.push('t.assignee_id IS NULL');
        else if (q.assignee) where.push(`t.assignee_id = ${p(q.assignee === 'me' ? ctx.userId : q.assignee)}`);
        if (q.q) {
            const number = /^t?-?\s*(\d{1,12})$/i.exec(q.q)?.[1];
            const like = p(`%${q.q.replace(/[\\%_]/g, m => `\\${m}`)}%`);
            where.push(number ? `(t.number = ${p(Number(number))} OR t.title ILIKE ${like})` : `t.title ILIKE ${like}`);
        }
        const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const n = params.length;
        const scopeFilter = scopeWhere.length ? `WHERE ${scopeWhere.join(' AND ')}` : '';

        const [rows, [{ total }], [counts]] = await Promise.all([
            this.db.query(
                `${SELECT} ${filter}
                 ORDER BY (t.status = 'closed'), CASE WHEN t.status <> 'closed' THEN ${PRIORITY_RANK} END,
                          COALESCE(t.closed_at, t.created_at) DESC, t.number DESC
                 LIMIT $${n + 1} OFFSET $${n + 2}`,
                [...params, q.pageSize, (q.page - 1) * q.pageSize],
            ) as Promise<TicketRow[]>,
            this.db.query(`SELECT count(*)::int AS total FROM maintenance_tickets t ${filter}`, params) as Promise<{ total: number }[]>,
            // only the scope's parameters come first in params, so the same numbering holds
            this.db.query(
                `SELECT count(*) FILTER (WHERE t.status = 'open')::int AS open,
                        count(*) FILTER (WHERE t.status = 'in_progress')::int AS "inProgress",
                        count(*) FILTER (WHERE t.status = 'closed')::int AS closed,
                        count(*) FILTER (WHERE t.status <> 'closed' AND t.assignee_id = $${scopeWhere.length ? 3 : 1})::int AS mine
                 FROM maintenance_tickets t ${scopeFilter}`,
                [...params.slice(0, scopeWhere.length ? 2 : 0), ctx.userId],
            ) as Promise<TicketPage['counts'][]>,
        ]);
        return { ...toPage(rows.map(view), total, q), counts: counts! };
    }

    async get(ctx: AccessContext, id: string): Promise<TicketDetailView> {
        const ticket = await this.readable(ctx, id);
        const events = await this.db.query(
            `SELECT x.id, x.at, x.kind, x.body, x.data, ${person('u')} AS "user"
             FROM ticket_events x LEFT JOIN users u ON u.id = x.user_id
             WHERE x.ticket_id = $1 ORDER BY x.at, x.id`,
            [id],
        ) as TicketEventView[];
        return {
            ...ticket,
            events: events.map(e => ({ id: e.id, at: e.at, kind: e.kind, user: e.user, body: e.body, data: e.data })),
            canManage: ctx.canOnStation(P.TICKET_MANAGE, ticket.stationId, ticket.networkId),
        };
    }

    async create(ctx: AccessContext, dto: CreateTicketDto): Promise<TicketDetailView> {
        const [station] = await this.db.query('SELECT id, network_id FROM stations WHERE id = $1', [dto.stationId]) as { id: string; network_id: string }[];
        if (!station || !ctx.canOnStation(P.TICKET_READ, station.id, station.network_id)) throw Errors.notFound('Station');
        if (!ctx.canOnStation(P.TICKET_MANAGE, station.id, station.network_id)) throw Errors.forbidden();

        let evseId = dto.evseId ?? null;
        let connectorNumber = dto.connectorNumber ?? null;
        if (dto.outageId) {
            const [outage] = await this.db.query(
                'SELECT o.evse_id, o.connector_number, e.station_id FROM charger_outages o JOIN evses e ON e.id = o.evse_id WHERE o.id = $1',
                [dto.outageId],
            ) as { evse_id: string; connector_number: number | null; station_id: string }[];
            if (!outage || outage.station_id !== station.id || (evseId && evseId !== outage.evse_id)) {
                throw Errors.badRequest('INVALID_OUTAGE', 'The outage is not one of this charger\'s');
            }
            evseId = outage.evse_id;
            connectorNumber ??= outage.connector_number;
        }
        if (evseId) {
            const [evse] = await this.db.query('SELECT station_id FROM evses WHERE id = $1', [evseId]) as { station_id: string }[];
            if (!evse || evse.station_id !== station.id) throw Errors.badRequest('INVALID_CHARGER', 'The charger is not at this station');
            if (connectorNumber !== null && connectorNumber > 0) {
                const [c] = await this.db.query('SELECT 1 FROM connectors WHERE evse_id = $1 AND connector_number = $2', [evseId, connectorNumber]);
                if (!c) throw Errors.badRequest('INVALID_CONNECTOR', `The charger has no connector ${connectorNumber}`);
            }
        } else if (connectorNumber !== null) {
            throw Errors.badRequest('INVALID_CONNECTOR', 'A connector needs a charger');
        }
        const assignee = dto.assigneeId ? await this.assignable(station.id, dto.assigneeId) : null;

        const id = await this.db.transaction(async m => {
            const [row] = await m.query(
                `INSERT INTO maintenance_tickets (network_id, station_id, evse_id, connector_number, outage_id, category, priority, title,
                                                  description, assignee_id, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, number::int AS number`,
                [station.network_id, station.id, evseId, connectorNumber, dto.outageId ?? null, dto.category, dto.priority, dto.title,
                    dto.description ?? '', assignee?.id ?? null, ctx.userId],
            ) as { id: string; number: number }[];
            await this.event(m, row!.id, ctx.userId, 'created', null, {});
            if (assignee) await this.event(m, row!.id, ctx.userId, 'assigned', null, { from: null, to: assignee });
            await this.audit.record({
                actor: ctx, action: 'ticket.create', resourceType: 'ticket', resourceId: row!.id,
                networkId: station.network_id, stationId: station.id,
                details: { number: row!.number, title: dto.title, category: dto.category, priority: dto.priority, evseId, assigneeId: assignee?.id ?? null },
            }, m);
            return row!.id;
        });
        const created = await this.get(ctx, id);
        if (assignee) await this.tellAssignee(ctx, created, assignee);
        return created;
    }

    async update(ctx: AccessContext, id: string, dto: UpdateTicketDto): Promise<TicketDetailView> {
        const before = await this.manageable(ctx, id);
        const set: string[] = [];
        const params: unknown[] = [id];
        const put = (column: string, value: unknown) => {
            params.push(value);
            set.push(`${column} = $${params.length}`);
        };
        const events: { kind: TicketEventView['kind']; body: string | null; data: Record<string, unknown> }[] = [];
        const audits: { action: string; details: Record<string, unknown> }[] = [];

        const edited: Record<string, unknown> = {};
        if (dto.title !== undefined && dto.title !== before.title) {
            put('title', dto.title);
            edited.title = { from: before.title, to: dto.title };
        }
        if (dto.category !== undefined && dto.category !== before.category) {
            put('category', dto.category);
            edited.category = { from: before.category, to: dto.category };
        }
        if (dto.description !== undefined && dto.description !== before.description) {
            put('description', dto.description);
            edited.description = true;
        }
        if (Object.keys(edited).length) {
            events.push({ kind: 'edited', body: null, data: { changes: edited } });
            audits.push({ action: 'ticket.update', details: { changes: edited } });
        }

        if (dto.priority !== undefined && dto.priority !== before.priority) {
            put('priority', dto.priority);
            events.push({ kind: 'priority', body: null, data: { from: before.priority, to: dto.priority } });
            audits.push({ action: 'ticket.update', details: { changes: { priority: { from: before.priority, to: dto.priority } } } });
        }

        let newAssignee: PersonRef | null = null;
        if (dto.assigneeId !== undefined && dto.assigneeId !== (before.assignee?.id ?? null)) {
            newAssignee = dto.assigneeId ? await this.assignable(before.stationId, dto.assigneeId) : null;
            put('assignee_id', newAssignee?.id ?? null);
            events.push({ kind: 'assigned', body: null, data: { from: before.assignee, to: newAssignee } });
            audits.push({ action: 'ticket.assign', details: { from: before.assignee?.id ?? null, to: newAssignee?.id ?? null } });
        }

        const status = dto.status ?? before.status;
        if (status !== before.status) {
            if (status === 'closed') {
                if (!dto.resolution) throw Errors.badRequest('RESOLUTION_REQUIRED', 'Say what was done to close the ticket');
                put('resolution', dto.resolution);
                set.push('closed_at = now()');
                put('closed_by', ctx.userId);
            } else if (before.status === 'closed') {
                // reopened: the earlier resolution stays in the timeline
                set.push('closed_at = NULL', 'closed_by = NULL', 'resolution = NULL');
            }
            put('status', status);
            events.push({ kind: 'status', body: status === 'closed' ? dto.resolution! : null, data: { from: before.status, to: status } });
            audits.push({ action: 'ticket.status_change', details: { from: before.status, to: status } });
        } else if (dto.resolution !== undefined && status === 'closed' && dto.resolution !== before.resolution) {
            put('resolution', dto.resolution);
            events.push({ kind: 'edited', body: null, data: { changes: { resolution: true } } });
            audits.push({ action: 'ticket.update', details: { changes: { resolution: true } } });
        }

        if (!set.length) return this.get(ctx, id);
        await this.db.transaction(async m => {
            await m.query(`UPDATE maintenance_tickets SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, params);
            for (const e of events) await this.event(m, id, ctx.userId, e.kind, e.body, e.data);
            for (const a of audits) {
                await this.audit.record({
                    actor: ctx, action: a.action, resourceType: 'ticket', resourceId: id, networkId: before.networkId, stationId: before.stationId,
                    details: { number: before.number, ...a.details },
                }, m);
            }
        });
        const after = await this.get(ctx, id);
        if (newAssignee) await this.tellAssignee(ctx, after, newAssignee);
        return after;
    }

    async comment(ctx: AccessContext, id: string, body: string): Promise<TicketDetailView> {
        await this.manageable(ctx, id);
        await this.db.transaction(async m => {
            await this.event(m, id, ctx.userId, 'comment', body, {});
            await m.query('UPDATE maintenance_tickets SET updated_at = now() WHERE id = $1', [id]);
        });
        return this.get(ctx, id);
    }

    /** Who a ticket at this station can be assigned to: active users who may manage its tickets. */
    async assignees(ctx: AccessContext, stationId: string): Promise<PersonRef[]> {
        const [station] = await this.db.query('SELECT id, network_id FROM stations WHERE id = $1', [stationId]) as { id: string; network_id: string }[];
        if (!station || !ctx.canOnStation(P.TICKET_READ, station.id, station.network_id)) throw Errors.notFound('Station');
        return this.eligible(stationId);
    }

    private async eligible(stationId: string, userId?: string): Promise<PersonRef[]> {
        return await this.db.query(
            `SELECT DISTINCT u.id, u.full_name AS "fullName", u.email
             FROM stations s
             JOIN user_role_assignments a ON a.effective_from <= now() AND (a.effective_to IS NULL OR a.effective_to > now())
             JOIN roles r ON r.code = a.role_code
             JOIN role_permissions rp ON rp.role_code = a.role_code AND rp.permission_code = $2
             JOIN users u ON u.id = a.user_id AND u.status = 'active'
             WHERE s.id = $1 AND (r.scope_type = 'platform' OR a.network_id = s.network_id OR a.station_id = s.id)
               ${userId ? 'AND u.id = $3' : ''}
             ORDER BY "fullName", u.email`,
            userId ? [stationId, P.TICKET_MANAGE, userId] : [stationId, P.TICKET_MANAGE],
        ) as PersonRef[];
    }

    private async assignable(stationId: string, userId: string): Promise<PersonRef> {
        const [user] = await this.eligible(stationId, userId);
        if (!user) throw Errors.badRequest('INVALID_ASSIGNEE', 'This person cannot take tickets for this station');
        return user;
    }

    private async readable(ctx: AccessContext, id: string): Promise<TicketView> {
        const [row] = await this.db.query(`${SELECT} WHERE t.id = $1`, [id]) as TicketRow[];
        // out-of-scope tickets look like they do not exist (spec 11.4)
        if (!row || !ctx.canOnStation(P.TICKET_READ, row.station_id, row.network_id)) throw Errors.notFound('Ticket');
        return view(row);
    }

    private async manageable(ctx: AccessContext, id: string): Promise<TicketView> {
        const ticket = await this.readable(ctx, id);
        if (!ctx.canOnStation(P.TICKET_MANAGE, ticket.stationId, ticket.networkId)) throw Errors.forbidden();
        return ticket;
    }

    private async event(m: EntityManager, ticketId: string, userId: string | null, kind: TicketEventView['kind'], body: string | null, data: Record<string, unknown>) {
        await m.query('INSERT INTO ticket_events (ticket_id, user_id, kind, body, data) VALUES ($1, $2, $3, $4, $5)', [ticketId, userId, kind, body, data]);
    }

    /** Emails the new assignee, unless they assigned it to themselves. */
    private async tellAssignee(ctx: AccessContext, t: TicketView, to: PersonRef): Promise<void> {
        if (to.id === ctx.userId) return;
        const [me] = await this.db.query('SELECT full_name FROM users WHERE id = $1', [ctx.userId]) as { full_name: string }[];
        await this.mail.sendTicketAssigned(to.email, to.fullName, {
            number: t.number, title: t.title, priority: t.priority,
            where: [t.stationName, t.chargerName].filter(Boolean).join(', '),
            assignedBy: me?.full_name ?? 'Someone', link: `${this.config.portalUrl}/tickets/${t.id}`,
        });
    }
}
