# plugev-api – PLUG EV core API

Phase 1 foundation of the platform described in the technical specification:

- **Identity**: login, refresh-token rotation, logout, password reset, invitations, account status, lockout, login event log (FR AUTH 001, 002, 004, 005, 006).
- **MFA** (FR AUTH 003): authenticator-app codes (TOTP), recovery codes, MFA required per role.
- **Authorization**: RBAC with network and station scope, resolved on the server and deny by default (spec 2.2, 3).
- **Audit**: append-only audit log, enforced by the database (spec 3.2, 11.3).
- **API standards**: `/api/v1`, OpenAPI, one error format, correlation IDs, pagination (spec 9).
- **Ops**: health and readiness probes, structured JSON logs (spec 13.2).

Networks and stations are minimal: a network has a name, currency, time zone and status; a station has a name and status,
and the networks list includes each network's station count. Station details, EVSEs and connectors are Phase 2.

- A suspended or archived network, or an inactive station, takes away the access of the admins scoped to it. Its chargers also start no new charging sessions (FR NET 005); sessions already running finish.
- So only Network Admins and Super Admins change a station's status (`PATCH /stations/:id`); a Station Admin can rename theirs.

Stations also hold their address, GPS location, phone, local time zone, opening hours, amenities and whether the app
shows them (spec FR ST 001, 004, 005). Showing a station in the app needs its location, and is decided by Network Admins
and Super Admins.

Chargers (EVSEs) and connectors (FR EVSE 001, 002, 004, 006): `/evses`. A charger has its OCPP identity (unique across the
platform), protocol, make, model and serial number, and one or two connectors with type, AC/DC, power and cable or socket.
Nothing is deleted: chargers and connectors are disabled instead. Each connector has a QR code: `QR_LINK_BASE/<code>`
(default `PORTAL_URL/c/<code>`).

**Chargers connect to the API itself** (charging module, `src/charging`; ADR-004 revised): OCPP 1.5/1.6 SOAP and
OCPP 1.6J on their own port, `OCPP_PORT` (3003), at `/ocpp/<Charger ID>`. Only chargers registered in the portal are
served. The module records live state (online, last seen, boot information, connector statuses), charging sessions,
meter values and every OCPP message (kept `OCPP_MESSAGE_RETENTION_DAYS`) in PostgreSQL. `GET /evses` and
`GET /evses/:id` include the live state as `live` and `connectors[].live`, and the session charging on each connector as
`connectors[].activeSession`. Settings and plan: [../docs/phase-3/README.md](../docs/phase-3/README.md).

Charging sessions (FR SES 001–003, 007): `GET /sessions` (filters `networkId`, `stationId`, `evseId`, `status`, `from`,
`to`; newest first) and `GET /sessions/:id` (with its meter readings). Permission `session.read`, scoped like the rest.
While a session charges, `live` has the energy so far, the power and the battery level.

Remote commands (spec 5.3, 9.4, AC 11): `POST /evses/:id/commands/{remote-start, remote-stop, reset, unlock,
availability, get-configuration, change-configuration, trigger-message}` answer 202 with the command (`queued`). The
charger's answer, and the confirmation from its later messages, follow in `GET /evses/:id/commands/:commandId`. Each
command is checked against its permission and the charger's state, and audited. Details:
[../docs/phase-3/README.md](../docs/phase-3/README.md).

Live updates (FR MON 005): `GET /live`, a Server-Sent Events stream of what changed (`change` events with kind
`charger`, `session` or `command` and ids, only for what the user may see; `resync` when changes may have been missed;
`expired` when the access token runs out). Changes are announced by the database (`LISTEN`/`NOTIFY` on `plugev_live`,
see `src/database/migrations/1764400000000-LiveNotifications.ts`); the portal re-reads them through the normal endpoints.
A `notification` change goes only to its own user.

Outages and alerts (spec 5.4): `GET /evses/:id/outages` lists the times a charger was offline or a connector reported a
fault. `OutageMonitor` records them, and alerts the charger's Network Admins and Station Admins: when a charger has been
offline for `ALERT_OFFLINE_AFTER_SEC`, at once for a fault, and on recovery. Alerts go to the portal and by email.
Portal: `GET /notifications` (with the `unread` count), `PATCH /notifications/:id/read`, `POST /notifications/read-all`,
and `GET`/`PUT /notifications/preferences` (`{email}`).

