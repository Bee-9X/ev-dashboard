import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Offers a driver gets by scanning the connector's QR sticker (backlog E5.6).
 *
 * offers.requires_scan: only a session on a connector whose sticker was just scanned gets it; false: everyone does.
 *
 * offer_holds: a scan holds the offer for that connector for a few minutes. The next session there uses the hold up
 * (the row is deleted). There are no driver accounts yet, so it belongs to the connector, not to a person.
 */
export class ScanToGetOffers1764710000000 implements MigrationInterface {
    name = 'ScanToGetOffers1764710000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(`
ALTER TABLE offers ADD COLUMN requires_scan boolean NOT NULL DEFAULT true;

CREATE TABLE offer_holds (
    evse_id          uuid NOT NULL REFERENCES evses (id) ON DELETE CASCADE,
    connector_number int NOT NULL,
    offer_id         uuid NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
    -- what the driver was promised, even if the offer changes meanwhile
    percent_off      int NOT NULL CHECK (percent_off BETWEEN 1 AND 100),
    held_from        timestamptz NOT NULL DEFAULT now(),
    held_until       timestamptz NOT NULL,
    PRIMARY KEY (evse_id, connector_number),
    CHECK (held_until > held_from)
);
`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`
DROP TABLE offer_holds;
ALTER TABLE offers DROP COLUMN requires_scan;
`);
    }
}
