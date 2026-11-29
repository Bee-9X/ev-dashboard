import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { P } from '../access/permissions';
import { SERVER_RESTART_REASON } from '../charging/charging.server';
import { APP_CONFIG, AppConfig } from '../config/config';
import { MailService } from '../mail/mail.service';
import type { AlertMailItem } from '../mail/templates';
import { AlertKind, alertText } from './alert-text';

const CHECK_MS = 15000;
const PURGE_MS = 3600 * 1000;
// notifications are kept this long; outages are kept for reporting
const NOTIFICATION_RETENTION_DAYS = 180;
// only one API instance checks at a time
const LOCK_KEY = 7401355001;

export interface MonitorResult {
    opened: number;
    closed: number;
    /** Alerts raised (each goes to every admin of the charger). */
    alerts: number;
}

interface DueAlert { id: string; event: AlertKind }

interface OutageRow {
    id: string; evse_id: string; kind: 'offline' | 'fault'; connector_number: number | null; started_at: Date; ended_at: Date | null;
    reason: string | null; charger: string; station: string; station_id: string; time_zone: string;
}

interface Recipient { station_id: string; id: string; email: string; full_name: string; alert_emails: boolean }

/**
 * Watches the live state for outages (spec 5.4): a charger offline, or a connector reporting Faulted. Each one is
 * recorded with its start and end, and the charger's Network Admins and Station Admins are told, in the portal and by
 * email: when a charger has been offline for ALERT_OFFLINE_AFTER_SEC, at once for a fault, and again when it recovers.
 *
 * It compares state rather than reacting to single events, so it also catches up after a restart and never alerts
 * twice. Chargers marked offline only because the API restarted get CHARGER_OFFLINE_AFTER_SEC to reconnect first.
 * Disabled chargers and connectors are not watched.
 */
@Injectable()
export class OutageMonitor implements OnApplicationBootstrap, OnApplicationShutdown {
    private readonly logger = new Logger('Outages');
    private timer: NodeJS.Timeout | null = null;
    private running: Promise<MonitorResult> | null = null;
    private lastPurge = 0;

