/** Anything that runs SQL: the DataSource, or a transaction's EntityManager. */
interface Db {
    query(sql: string, params?: unknown[]): Promise<any>;
}

/** A price per kWh and a fee per session, in the currency's main unit (e.g. rupees). */
export interface Price {
    currency: string;
    pricePerKwh: number;
    startFee: number;
}

export interface CostView {
    gross: number;
    discount: number;
    total: number;
}

export const money = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * What a session costs: energy at the price per kWh plus the start fee, less the discount on both. A session that
 * delivered no energy costs nothing, start fee included.
 */
export function costOf(price: Price, discountPercent: number, energyWh: number): CostView {
    if (!(energyWh > 0)) return { gross: 0, discount: 0, total: 0 };
    const gross = money(money((energyWh / 1000) * price.pricePerKwh) + price.startFee);
    const discount = money((gross * discountPercent) / 100);
    return { gross, discount, total: money(gross - discount) };
}

/**
 * SQL: whether offer `o` applies at the instant `at`, whose local time at the station is `loc`. A window past
 * midnight belongs to the day it began: Friday 22:00–06:00 includes Saturday 02:00.
 */
export function offerAppliesSql(at: string, loc: string): string {
    const day = (d: string) =>
        `(${d} >= o.starts_on AND (o.ends_on IS NULL OR ${d} <= o.ends_on) AND extract(isodow FROM ${d})::int = ANY(o.days))`;
    const today = `${loc}::date`;
    return `((o.ended_at IS NULL OR ${at} < o.ended_at) AND CASE
        WHEN o.from_time IS NULL THEN ${day(today)}
        WHEN o.from_time < o.to_time THEN ${loc}::time >= o.from_time AND ${loc}::time < o.to_time AND ${day(today)}
        ELSE (${loc}::time >= o.from_time AND ${day(today)}) OR (${loc}::time < o.to_time AND ${day(`(${today} - 1)`)})
    END)`;
}

export interface StationPrice extends Price {
    tariffId: string;
    /** The best offer at that moment, if any. Offers do not add up. */
    offer: { id: string; name: string; percentOff: number; requiresScan: boolean } | null;
}

/**
 * The price and best offer at a station at a moment (null: now, by the database's clock); null if no price was set then.
 * 'everyone' leaves out offers that need a scan. Of two equal offers, the one without a scan counts.
 */
export async function priceAt(db: Db, stationId: string, at: Date | null, offers: 'all' | 'everyone'): Promise<StationPrice | null> {
    const [row] = await db.query(
        `WITH w AS (
             SELECT st.id AS station_id, st.network_id, COALESCE($2::timestamptz, now()) AS at,
                    COALESCE($2::timestamptz, now()) AT TIME ZONE COALESCE(st.time_zone, n.time_zone, 'UTC') AS loc
             FROM stations st JOIN networks n ON n.id = st.network_id WHERE st.id = $1
         )
         SELECT t.id, t.currency, t.price_per_kwh, t.start_fee, b.id AS offer_id, b.name AS offer_name, b.percent_off, b.requires_scan
         FROM w
         JOIN LATERAL (
             SELECT * FROM tariffs x
             WHERE x.network_id = w.network_id AND (x.station_id = w.station_id OR x.station_id IS NULL)
               AND x.valid_from <= w.at AND (x.valid_to IS NULL OR w.at < x.valid_to)
             ORDER BY (x.station_id IS NULL), x.valid_from DESC LIMIT 1
         ) t ON true
         LEFT JOIN LATERAL (
             SELECT o.id, o.name, o.percent_off, o.requires_scan FROM offers o
             WHERE o.network_id = w.network_id AND (o.station_id = w.station_id OR o.station_id IS NULL)
               AND ($3 OR NOT o.requires_scan) AND ${offerAppliesSql('w.at', 'w.loc')}
             ORDER BY o.percent_off DESC, o.requires_scan, o.created_at, o.id LIMIT 1
         ) b ON true`,
        [stationId, at, offers === 'all'],
    ) as {
        id: string; currency: string; price_per_kwh: string; start_fee: string; offer_id: string | null; offer_name: string; percent_off: number;
        requires_scan: boolean;
    }[];
    if (!row) return null;
    return {
        tariffId: row.id, currency: row.currency, pricePerKwh: Number(row.price_per_kwh), startFee: Number(row.start_fee),
        offer: row.offer_id ? { id: row.offer_id, name: row.offer_name, percentOff: row.percent_off, requiresScan: row.requires_scan } : null,
    };
}

/** A start older than this was queued while the charger was offline; a newer one is happening now. */
const DELAYED_MS = 5 * 60_000;

/**
 * Fixes the price and offer of a session that just started (FR TAR 003): later price changes do not affect it.
 * Charger clocks are often a little off, so a start happening now is priced by our clock; only a clearly delayed one
 * goes by the charger's time. An offer that needs a scan counts only if it was held for this connector at that moment;
 * the session uses the hold up.
 */
export async function priceSession(db: Db, sessionId: string, stationId: string, startedAt: Date): Promise<void> {
    const at = Date.now() - startedAt.getTime() > DELAYED_MS ? startedAt : null;
    const p = await priceAt(db, stationId, at, 'everyone');
    if (!p) return;
    const [held] = await db.query(
        `WITH h AS (
             DELETE FROM offer_holds h USING charging_sessions s
             WHERE s.id = $1 AND h.evse_id = s.evse_id AND h.connector_number = s.connector_number
               AND h.held_from <= COALESCE($2::timestamptz, now()) AND COALESCE($2::timestamptz, now()) < h.held_until
             RETURNING h.offer_id, h.percent_off
         )
         SELECT o.id, o.name, h.percent_off AS "percentOff" FROM h JOIN offers o ON o.id = h.offer_id`,
        [sessionId, at],
    ) as { id: string; name: string; percentOff: number }[];
    const offer = held && held.percentOff > (p.offer?.percentOff ?? 0) ? held : p.offer;
    await db.query(
        `INSERT INTO session_prices (session_id, tariff_id, currency, price_per_kwh, start_fee, offer_id, offer_name, discount_percent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sessionId, p.tariffId, p.currency, p.pricePerKwh, p.startFee, offer?.id ?? null, offer?.name ?? null, offer?.percentOff ?? 0],
    );
}

/** The final cost of a session that just ended, from its metered energy; unknown energy leaves the cost unknown. */
export async function settleSession(db: Db, sessionId: string): Promise<void> {
    const [row] = await db.query(
        `SELECT p.currency, p.price_per_kwh, p.start_fee, p.discount_percent, s.energy_wh
         FROM session_prices p JOIN charging_sessions s ON s.id = p.session_id WHERE p.session_id = $1`,
        [sessionId],
    ) as { currency: string; price_per_kwh: string; start_fee: string; discount_percent: number; energy_wh: string | null }[];
    if (!row || row.energy_wh === null) return;
    const price = { currency: row.currency, pricePerKwh: Number(row.price_per_kwh), startFee: Number(row.start_fee) };
    const c = costOf(price, row.discount_percent, Number(row.energy_wh));
    await db.query('UPDATE session_prices SET gross = $2, discount = $3, total = $4 WHERE session_id = $1', [sessionId, c.gross, c.discount, c.total]);
}
