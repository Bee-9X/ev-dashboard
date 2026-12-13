import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Maintenance tickets (FR SUP 002, spec 3: Station Admins "raise maintenance/fault records").
 *
 * maintenance_tickets: a fault or repair record for a station, usually one charger (and connector), optionally raised
 * from an outage. Numbered T-1, T-2, ... for people to quote. Open → in progress → closed (with what was done); a
 * closed ticket can be reopened.
 *
 * ticket_events: the ticket's timeline: comments and every change (status, assignee, priority, details), with who and
 * when.
 *
 * Permissions: ticket.read and ticket.manage (raise, update, assign, comment, close) for Super, Network and Station
 * Admins, each within their scope.
 *
 * A ticket change is announced as a live update of kind "ticket" (see LiveNotifications).
 */
export class MaintenanceTickets1764600000000 implements MigrationInterface {
    name = 'MaintenanceTickets1764600000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(`
INSERT INTO permissions (code, description) VALUES
    ('ticket.read', 'View maintenance tickets'),
    ('ticket.manage', 'Raise, assign, update and close maintenance tickets');
INSERT INTO role_permissions (role_code, permission_code) VALUES
    ('SUPER_ADMIN', 'ticket.read'), ('SUPER_ADMIN', 'ticket.manage'),
    ('NETWORK_ADMIN', 'ticket.read'), ('NETWORK_ADMIN', 'ticket.manage'),
    ('STATION_ADMIN', 'ticket.read'), ('STATION_ADMIN', 'ticket.manage');

CREATE TABLE maintenance_tickets (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    network_id       uuid NOT NULL REFERENCES networks (id) ON DELETE RESTRICT,
    station_id       uuid NOT NULL REFERENCES stations (id) ON DELETE RESTRICT,
    -- kept when the charger is removed, so the repair history stays
    evse_id          uuid REFERENCES evses (id) ON DELETE SET NULL,
    connector_number int CHECK (connector_number BETWEEN 0 AND 99),
    outage_id        uuid REFERENCES charger_outages (id) ON DELETE SET NULL,
    category         text NOT NULL CHECK (category IN ('fault', 'repair', 'inspection', 'other')),
    priority         text NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'closed')),
    title            text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    description      text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
    assignee_id      uuid REFERENCES users (id) ON DELETE RESTRICT,
    created_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    closed_at        timestamptz,
    closed_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
    -- what was done; required to close
    resolution       text CHECK (length(resolution) BETWEEN 1 AND 2000),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
    CHECK (status <> 'closed' OR resolution IS NOT NULL)
);
CREATE INDEX maintenance_tickets_station_idx ON maintenance_tickets (station_id, created_at DESC);
CREATE INDEX maintenance_tickets_network_idx ON maintenance_tickets (network_id, created_at DESC);
CREATE INDEX maintenance_tickets_evse_idx ON maintenance_tickets (evse_id) WHERE evse_id IS NOT NULL;
CREATE INDEX maintenance_tickets_outage_idx ON maintenance_tickets (outage_id) WHERE outage_id IS NOT NULL;
CREATE INDEX maintenance_tickets_assignee_idx ON maintenance_tickets (assignee_id) WHERE status <> 'closed';

CREATE TABLE ticket_events (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id  uuid NOT NULL REFERENCES maintenance_tickets (id) ON DELETE CASCADE,
    user_id    uuid REFERENCES users (id) ON DELETE RESTRICT,
    -- clock time, so events written in one transaction keep their order
    at         timestamptz NOT NULL DEFAULT clock_timestamp(),
    kind       text NOT NULL CHECK (kind IN ('created', 'comment', 'status', 'assigned', 'priority', 'edited')),
    body       text CHECK (length(body) BETWEEN 1 AND 4000),
    data       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX ticket_events_ticket_idx ON ticket_events (ticket_id, at, id);

CREATE FUNCTION plugev_live_notify_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('plugev_live', json_build_object('k', 'ticket', 'e', NEW.evse_id, 's', NEW.station_id, 'n', NEW.network_id, 'id', NEW.id)::text);
    RETURN NULL;
END $$;
CREATE TRIGGER maintenance_tickets_live AFTER INSERT OR UPDATE ON maintenance_tickets FOR EACH ROW EXECUTE FUNCTION plugev_live_notify_ticket();
`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`
DROP TRIGGER maintenance_tickets_live ON maintenance_tickets;
DROP FUNCTION plugev_live_notify_ticket();
DROP TABLE ticket_events;
DROP TABLE maintenance_tickets;
DELETE FROM role_permissions WHERE permission_code IN ('ticket.read', 'ticket.manage');
DELETE FROM permissions WHERE code IN ('ticket.read', 'ticket.manage');
`);
    }
}
