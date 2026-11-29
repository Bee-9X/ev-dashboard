import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Outages and alerts (spec 5.4 steps 23–28, FR NOT 001, backlog E3.4).
 *
 * charger_outages: each time a charger was offline, or one of its connectors reported a fault, with when it started and
 * ended, so outage durations can be reported. At most one open outage per charger and kind (and connector, for faults).
 *
 * notifications: in-portal messages for one user (spec 8.1 notifications, 9.2 GET /notifications). Alerts about
 * chargers are written here for every Network Admin and Station Admin of the charger, and also emailed unless the user
 * turned that off (users.alert_emails).
 *
 * Both tables announce their changes as live updates (see LiveNotifications): an outage as a change to its charger,
 * a notification only to its own user.
 */
export class OutagesAndAlerts1764500000000 implements MigrationInterface {
    name = 'OutagesAndAlerts1764500000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(`
CREATE TABLE charger_outages (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    evse_id             uuid NOT NULL REFERENCES evses (id) ON DELETE CASCADE,
    kind                text NOT NULL CHECK (kind IN ('offline', 'fault')),
    -- the connector that reported the fault (0 = the charger as a whole); none for offline
    connector_number    int CHECK (connector_number BETWEEN 0 AND 99),
    started_at          timestamptz NOT NULL,
    ended_at            timestamptz,
    -- recovered: back online, or the fault cleared; stopped: no longer watched (the charger or connector was disabled)
    resolution          text CHECK (resolution IN ('recovered', 'stopped')),
    -- offline: why it went offline; fault: the error code and text the charger reported
    reason              text CHECK (length(reason) <= 300),
    -- when the admins were told; an outage that ends before the alert is due is never announced
    alerted_at          timestamptz,
    recovery_alerted_at timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind = 'offline') = (connector_number IS NULL)),
    CHECK ((ended_at IS NULL) = (resolution IS NULL)),
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX charger_outages_open_uq ON charger_outages (evse_id, kind, COALESCE(connector_number, -1)) WHERE ended_at IS NULL;
CREATE INDEX charger_outages_evse_idx ON charger_outages (evse_id, started_at DESC);
CREATE INDEX charger_outages_open_idx ON charger_outages (kind) WHERE ended_at IS NULL;

CREATE TABLE notifications (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind IN ('charger_offline', 'charger_online', 'charger_fault', 'fault_cleared')),
    evse_id    uuid NOT NULL REFERENCES evses (id) ON DELETE CASCADE,
    outage_id  uuid REFERENCES charger_outages (id) ON DELETE CASCADE,
    title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at    timestamptz
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

ALTER TABLE users ADD COLUMN alert_emails boolean NOT NULL DEFAULT true;

CREATE TRIGGER charger_outages_live AFTER INSERT OR UPDATE ON charger_outages FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');

-- a notification is news only for its own user: "u" says whose it is, and the API passes it to nobody else
CREATE FUNCTION plugev_live_notify_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('plugev_live', json_build_object('k', 'notification', 'e', e.id, 's', e.station_id, 'n', e.network_id, 'id', NEW.id, 'u', NEW.user_id)::text)
    FROM evses e WHERE e.id = NEW.evse_id;
    RETURN NULL;
END $$;
CREATE TRIGGER notifications_live AFTER INSERT OR UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION plugev_live_notify_user();
`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`
DROP TRIGGER notifications_live ON notifications;
DROP FUNCTION plugev_live_notify_user();
DROP TRIGGER charger_outages_live ON charger_outages;
ALTER TABLE users DROP COLUMN alert_emails;
DROP TABLE notifications;
DROP TABLE charger_outages;
`);
    }
}