    constructor(
        private readonly db: DataSource,
        private readonly mail: MailService,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    onApplicationBootstrap(): void {
        this.timer = setInterval(() => void this.check().catch(err => this.logger.error(`Outage check failed: ${err.message}`)), CHECK_MS);
        this.timer.unref();
    }

    onApplicationShutdown(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    /** One check; runs on a timer, and tests call it directly. Overlapping calls share one run. */
    check(): Promise<MonitorResult> {
        this.running ??= this.run().finally(() => {
            this.running = null;
        });
        return this.running;
    }

    private async run(): Promise<MonitorResult> {
        const mails = new Map<string, { email: string; fullName: string; items: AlertMailItem[] }>();
        const result = await this.db.transaction(async m => {
            const [{ locked }] = await m.query('SELECT pg_try_advisory_xact_lock($1) AS locked', [LOCK_KEY]);
            if (!locked) return { opened: 0, closed: 0, alerts: 0 };
            const closed = await this.close(m);
            const opened = await this.open(m);
            const due = await this.claimAlerts(m);
            if (due.length) await this.notify(m, due, mails);
            if (Date.now() - this.lastPurge > PURGE_MS) {
                this.lastPurge = Date.now();
                await m.query(`DELETE FROM notifications WHERE created_at < now() - make_interval(days => $1)`, [NOTIFICATION_RETENTION_DAYS]);
            }
            return { opened, closed, alerts: due.length };
        });
        // after the commit: a slow or failing mail server must not hold the check up (MailService logs failures)
        for (const r of mails.values()) await this.mail.sendChargerAlerts(r.email, r.fullName, r.items);
        if (result.opened || result.closed) this.logger.log(`Outages: ${result.opened} started, ${result.closed} ended`);
        return result;
    }

    private async open(m: EntityManager): Promise<number> {
        const offline: unknown[] = await m.query(
            `INSERT INTO charger_outages (evse_id, kind, started_at, reason)
             SELECT l.evse_id, 'offline', COALESCE(l.disconnected_at, now()), left(l.disconnect_reason, 300)
             FROM evse_live_states l JOIN evses e ON e.id = l.evse_id
             WHERE l.connection_state = 'offline' AND e.status = 'active'
               AND (l.disconnect_reason IS DISTINCT FROM $1 OR l.disconnected_at < now() - make_interval(secs => $2))
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [SERVER_RESTART_REASON, this.config.chargerOfflineAfterSec],
        );
        const faults: unknown[] = await m.query(
            `INSERT INTO charger_outages (evse_id, kind, connector_number, started_at, reason)
             SELECT c.evse_id, 'fault', c.connector_number, c.status_at,
                    left(NULLIF(concat_ws(' · ', NULLIF(c.error_code, 'NoError'), c.info, c.vendor_error_code), ''), 300)
             FROM connector_live_states c JOIN evses e ON e.id = c.evse_id
             WHERE c.status = 'Faulted' AND e.status = 'active'
               AND NOT EXISTS (SELECT 1 FROM connectors k
                               WHERE k.evse_id = c.evse_id AND k.connector_number = c.connector_number AND k.status = 'disabled')
             ON CONFLICT DO NOTHING
             RETURNING id`,
        );
        return offline.length + faults.length;
    }

    private async close(m: EntityManager): Promise<number> {
        const count = (rows: unknown) => (rows as [unknown[], number])[1] ?? 0;
        let closed = 0;
        // back online
        closed += count(await m.query(
            `UPDATE charger_outages o SET ended_at = GREATEST(o.started_at, COALESCE(l.connected_at, now())), resolution = 'recovered'
             FROM evse_live_states l
             WHERE o.kind = 'offline' AND o.ended_at IS NULL AND l.evse_id = o.evse_id AND l.connection_state = 'online'`,
        ));
        // the fault cleared
        closed += count(await m.query(
            `UPDATE charger_outages o SET ended_at = GREATEST(o.started_at, c.status_at), resolution = 'recovered'
             FROM connector_live_states c
             WHERE o.kind = 'fault' AND o.ended_at IS NULL
               AND c.evse_id = o.evse_id AND c.connector_number = o.connector_number AND c.status <> 'Faulted'`,
        ));
        // no longer watched: the charger, or the faulty connector, was disabled
        closed += count(await m.query(
            `UPDATE charger_outages o SET ended_at = GREATEST(o.started_at, now()), resolution = 'stopped'
             FROM evses e
             WHERE o.ended_at IS NULL AND e.id = o.evse_id
               AND (e.status <> 'active'
                    OR (o.kind = 'fault' AND EXISTS (SELECT 1 FROM connectors k WHERE k.evse_id = o.evse_id
                                                     AND k.connector_number = o.connector_number AND k.status = 'disabled')))`,
        ));
        return closed;
    }

    /** Marks what is due as announced, and returns it. */
    private async claimAlerts(m: EntityManager): Promise<DueAlert[]> {
        const [started] = await m.query(
            `UPDATE charger_outages SET alerted_at = now()
             WHERE ended_at IS NULL AND alerted_at IS NULL
               AND (kind = 'fault' OR started_at <= now() - make_interval(secs => $1))
             RETURNING id, CASE kind WHEN 'offline' THEN 'charger_offline' ELSE 'charger_fault' END AS event`,
            [this.config.alertOfflineAfterSec],
        ) as [DueAlert[], number];
        // only outages that were announced get a recovery alert
        const [ended] = await m.query(
            `UPDATE charger_outages SET recovery_alerted_at = now()
             WHERE resolution = 'recovered' AND alerted_at IS NOT NULL AND recovery_alerted_at IS NULL
             RETURNING id, CASE kind WHEN 'offline' THEN 'charger_online' ELSE 'fault_cleared' END AS event`,
        ) as [DueAlert[], number];
        return [...started, ...ended];
    }

    private async notify(m: EntityManager, due: DueAlert[], mails: Map<string, { email: string; fullName: string; items: AlertMailItem[] }>) {
        const rows: OutageRow[] = await m.query(
            `SELECT o.id, o.evse_id, o.kind, o.connector_number, o.started_at, o.ended_at, o.reason,
                    COALESCE(e.name, e.protocol_identity) AS charger, s.name AS station, e.station_id,
                    COALESCE(s.time_zone, n.time_zone) AS time_zone
             FROM charger_outages o
             JOIN evses e ON e.id = o.evse_id JOIN stations s ON s.id = e.station_id JOIN networks n ON n.id = e.network_id
             WHERE o.id = ANY($1::uuid[])
             ORDER BY o.started_at`,
            [due.map(d => d.id)],
        );
        const recipients: Recipient[] = await m.query(
            `SELECT DISTINCT s.id AS station_id, u.id, u.email, u.full_name, u.alert_emails
             FROM stations s
             JOIN networks n ON n.id = s.network_id AND n.status = 'active'
             JOIN user_role_assignments a ON (a.network_id = s.network_id OR (a.station_id = s.id AND s.status = 'active'))
             JOIN roles r ON r.code = a.role_code AND r.scope_type IN ('network', 'station')
             JOIN role_permissions rp ON rp.role_code = a.role_code AND rp.permission_code = $2
             JOIN users u ON u.id = a.user_id AND u.status = 'active'
             WHERE s.id = ANY($1::uuid[]) AND a.effective_from <= now() AND (a.effective_to IS NULL OR a.effective_to > now())`,
            [[...new Set(rows.map(r => r.station_id))], P.EVSE_READ],
        );

        const insert = { user: [] as string[], kind: [] as string[], evse: [] as string[], outage: [] as string[], title: [] as string[], body: [] as string[] };
        for (const row of rows) {
            const event = due.find(d => d.id === row.id)!.event;
            const text = alertText({
                kind: event, charger: row.charger, station: row.station, connectorNumber: row.connector_number,
                startedAt: row.started_at, endedAt: row.ended_at, reason: row.reason, timeZone: row.time_zone,
            });
            const link = `${this.config.portalUrl}/stations/chargers/${row.evse_id}`;
            for (const u of recipients.filter(r => r.station_id === row.station_id)) {
                insert.user.push(u.id);
                insert.kind.push(event);
                insert.evse.push(row.evse_id);
                insert.outage.push(row.id);
                insert.title.push(text.title.slice(0, 200));
                insert.body.push(text.body.slice(0, 1000));
                if (!u.alert_emails) continue;
                const mail = mails.get(u.id) ?? { email: u.email, fullName: u.full_name, items: [] };
                mail.items.push({ ...text, link });
                mails.set(u.id, mail);
            }
            this.logger.log(`${text.title} (${recipients.filter(r => r.station_id === row.station_id).length} admins told)`);
        }
        if (insert.user.length) {
            await m.query(
                `INSERT INTO notifications (user_id, kind, evse_id, outage_id, title, body)
                 SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::uuid[], $5::text[], $6::text[])`,
                [insert.user, insert.kind, insert.evse, insert.outage, insert.title, insert.body],
            );
        }
    }
}
