import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Live updates (FR MON 005, backlog E3.7). The database announces every change to a charger, a charging session or a
 * remote command on the channel `plugev_live` (LISTEN/NOTIFY), so it does not matter which part of the API, or which
 * API instance, made the change. Each notice only says what changed and where (kind, charger, station, network, id):
 * the portal re-reads it through the normal, permission-checked endpoints. NOTIFY is sent when the transaction commits,
 * so a re-read always sees the change.
 *
 * Notice: {"k": "charger" | "session" | "command", "e": evse id, "s": station id, "n": network id, "id": session or command id}
 */
export class LiveNotifications1764400000000 implements MigrationInterface {
    name = 'LiveNotifications1764400000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(`
CREATE FUNCTION plugev_live_notify() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    kind    text := TG_ARGV[0];
    r       jsonb;
    evse    uuid;
    station uuid;
    network uuid;
    item    uuid;
    old_r   jsonb;
BEGIN
    IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;
    evse := COALESCE(r->>'evse_id', CASE WHEN TG_TABLE_NAME = 'evses' THEN r->>'id' END)::uuid;
    IF kind IN ('session', 'command') THEN item := (r->>'id')::uuid; END IF;
    station := (r->>'station_id')::uuid;
    network := (r->>'network_id')::uuid;
    IF station IS NULL AND evse IS NOT NULL THEN
        SELECT e.station_id, e.network_id INTO station, network FROM evses e WHERE e.id = evse;
    END IF;
    IF station IS NULL THEN RETURN NULL; END IF; -- the charger itself is being deleted
    PERFORM pg_notify('plugev_live', json_build_object('k', kind, 'e', evse, 's', station, 'n', network, 'id', item)::text);

    -- a charger moved to another station: tell the old station's viewers too
    IF TG_TABLE_NAME = 'evses' AND TG_OP = 'UPDATE' THEN
        old_r := to_jsonb(OLD);
        IF old_r->>'station_id' IS DISTINCT FROM r->>'station_id' THEN
            PERFORM pg_notify('plugev_live', json_build_object(
                'k', kind, 'e', evse, 's', (old_r->>'station_id')::uuid, 'n', (old_r->>'network_id')::uuid, 'id', NULL)::text);
        END IF;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER evses_live AFTER INSERT OR UPDATE ON evses FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');
CREATE TRIGGER connectors_live AFTER INSERT OR UPDATE OR DELETE ON connectors FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');
CREATE TRIGGER connector_live_states_live AFTER INSERT OR UPDATE ON connector_live_states FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');
CREATE TRIGGER charger_security_live AFTER INSERT OR UPDATE ON charger_security FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');
CREATE TRIGGER charging_sessions_live AFTER INSERT OR UPDATE ON charging_sessions FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('session');
CREATE TRIGGER charger_commands_live AFTER INSERT OR UPDATE ON charger_commands FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('command');

-- A charger is "seen" every few seconds; that alone (last_seen_at) is not news.
CREATE TRIGGER evse_live_states_insert_live AFTER INSERT ON evse_live_states FOR EACH ROW EXECUTE FUNCTION plugev_live_notify('charger');
CREATE TRIGGER evse_live_states_update_live AFTER UPDATE ON evse_live_states FOR EACH ROW
    WHEN ((to_jsonb(OLD) - 'last_seen_at' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'last_seen_at' - 'updated_at'))
    EXECUTE FUNCTION plugev_live_notify('charger');

-- New meter readings change a session's energy and power: one notice per session per statement
CREATE FUNCTION plugev_live_notify_readings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('plugev_live', json_build_object('k', 'session', 'e', s.evse_id, 's', s.station_id, 'n', s.network_id, 'id', s.id)::text)
    FROM charging_sessions s
    WHERE s.id IN (SELECT DISTINCT session_id FROM new_readings WHERE session_id IS NOT NULL);
    RETURN NULL;
END $$;
CREATE TRIGGER meter_values_live AFTER INSERT ON meter_values REFERENCING NEW TABLE AS new_readings
    FOR EACH STATEMENT EXECUTE FUNCTION plugev_live_notify_readings();
`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`
DROP TRIGGER meter_values_live ON meter_values;
DROP FUNCTION plugev_live_notify_readings();
DROP TRIGGER evse_live_states_update_live ON evse_live_states;
DROP TRIGGER evse_live_states_insert_live ON evse_live_states;
DROP TRIGGER charger_commands_live ON charger_commands;
DROP TRIGGER charging_sessions_live ON charging_sessions;
DROP TRIGGER charger_security_live ON charger_security;
DROP TRIGGER connector_live_states_live ON connector_live_states;
DROP TRIGGER connectors_live ON connectors;
DROP TRIGGER evses_live ON evses;
DROP FUNCTION plugev_live_notify();
`);
    }
}
