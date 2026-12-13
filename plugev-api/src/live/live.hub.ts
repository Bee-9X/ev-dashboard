import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Client } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/config';

export const LIVE_CHANNEL = 'plugev_live';

/** Something changed (see the LiveNotifications migration). Only ids: the portal re-reads what it shows. */
export interface LiveChange {
    kind: 'charger' | 'session' | 'command' | 'notification' | 'ticket';
    evseId: string | null;
    stationId: string;
    networkId: string;
    /** The session, command, notification or ticket, for those kinds. */
    id: string | null;
    /** Notifications: whose it is (only that user is told). */
    userId: string | null;
}

/**
 * A batch of changes, or `resync`: notices may have been missed (the database connection was lost), so whoever
 * listens should re-read everything it shows.
 */
export type LiveBatch = { changes: LiveChange[] } | { resync: true };
type Listener = (batch: LiveBatch) => void;

const KINDS = new Set(['charger', 'session', 'command', 'notification', 'ticket']);
const UUID = /^[0-9a-f-]{36}$/i;

/** Parses a notice; anything unexpected is dropped. */
export function parseNotice(payload: string | undefined): LiveChange | null {
    if (!payload) return null;
    let p: Record<string, unknown>;
    try {
        p = JSON.parse(payload);
    } catch {
        return null;
    }
    const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null);
    const stationId = id(p.s);
    const networkId = id(p.n);
    const userId = id(p.u);
    if (!KINDS.has(p.k as string) || !stationId || !networkId) return null;
    if (p.k === 'notification' && !userId) return null;
    return { kind: p.k as LiveChange['kind'], evseId: id(p.e), stationId, networkId, id: id(p.id), userId };
}

// changes are collected this long, so a burst (a status and a meter reading at once) goes out as one batch
const BATCH_MS = 250;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30000;

/**
 * Listens to the database's change notices on one dedicated connection and hands them, batched and without
 * duplicates, to the open live streams. Reconnects by itself; after a reconnect it tells listeners to resync.
 */
@Injectable()
export class LiveHub implements OnModuleInit, OnApplicationShutdown {
    private readonly logger = new Logger('Live');
    private readonly listeners = new Set<Listener>();
    private client: Client | null = null;
    private pending = new Map<string, LiveChange>();
    private flushTimer: NodeJS.Timeout | null = null;
    private retryTimer: NodeJS.Timeout | null = null;
    private retryMs = RETRY_MIN_MS;
    private stopped = false;
    private everConnected = false;

    constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

    async onModuleInit(): Promise<void> {
        await this.connect();
    }

    async onApplicationShutdown(): Promise<void> {
        this.stopped = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        if (this.flushTimer) clearTimeout(this.flushTimer);
        const c = this.client;
        this.client = null;
        await c?.end().catch(() => undefined);
    }

    /** Whether notices are arriving right now. */
    get listening(): boolean {
        return this.client !== null;
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Hands a change to the listeners as if the database had announced it (and for tests). */
    publish(change: LiveChange): void {
        this.pending.set(`${change.kind}|${change.evseId}|${change.stationId}|${change.id}|${change.userId}`, change);
        this.flushTimer ??= setTimeout(() => this.flush(), BATCH_MS);
    }

    private flush(): void {
        this.flushTimer = null;
        const changes = [...this.pending.values()];
        this.pending.clear();
        if (changes.length) this.emit({ changes });
    }

    private emit(batch: LiveBatch): void {
        for (const l of this.listeners) {
            try {
                l(batch);
            } catch (err) {
                this.logger.warn(`A live stream failed: ${(err as Error).message}`);
            }
        }
    }

    private async connect(): Promise<void> {
        if (this.stopped) return;
        const client = new Client({
            connectionString: this.config.databaseUrl,
            ssl: this.config.dbSsl ? { rejectUnauthorized: true } : false,
            application_name: 'plugev-api live',
        });
        client.on('notification', n => {
            if (n.channel !== LIVE_CHANNEL) return;
            const change = parseNotice(n.payload);
            if (change) this.publish(change);
        });
        client.on('error', err => this.lost(client, err.message));
        client.on('end', () => this.lost(client, 'connection closed'));
        try {
            await client.connect();
            await client.query(`LISTEN ${LIVE_CHANNEL}`);
        } catch (err) {
            await client.end().catch(() => undefined);
            this.lost(client, (err as Error).message);
            return;
        }
        if (this.stopped) {
            await client.end().catch(() => undefined);
            return;
        }
        this.client = client;
        this.retryMs = RETRY_MIN_MS;
        if (this.everConnected) {
            this.logger.log('Listening for changes again');
            // anything that changed while we were away was not announced to us
            this.emit({ resync: true });
        }
        this.everConnected = true;
    }

    private lost(client: Client, reason: string): void {
        if (this.stopped) return;
        if (this.client && this.client !== client) return; // an old connection
        if (this.retryTimer) return; // already reconnecting
        this.client = null;
        client.removeAllListeners('end');
        client.end().catch(() => undefined);
        this.logger.warn(`Lost the database connection for live updates (${reason}); retrying in ${this.retryMs / 1000}s`);
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.connect();
        }, this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    }
}
