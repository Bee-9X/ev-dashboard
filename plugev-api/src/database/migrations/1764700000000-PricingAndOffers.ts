import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Prices and QR offers (FR TAR 001–004; backlog E5.1 in part, E5.6).
 *
 * tariffs: a price per kWh plus an optional start fee, for a whole network or for one station (which then replaces the
 * network's). Rows are versions: a new price closes the previous one, so a session can always be traced to the price
 * it started with.
 *
 * offers: a percentage off at a network's stations, or at one station, between two dates, on chosen weekdays and
 * optionally between two times (local to the station; 22:00–06:00 runs past midnight).
 *
 * session_prices: the price and offer a session got when it started, and its final cost once it ended. Nobody is
 * charged: payments come later (E5.3).
 *
 * Both are managed with the existing tariff.manage permission.
 */
export class PricingAndOffers1764700000000 implements MigrationInterface {
    name = 'PricingAndOffers1764700000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(`
CREATE TABLE tariffs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    network_id    uuid NOT NULL REFERENCES networks (id) ON DELETE RESTRICT,
    -- null: the whole network
    station_id    uuid REFERENCES stations (id) ON DELETE RESTRICT,
    currency      char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    price_per_kwh numeric(12, 2) NOT NULL CHECK (price_per_kwh >= 0),
    start_fee     numeric(12, 2) NOT NULL DEFAULT 0 CHECK (start_fee >= 0),
    valid_from    timestamptz NOT NULL DEFAULT now(),
    -- null: the current price
    valid_to      timestamptz,
    created_by    uuid REFERENCES users (id) ON DELETE RESTRICT,
    CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX tariffs_current_uq ON tariffs (network_id, COALESCE(station_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE valid_to IS NULL;
CREATE INDEX tariffs_network_idx ON tariffs (network_id, valid_from DESC);

CREATE TABLE offers (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    network_id  uuid NOT NULL REFERENCES networks (id) ON DELETE RESTRICT,
    -- null: every station of the network
    station_id  uuid REFERENCES stations (id) ON DELETE RESTRICT,
    name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    percent_off int NOT NULL CHECK (percent_off BETWEEN 1 AND 100),
    starts_on   date NOT NULL,
    ends_on     date,
    -- ISO weekdays, 1 = Monday
    days        int[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}' CHECK (cardinality(days) > 0 AND days <@ '{1,2,3,4,5,6,7}'::int[]),
    -- both null: all day; from later than to: past midnight, counted as the day it began
    from_time   time,
    to_time     time,
    -- stopped by an admin
    ended_at    timestamptz,
    created_by  uuid REFERENCES users (id) ON DELETE RESTRICT,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_on IS NULL OR ends_on >= starts_on),
    CHECK ((from_time IS NULL) = (to_time IS NULL)),
    CHECK (from_time IS NULL OR from_time <> to_time)
);
CREATE INDEX offers_network_idx ON offers (network_id, created_at DESC);

CREATE TABLE session_prices (
    session_id       uuid PRIMARY KEY REFERENCES charging_sessions (id) ON DELETE CASCADE,
    tariff_id        uuid NOT NULL REFERENCES tariffs (id) ON DELETE RESTRICT,
    currency         char(3) NOT NULL,
    price_per_kwh    numeric(12, 2) NOT NULL,
    start_fee        numeric(12, 2) NOT NULL,
    offer_id         uuid REFERENCES offers (id) ON DELETE RESTRICT,
    offer_name       text,
    discount_percent int NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
    -- null until the session has ended with a known energy
    gross            numeric,
    discount         numeric,
    total            numeric
);
CREATE INDEX session_prices_offer_idx ON session_prices (offer_id) WHERE offer_id IS NOT NULL;
`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`
DROP TABLE session_prices;
DROP TABLE offers;
DROP TABLE tariffs;
`);
    }
}
