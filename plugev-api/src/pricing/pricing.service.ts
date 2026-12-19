import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AccessContext } from '../access/access-context';
import { P } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/errors';
import { APP_CONFIG, AppConfig } from '../config/config';
import { OfferDto, SetPriceDto } from './pricing.dto';
import { money, offerAppliesSql, Price, priceAt } from './pricing.rules';

export interface PriceView extends Price {
    since: Date;
    setBy: string | null;
}

export interface PricingView {
    networkId: string;
    /** What new prices are set in. */
    currency: string;
    /** The network's price; null until one is set. */
    price: PriceView | null;
    /** Every station; price is null where the network's applies. */
    stations: { id: string; name: string; price: PriceView | null }[];
}

interface Schedule {
    startsOn: string;
    endsOn: string | null;
    days: number[];
    fromTime: string | null;
    toTime: string | null;
}

export interface OfferView extends Schedule {
    id: string;
    networkId: string;
    stationId: string | null;
    stationName: string | null;
    name: string;
    percentOff: number;
    /** Only for drivers who scan first; false: for everyone. */
    requiresScan: boolean;
    /** running: drivers get it right now; waiting: not at this hour or day, or not started yet; ended: over, or stopped. */
    state: 'running' | 'waiting' | 'ended';
    /** Sessions that got it, and what it took off the finished ones, per currency. */
    sessions: number;
    discounts: { currency: string; amount: number }[];
}

/** What anyone who scans a connector's QR sticker sees. No ids, and nothing about sessions. */
export interface PublicConnectorView {
    code: string;
    station: string;
    address: string | null;
    charger: string | null;
    connectorNumber: number;
    connectorType: string;
    currentType: string;
    maxPowerKw: number;
    state: 'available' | 'in_use' | 'unavailable';
    price: Price | null;
    /** The offer running now, and the price with it. With requiresScan it must be held first. */
    offer: (Schedule & { name: string; percentOff: number; requiresScan: boolean; pricePerKwh: number; startFee: number }) | null;
    /** Held by a scan: the next session here gets it if it starts in time. */
    held: { name: string; percentOff: number; pricePerKwh: number; startFee: number; until: Date } | null;
    /** Other offers here that are not over. */
    otherOffers: (Schedule & { name: string; percentOff: number })[];
}

interface OfferRow {
    id: string; network_id: string; station_id: string | null; station_name: string | null; name: string; percent_off: number;
    requires_scan: boolean; starts_on: string; ends_on: string | null; days: number[]; from_time: string | null; to_time: string | null;
    state: OfferView['state']; sessions: number; discounts: { currency: string; amount: number }[] | null;
}

const OFFER_COLUMNS = `o.id, o.name, o.percent_off, o.requires_scan, to_char(o.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(o.ends_on, 'YYYY-MM-DD') AS ends_on,
    o.days, to_char(o.from_time, 'HH24:MI') AS from_time, to_char(o.to_time, 'HH24:MI') AS to_time`;
/** The time now at the station `st` (or at network `n`, for an offer at all its stations). */
const LOCAL_NOW = `(now() AT TIME ZONE COALESCE(st.time_zone, n.time_zone, 'UTC'))`;
const RUNNING = offerAppliesSql('now()', LOCAL_NOW);

const schedule = (r: Pick<OfferRow, 'starts_on' | 'ends_on' | 'days' | 'from_time' | 'to_time'>): Schedule =>
    ({ startsOn: r.starts_on, endsOn: r.ends_on, days: r.days, fromTime: r.from_time, toTime: r.to_time });

/** How long a scan holds an offer: time to plug in and start. */
const HOLD_MINUTES = 15;

/** Prices and QR offers, for those with tariff.manage on the network (FR TAR 001), and what drivers see of them. */
@Injectable()
export class PricingService {
    constructor(
        private readonly db: DataSource,
        private readonly audit: AuditService,
        @Inject(APP_CONFIG) private readonly config: AppConfig,
    ) {}

