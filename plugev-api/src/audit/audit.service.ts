import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { currentRequest } from '../common/request-context';
import type { AccessContext } from '../access/access-context';
import { P } from '../access/permissions';
import { Page, toPage } from '../common/pagination';
import { AuditLogEntity, AuditOutcome } from '../database/entities';

/** The first part of an action ("evse" in "evse.command"): the kind of thing it changed. */
export const AUDIT_AREAS = ['auth', 'user', 'role', 'network', 'station', 'evse', 'connector', 'report', 'ticket', 'tariff', 'offer'];

/** One audit record as the portal shows it: the stored record, plus names for the ids in it. */
export interface AuditRecordView {
    id: string;
    occurredAt: Date;
    actorUserId: string | null;
    actorRoles: string[];
    /** Who did it; null for the system (e.g. a lockout after failed sign-ins). */
    actor: { fullName: string; email: string } | null;
    networkId: string | null;
    networkName: string | null;
    stationId: string | null;
    stationName: string | null;
    action: string;
    resourceType: string;
    resourceId: string | null;
    /** The resource's current name (a user's name, a charger's name or Charger ID); null if it no longer exists. */
    resourceName: string | null;
    outcome: AuditOutcome;
    correlationId: string | null;
    ip: string | null;
    details: Record<string, unknown>;
}

export interface AuditQuery {
    page: number;
    pageSize: number;
    action?: string;
    area?: string;
    resourceType?: string;
    resourceId?: string;
    actorUserId?: string;
    actor?: string;
    networkId?: string;
    stationId?: string;
    outcome?: string;
    from?: string;
    to?: string;
}

export interface AuditEntry {
    actor?: AccessContext | { userId: string | null; roles?: string[] } | null;
    action: string; // e.g. "user.invite", "network.create"
    resourceType: string;
    resourceId?: string | null;
    networkId?: string | null;
    stationId?: string | null;
    outcome?: AuditOutcome;
    details?: Record<string, unknown>;
}

/**
 * Writes the append-only audit trail (spec 3.2, 11.3). Pass the transaction's EntityManager so the
 * audit row commits or rolls back together with the change it describes.
 */
@Injectable()
export class AuditService {
    constructor(private readonly db: DataSource) {}

    async record(entry: AuditEntry, manager: EntityManager = this.db.manager): Promise<void> {
        const req = currentRequest();
        const actor = entry.actor;
        const roles = actor && 'grants' in actor ? actor.roles : actor?.roles ?? [];
        await manager.save(manager.create(AuditLogEntity, {
            occurredAt: new Date(),
            actorUserId: actor?.userId ?? null,
            actorRoles: roles,
            networkId: entry.networkId ?? null,
            stationId: entry.stationId ?? null,
            action: entry.action,
            resourceType: entry.resourceType,
            resourceId: entry.resourceId ?? null,
            outcome: entry.outcome ?? 'success',
            correlationId: req?.correlationId ?? null,
            ip: req?.ip ?? null,
            details: entry.details ?? {},
        }));
    }