Dashboard (FR MON 001, spec 13.1): `GET /dashboard` gives the portal's home page in one call, within the user's scope
(archived networks left out): chargers online, offline and never connected; connectors by state; sessions active, today
and this month with their energy (in each station's time zone); open outages; up to 12 problems that need attention; and
each station with its coordinates and connector counts, for the map.

Audit log (spec 3.2, 11.3): `GET /audit-logs`, newest first, with names (`actor`, `resourceName`, `networkName`,
`stationName`). Filters: `action`, `area` (e.g. `evse` for `evse.*`), `actor` (part of a name or email), `actorUserId`,
`resourceType`, `resourceId`, `networkId`, `stationId`, `outcome`, `from`, `to`. Network Admins get their own networks' records.

Reports (FR REP 001–004, AC 10): `GET /reports/:kind` with `kind` = `sessions`, `energy` or `uptime`, for a period
(`from`, `to`, at most 400 days) and optionally `networkId`, `stationId`, `evseId`, `status` (sessions) and `groupBy` =
`station`, `charger` or `day` (energy). The answer is a table (`columns`, `rows`, `totals`), up to 500 rows.
`GET /reports/:kind/export` returns the same report as CSV (up to 100,000 rows), needs `report.export`, and is recorded
in the audit log (`report.export`). Sessions and energy need `session.read`, uptime `evse.read`; each user gets only
their own networks or stations.

Maintenance tickets (FR SUP 002): `GET /tickets` (filters `status` = `open`, `in_progress`, `closed` or `active`,
`priority`, `networkId`, `stationId`, `evseId`, `assignee` = a user id, `me` or `none`, `q` = title or number; with
`counts` by status), `GET /tickets/:id` (with its timeline), `POST /tickets` (for a station, optionally a charger,
connector and outage), `PATCH /tickets/:id` (details, priority, `assigneeId`, `status`; closing needs `resolution`),
`POST /tickets/:id/comments` and `GET /tickets/assignees?stationId=`. `ticket.read` to view, `ticket.manage` to change;
the assignee is emailed. A charger's outages (`GET /evses/:id/outages`) carry the ticket raised for each.

Prices and offers (FR TAR 001, 003, 004; [details](../docs/phase-5/README.md)), all with `tariff.manage`: `GET`/`PUT /pricing`
(a network's price, or with `stationId` one station's), `DELETE /pricing/stations/:id?networkId=` (back to the network's),
`GET`/`POST /offers`, `PUT /offers/:id`, `POST /offers/:id/end`. `GET /public/connectors/:code` needs no sign-in: it is what
a connector's QR sticker opens. `POST /public/connectors/:code/hold` (also without sign-in) holds an offer that needs a scan
for the next session on that connector, for 15 minutes. Sessions carry `price` with their cost.

Charger security (spec 7.5, 11.4): `GET /evses/:id/security`, `POST`/`DELETE /evses/:id/security/password` and
`PUT /evses/:id/security/allowed-addresses`. OCPP-J chargers with a password send it with HTTP Basic authentication
(user name = Charger ID); SOAP chargers are limited to their allowed addresses. Each connection is checked before any
of its messages is handled (`src/charging/charger-gate.ts`). Details: [../docs/phase-3/README.md](../docs/phase-3/README.md).

A simulated OCPP 1.6J charger for testing: `npm run simulate -- --url ws://localhost:3003/ocpp/SIM-001 --connectors 2`
(add `--charge 1` to have it charge on connector 1: a session with meter values)
(register `SIM-001` in the portal first; `--password` if it has one).

Stack (ADR-002, ADR-003): Node 24, NestJS 11, TypeScript, PostgreSQL, TypeORM migrations, Argon2id, pino.

## Run locally

Setup, `.env` settings, starting the API, ngrok and connecting a charger: [../HOW-TO-RUN.md](../HOW-TO-RUN.md).

Migrations run automatically at startup (`DB_RUN_MIGRATIONS=true`). They can also be run by hand with `npm run migration:run` / `migration:revert`.

## Try it

```bash
# sign in
curl -s -X POST localhost:4000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"..."}'
# use the accessToken
curl -s localhost:4000/api/v1/users/me -H "authorization: Bearer <accessToken>"
```

Or use the **Authorize** button in the docs page.

Typical first steps as Super Admin (or use the admin portal: **Stations**, then **User Management**):
1. `POST /networks`
2. `POST /stations`
3. `POST /users` to invite a Network Admin.

## Email

No email provider is chosen yet, so `MAIL_TRANSPORT=log` (the default) writes each email to the API log instead of sending it: subject, recipient and the full text, **links included**. To complete an invitation or password reset during development, copy the link from the log line `Email not sent (MAIL_TRANSPORT=log)`.

When a provider is chosen, set `MAIL_TRANSPORT=smtp` and the `SMTP_*` settings (see `.env.example`); no code change is needed:

| Provider | SMTP_HOST (example) | Port |
|---|---|---|
| Amazon SES | `email-smtp.ap-south-1.amazonaws.com` | 587 |
| Azure Communication Services | `smtp.azurecomm.net` | 587 |
| SendGrid | `smtp.sendgrid.net` | 587 |
| Microsoft 365 | `smtp.office365.com` | 587 |

How sending behaves:
- **Startup check:** the API checks the SMTP login at startup and logs the result.
- **Failures:** a failed delivery is logged but does not fail the request.
- **Production warning:** the log transport prints a warning at startup in production, because reset links in logs are sensitive.

## MFA

Super Admin and Network Admin **must** use MFA. Station Admins can turn it on themselves. A Super Admin can change which roles require it (`PATCH /roles/{code}`).

Sign-in with MFA is two steps:

| Login response `status` | Next call |
|---|---|
| `authenticated` | Done: tokens are in the response |
| `mfa_required` | `POST /auth/mfa/verify` with `mfaToken` and a 6-digit `code` (or one `recoveryCode`) |
| `mfa_enrollment_required` | The role requires MFA and none is set up: `POST /auth/mfa/enroll` (returns a secret and an `otpauth://` URL to show as a QR code), then `POST /auth/mfa/enroll/confirm` with a code. The response holds the tokens and **10 recovery codes, shown once** |

The `mfaToken` is valid for 5 minutes and only at these endpoints.

Other MFA behaviour:
- **First sign-in:** the first Super Admin is asked to set up MFA. Have an authenticator app ready (Google or Microsoft Authenticator, Authy, 1Password, ...).
- **Code reuse:** each code works once.
- **Lockout:** wrong codes count towards the same 5-attempt lockout as wrong passwords.
- **Stored secrets:** encrypted with `MFA_ENCRYPTION_KEY`. Losing or changing that key means everyone must set up MFA again.
- **Self-service:** `GET/POST/DELETE /users/me/mfa…` to check status, set up, regenerate recovery codes, or turn MFA off when no role requires it.
- **Lost phone:** another administrator calls `POST /users/{id}/mfa/reset` with a reason. This ends the user's sessions, and they set MFA up again at the next sign-in.

## Docker

`plugev-api/Dockerfile` builds a small production image:
- the compiled app and production packages only;
- runs as a non-root user;
- has a health check;
- takes its configuration from environment variables only, so the same image runs on Azure or AWS.

To run the platform with Docker, see [../HOW-TO-RUN.md](../HOW-TO-RUN.md), section E.

## Tests

```bash
npm test
```

- 99 tests: unit tests, plus end-to-end tests against a real PostgreSQL.
- Locally a throwaway PostgreSQL is downloaded and started automatically (embedded-postgres). No setup is needed and your own database is not touched.
- Set `TEST_DATABASE_URL` to use an existing empty database instead; CI does this.

## Roles

| Role | Scope | Can |
|---|---|---|
| SUPER_ADMIN | Platform | Everything. Created only with the CLI command or by another Super Admin. |
| NETWORK_ADMIN | One network | Edit own network; create stations; invite and manage Station Admins in the network; read users and audit log of the network. Cannot suspend networks. |
| STATION_ADMIN | Assigned stations | Read and rename assigned stations (not change their status). See the remote commands sent to their chargers; sending them only if delegated later. |
| EV_USER | Own account | Customer app, Phase 4. |

The permission catalogue is in `src/access/permissions.ts`; the database copy is seeded by migration.

Rules enforced by the code:
- Scope always comes from the signed-in user's role assignments. Ids that the client sends are checked against it.
- A resource outside the caller's scope answers **404**, not 403, so other tenants' ids cannot be probed.
- Changes take effect on the next request:
  - suspending a user;
  - removing a role;
  - suspending a network (it cuts off that network's admins).
- The platform always keeps at least one active Super Admin, and nobody can change their own status or remove their own Super Admin role.

## Error format

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Request validation failed", "correlationId": "…", "details": [{ "field": "email", "issues": ["email must be an email"] }] } }
```

Every response carries `X-Correlation-Id`. Clients may send their own; it is used in logs, audit rows and errors.

## Layout

```
src/
  access/     permission catalogue, AccessContext (scope), global AccessGuard, decorators
  auth/       login, tokens (JWT access + rotating refresh), MFA (TOTP, recovery codes), password reset/invite, login events
  users/      invite, roles, status
  networks/   networks + minimal stations
  audit/      append-only audit service and query endpoint
  common/     error format, correlation id, validation, pagination
  database/   entities, migrations, data source
  cli/        create-super-admin
test/         end-to-end tests (auth, rbac, platform)
```