    async pricing(ctx: AccessContext, networkId: string): Promise<PricingView> {
        const network = await this.network(ctx, networkId);
        const rows = await this.db.query(
            `SELECT t.station_id, t.currency, t.price_per_kwh, t.start_fee, t.valid_from, u.full_name
             FROM tariffs t LEFT JOIN users u ON u.id = t.created_by WHERE t.network_id = $1 AND t.valid_to IS NULL`,
            [networkId],
        ) as { station_id: string | null; currency: string; price_per_kwh: string; start_fee: string; valid_from: Date; full_name: string | null }[];
        const stations = await this.db.query(
            'SELECT id, name FROM stations WHERE network_id = $1 ORDER BY name, id', [networkId],
        ) as { id: string; name: string }[];
        const priceOf = (stationId: string | null): PriceView | null => {
            const r = rows.find(x => x.station_id === stationId);
            return r ? {
                currency: r.currency, pricePerKwh: Number(r.price_per_kwh), startFee: Number(r.start_fee), since: r.valid_from, setBy: r.full_name,
            } : null;
        };
        return { networkId, currency: network.default_currency, price: priceOf(null), stations: stations.map(s => ({ ...s, price: priceOf(s.id) })) };
    }

    /** Sets a price from now on. Sessions already running keep the price they started with. */
    async setPrice(ctx: AccessContext, dto: SetPriceDto): Promise<PricingView> {
        const network = await this.network(ctx, dto.networkId, true);
        const stationId = dto.stationId ?? null;
        if (stationId) await this.station(stationId, dto.networkId);
        await this.db.transaction(async m => {
            const before = await this.closePrice(m, dto.networkId, stationId);
            await m.query(
                `INSERT INTO tariffs (network_id, station_id, currency, price_per_kwh, start_fee, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
                [dto.networkId, stationId, network.default_currency, dto.pricePerKwh, dto.startFee, ctx.userId],
            );
            await this.auditPrice(m, ctx, 'tariff.set', dto.networkId, stationId, {
                changes: {
                    pricePerKwh: { from: before?.pricePerKwh ?? null, to: dto.pricePerKwh },
                    startFee: { from: before?.startFee ?? null, to: dto.startFee },
                },
                currency: network.default_currency,
            });
        });
        return this.pricing(ctx, dto.networkId);
    }

    /** The station goes back to its network's price. */
    async removeStationPrice(ctx: AccessContext, networkId: string, stationId: string): Promise<PricingView> {
        await this.network(ctx, networkId, true);
        await this.station(stationId, networkId);
        await this.db.transaction(async m => {
            if (await this.closePrice(m, networkId, stationId)) await this.auditPrice(m, ctx, 'tariff.remove', networkId, stationId, {});
        });
        return this.pricing(ctx, networkId);
    }

    async offers(ctx: AccessContext, networkId: string): Promise<OfferView[]> {
        await this.network(ctx, networkId);
        return this.offerViews('o.network_id = $1', networkId);
    }

    async createOffer(ctx: AccessContext, dto: OfferDto): Promise<OfferView> {
        await this.network(ctx, dto.networkId, true);
        await this.checkOffer(dto);
        const id = await this.db.transaction(async m => {
            const [row] = await m.query(
                `INSERT INTO offers (network_id, station_id, name, percent_off, starts_on, ends_on, days, from_time, to_time, requires_scan, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
                [dto.networkId, ...this.offerParams(dto), ctx.userId],
            ) as { id: string }[];
            await this.auditOffer(m, ctx, 'offer.create', row!.id, dto);
            return row!.id;
        });
        return (await this.offerViews('o.id = $1', id))[0]!;
    }

    /** Changes an offer for sessions that start from now on. */
    async updateOffer(ctx: AccessContext, id: string, dto: OfferDto): Promise<OfferView> {
        const before = await this.offer(ctx, id);
        if (before.networkId !== dto.networkId) throw Errors.badRequest('INVALID_NETWORK', 'An offer cannot move to another network');
        if (before.state === 'ended') throw Errors.conflict('This offer has ended. Create a new one instead.', 'OFFER_ENDED');
        await this.checkOffer(dto);
        await this.db.transaction(async m => {
            await m.query(
                `UPDATE offers SET station_id = $2, name = $3, percent_off = $4, starts_on = $5, ends_on = $6, days = $7,
                                   from_time = $8, to_time = $9, requires_scan = $10, updated_at = now() WHERE id = $1`,
                [id, ...this.offerParams(dto)],
            );
            await this.auditOffer(m, ctx, 'offer.update', id, dto);
        });
        return (await this.offerViews('o.id = $1', id))[0]!;
    }

    async endOffer(ctx: AccessContext, id: string): Promise<OfferView> {
        const before = await this.offer(ctx, id);
        if (before.state !== 'ended') {
            await this.db.transaction(async m => {
                await m.query('UPDATE offers SET ended_at = now(), updated_at = now() WHERE id = $1 AND ended_at IS NULL', [id]);
                await this.audit.record({
                    actor: ctx, action: 'offer.end', resourceType: 'offer', resourceId: id, networkId: before.networkId, stationId: before.stationId,
                }, m);
            });
        }
        return (await this.offerViews('o.id = $1', id))[0]!;
    }

    /** For whoever scans a connector's sticker, signed in or not. */
    async publicConnector(code: string): Promise<PublicConnectorView> {
        return (await this.scanned(code)).view;
    }

    /** The driver asks for the offer that needs a scan: the next session on this connector gets it, if it starts in time. */
    async holdOffer(code: string): Promise<PublicConnectorView> {
        const { view, evseId, offerId } = await this.scanned(code);
        if (view.held) return view;
        if (!offerId || !view.offer?.requiresScan) throw Errors.conflict('This offer is not running any more', 'NO_OFFER');
        if (view.state !== 'available') throw Errors.conflict('This connector is not free right now', 'CONNECTOR_NOT_FREE');
        // replaces a hold that ran out
        await this.db.query(
            `INSERT INTO offer_holds (evse_id, connector_number, offer_id, percent_off, held_until)
             VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
             ON CONFLICT (evse_id, connector_number) DO UPDATE
             SET offer_id = EXCLUDED.offer_id, percent_off = EXCLUDED.percent_off, held_from = EXCLUDED.held_from, held_until = EXCLUDED.held_until`,
            [evseId, view.connectorNumber, offerId, view.offer.percentOff, HOLD_MINUTES],
        );
        return this.publicConnector(code);
    }

    private async scanned(code: string): Promise<{ view: PublicConnectorView; evseId: string; offerId: string | null }> {
        const match = /^([A-Z0-9]{4,12})-(\d{1,2})$/.exec(code.toUpperCase());
        if (!match) throw Errors.notFound('Connector');
        const [c] = await this.db.query(
            `SELECT e.id AS evse_id, st.id AS station_id, st.name AS station, st.address, e.name AS charger, c.connector_number, c.connector_type,
                    c.current_type, c.max_power_kw,
                    (n.status = 'active' AND st.status = 'active' AND e.status = 'active' AND c.status = 'active') AS in_service,
                    l.connection_state, l.last_seen_at, cl.status AS live,
                    h.percent_off AS held_percent, h.held_until, ho.name AS held_name
             FROM evses e
             JOIN connectors c ON c.evse_id = e.id
             JOIN stations st ON st.id = e.station_id
             JOIN networks n ON n.id = st.network_id
             LEFT JOIN evse_live_states l ON l.evse_id = e.id
             LEFT JOIN connector_live_states cl ON cl.evse_id = e.id AND cl.connector_number = c.connector_number
             LEFT JOIN offer_holds h ON h.evse_id = e.id AND h.connector_number = c.connector_number AND now() < h.held_until
             LEFT JOIN offers ho ON ho.id = h.offer_id
             WHERE e.public_code = $1 AND c.connector_number = $2 AND n.status <> 'archived'`,
            [match[1], Number(match[2])],
        ) as {
            evse_id: string; station_id: string; station: string; address: string | null; charger: string | null; connector_number: number;
            connector_type: string; current_type: string; max_power_kw: string; in_service: boolean; connection_state: string | null;
            last_seen_at: Date | null; live: string | null;
            held_percent: number | null; held_until: Date; held_name: string;
        }[];
        if (!c) throw Errors.notFound('Connector');

        const online = c.connection_state === 'online' && !!c.last_seen_at
            && c.last_seen_at.getTime() >= Date.now() - this.config.chargerOfflineAfterSec * 1000;
        const price = await priceAt(this.db, c.station_id, null, 'all');
        // without a price there is nothing to take a discount off
        const offers = price ? await this.db.query(
            `SELECT ${OFFER_COLUMNS}
             FROM stations st JOIN networks n ON n.id = st.network_id
             JOIN offers o ON o.network_id = st.network_id AND (o.station_id = st.id OR o.station_id IS NULL)
             WHERE st.id = $1 AND o.ended_at IS NULL AND (o.ends_on IS NULL OR o.ends_on >= ${LOCAL_NOW}::date OR ${RUNNING})
             ORDER BY o.starts_on, o.percent_off DESC, o.id`,
            [c.station_id],
        ) as OfferRow[] : [];
        const now = price?.offer ? offers.find(o => o.id === price.offer!.id) : undefined;
        const reduced = (p: Price, percent: number) => ({
            percentOff: percent, pricePerKwh: money(p.pricePerKwh * (1 - percent / 100)), startFee: money(p.startFee * (1 - percent / 100)),
        });
        // an offer for everyone that is at least as good makes the hold pointless
        const heldCounts = c.held_percent !== null && !(now && !now.requires_scan && now.percent_off >= c.held_percent);

        const view: PublicConnectorView = {
            code: code.toUpperCase(), station: c.station, address: c.address, charger: c.charger, connectorNumber: c.connector_number,
            connectorType: c.connector_type, currentType: c.current_type, maxPowerKw: Number(c.max_power_kw),
            state: !c.in_service || !online || !c.live || c.live === 'Faulted' || c.live === 'Unavailable' ? 'unavailable'
                : c.live === 'Available' || c.live === 'Preparing' ? 'available' : 'in_use',
            price: price && { currency: price.currency, pricePerKwh: price.pricePerKwh, startFee: price.startFee },
            offer: price && now ? {
                ...schedule(now), name: now.name, requiresScan: now.requires_scan, ...reduced(price, now.percent_off),
            } : null,
            held: price && heldCounts ? { name: c.held_name, ...reduced(price, c.held_percent!), until: c.held_until } : null,
            otherOffers: offers.filter(o => o !== now).slice(0, 5).map(o => ({ ...schedule(o), name: o.name, percentOff: o.percent_off })),
        };
        return { view, evseId: c.evse_id, offerId: now?.id ?? null };
    }

    private async network(ctx: AccessContext, id: string, forChange = false): Promise<{ status: string; default_currency: string }> {
        const [n] = await this.db.query('SELECT status, default_currency FROM networks WHERE id = $1', [id]) as { status: string; default_currency: string }[];
        // out-of-scope networks look like they do not exist (spec 11.4)
        if (!n || !ctx.canOnNetwork(P.TARIFF_MANAGE, id)) throw Errors.notFound('Network');
        if (forChange && n.status === 'archived') throw Errors.conflict('This network is archived', 'NETWORK_ARCHIVED');
        return n;
    }

    private async station(id: string, networkId: string): Promise<void> {
        const [s] = await this.db.query('SELECT 1 FROM stations WHERE id = $1 AND network_id = $2', [id, networkId]);
        if (!s) throw Errors.badRequest('INVALID_STATION', 'The station is not in this network');
    }

    /** Closes the current price, locking the network so two changes at once cannot both open one. */
    private async closePrice(m: EntityManager, networkId: string, stationId: string | null): Promise<{ pricePerKwh: number; startFee: number } | null> {
        await m.query('SELECT 1 FROM networks WHERE id = $1 FOR UPDATE', [networkId]);
        const [old] = await m.query(
            `SELECT id, price_per_kwh, start_fee FROM tariffs WHERE network_id = $1 AND station_id IS NOT DISTINCT FROM $2::uuid AND valid_to IS NULL`,
            [networkId, stationId],
        ) as { id: string; price_per_kwh: string; start_fee: string }[];
        if (!old) return null;
        await m.query('UPDATE tariffs SET valid_to = GREATEST(now(), valid_from) WHERE id = $1', [old.id]);
        return { pricePerKwh: Number(old.price_per_kwh), startFee: Number(old.start_fee) };
    }

    private async auditPrice(
        m: EntityManager, ctx: AccessContext, action: string, networkId: string, stationId: string | null, details: Record<string, unknown>,
    ): Promise<void> {
        await this.audit.record({
            actor: ctx, action, resourceType: stationId ? 'station' : 'network', resourceId: stationId ?? networkId, networkId, stationId, details,
        }, m);
    }

    private async auditOffer(m: EntityManager, ctx: AccessContext, action: string, id: string, d: OfferDto): Promise<void> {
        await this.audit.record({
            actor: ctx, action, resourceType: 'offer', resourceId: id, networkId: d.networkId, stationId: d.stationId ?? null,
            details: {
                percentOff: d.percentOff, requiresScan: d.requiresScan ?? true, startsOn: d.startsOn, endsOn: d.endsOn ?? null, days: d.days, fromTime: d.fromTime ?? null, toTime: d.toTime ?? null,
            },
        }, m);
    }

    /** station_id, name, percent_off, starts_on, ends_on, days, from_time, to_time, requires_scan */
    private offerParams(d: OfferDto): unknown[] {
        return [d.stationId ?? null, d.name, d.percentOff, d.startsOn, d.endsOn ?? null, [...d.days].sort(), d.fromTime ?? null, d.toTime ?? null, d.requiresScan ?? true];
    }

    private async checkOffer(d: OfferDto): Promise<void> {
        for (const day of [d.startsOn, d.endsOn]) {
            if (!day) continue;
            const t = new Date(`${day}T00:00:00Z`);
            // e.g. 2026-02-30
            if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== day) throw Errors.badRequest('INVALID_PERIOD', `${day} is not a date`);
        }
        if (d.endsOn && d.endsOn < d.startsOn) throw Errors.badRequest('INVALID_PERIOD', 'The last day is before the first day');
        if (!d.fromTime !== !d.toTime) throw Errors.badRequest('INVALID_TIMES', 'Give both times, or neither for all day');
        if (d.fromTime && d.fromTime === d.toTime) throw Errors.badRequest('INVALID_TIMES', 'The times are the same; leave both out for all day');
        if (d.stationId) await this.station(d.stationId, d.networkId);
    }