    /**
     * The audit trail, newest first (spec 3.2, 11.3). Super Admins see everything; Network Admins see the records of
     * their own networks.
     */
    async list(ctx: AccessContext, q: AuditQuery): Promise<Page<AuditRecordView>> {
        const scope = ctx.scopeFor(P.AUDIT_READ);
        const where: string[] = [];
        const params: unknown[] = [];
        const add = (sql: (n: string) => string, value: unknown) => {
            params.push(value);
            where.push(sql(`$${params.length}`));
        };
        if (!scope.all) {
            if (scope.networkIds.length === 0) return toPage([], 0, q);
            add(n => `a.network_id = ANY(${n}::uuid[])`, scope.networkIds);
        }
        if (q.action) add(n => `a.action = ${n}`, q.action);
        if (q.area) add(n => `a.action LIKE ${n}`, `${q.area}.%`);
        if (q.resourceType) add(n => `a.resource_type = ${n}`, q.resourceType);
        if (q.resourceId) add(n => `a.resource_id = ${n}`, q.resourceId);
        if (q.actorUserId) add(n => `a.actor_user_id = ${n}`, q.actorUserId);
        if (q.actor) add(n => `(u.full_name ILIKE ${n} OR u.email ILIKE ${n})`, `%${q.actor.replace(/[\\%_]/g, m => `\\${m}`)}%`);
        if (q.networkId) add(n => `a.network_id = ${n}`, q.networkId);
        if (q.stationId) add(n => `a.station_id = ${n}`, q.stationId);
        if (q.outcome) add(n => `a.outcome = ${n}`, q.outcome);
        if (q.from) add(n => `a.occurred_at >= ${n}`, new Date(q.from));
        if (q.to) add(n => `a.occurred_at < ${n}`, new Date(q.to));

        const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const [rows, [{ total }]] = await Promise.all([
            this.db.query(
                `SELECT a.id, a.occurred_at, a.actor_user_id, a.actor_roles, a.network_id, a.station_id, a.action,
                        a.resource_type, a.resource_id, a.outcome, a.correlation_id, a.ip, a.details,
                        u.full_name AS actor_name, u.email AS actor_email, n.name AS network_name, s.name AS station_name,
                        CASE a.resource_type
                            WHEN 'user' THEN (SELECT x.full_name FROM users x WHERE x.id::text = a.resource_id)
                            WHEN 'network' THEN (SELECT x.name FROM networks x WHERE x.id::text = a.resource_id)
                            WHEN 'station' THEN (SELECT x.name FROM stations x WHERE x.id::text = a.resource_id)
                            WHEN 'evse' THEN (SELECT COALESCE(x.name, x.protocol_identity) FROM evses x WHERE x.id::text = a.resource_id)
                            WHEN 'connector' THEN (SELECT COALESCE(e.name, e.protocol_identity) || ', connector ' || c.connector_number
                                                   FROM connectors c JOIN evses e ON e.id = c.evse_id WHERE c.id::text = a.resource_id)
                            WHEN 'offer' THEN (SELECT x.name FROM offers x WHERE x.id::text = a.resource_id)
                            WHEN 'report' THEN initcap(a.resource_id) || ' report'
                            WHEN 'ticket' THEN (SELECT 'T-' || x.number || ': ' || x.title FROM maintenance_tickets x WHERE x.id::text = a.resource_id)
                        END AS resource_name
                 FROM audit_logs a
                 LEFT JOIN users u ON u.id = a.actor_user_id
                 LEFT JOIN networks n ON n.id = a.network_id
                 LEFT JOIN stations s ON s.id = a.station_id
                 ${filter}
                 ORDER BY a.occurred_at DESC, a.id
                 LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
                [...params, q.pageSize, (q.page - 1) * q.pageSize],
            ) as Promise<AuditRow[]>,
            this.db.query(
                `SELECT count(*)::int AS total FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ${filter}`,
                params,
            ) as Promise<{ total: number }[]>,
        ]);
        return toPage(rows.map(r => ({
            id: r.id,
            occurredAt: r.occurred_at,
            actorUserId: r.actor_user_id,
            actorRoles: r.actor_roles,
            actor: r.actor_user_id && r.actor_name !== null ? { fullName: r.actor_name, email: r.actor_email! } : null,
            networkId: r.network_id,
            networkName: r.network_name,
            stationId: r.station_id,
            stationName: r.station_name,
            action: r.action,
            resourceType: r.resource_type,
            resourceId: r.resource_id,
            resourceName: r.resource_name,
            outcome: r.outcome,
            correlationId: r.correlation_id,
            ip: r.ip,
            details: r.details,
        })), total, q);
    }
}

interface AuditRow {
    id: string; occurred_at: Date; actor_user_id: string | null; actor_roles: string[]; network_id: string | null; station_id: string | null;
    action: string; resource_type: string; resource_id: string | null; outcome: AuditOutcome; correlation_id: string | null; ip: string | null;
    details: Record<string, unknown>; actor_name: string | null; actor_email: string | null; network_name: string | null;
    station_name: string | null; resource_name: string | null;
}