    private async offer(ctx: AccessContext, id: string): Promise<OfferView> {
        const [o] = await this.offerViews('o.id = $1', id);
        if (!o || !ctx.canOnNetwork(P.TARIFF_MANAGE, o.networkId)) throw Errors.notFound('Offer');
        return o;
    }

    private async offerViews(where: string, param: string): Promise<OfferView[]> {
        const rows = await this.db.query(
            `SELECT ${OFFER_COLUMNS}, o.network_id, o.station_id, st.name AS station_name,
                    CASE WHEN o.ended_at IS NOT NULL THEN 'ended' WHEN ${RUNNING} THEN 'running'
                         WHEN o.ends_on < ${LOCAL_NOW}::date THEN 'ended' ELSE 'waiting' END AS state,
                    (SELECT count(*)::int FROM session_prices p WHERE p.offer_id = o.id) AS sessions,
                    (SELECT json_agg(x) FROM (SELECT p.currency, sum(p.discount)::float AS amount FROM session_prices p
                                              WHERE p.offer_id = o.id AND p.discount IS NOT NULL GROUP BY p.currency ORDER BY p.currency) x) AS discounts
             FROM offers o JOIN networks n ON n.id = o.network_id LEFT JOIN stations st ON st.id = o.station_id
             WHERE ${where} ORDER BY o.created_at DESC, o.id`,
            [param],
        ) as OfferRow[];
        return rows.map(r => ({
            ...schedule(r), id: r.id, networkId: r.network_id, stationId: r.station_id, stationName: r.station_name, name: r.name,
            percentOff: r.percent_off, requiresScan: r.requires_scan, state: r.state, sessions: r.sessions, discounts: r.discounts ?? [],
        }));
    }
}
