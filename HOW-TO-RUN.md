# How to run PLUG EV

The one place for running the project: first-time setup, daily start, ngrok, connecting a charger, Docker, tests
and troubleshooting. All commands are for the Windows dev PC (PowerShell unless noted).

## What's in the repository

| Folder | What | Status |
|---|---|---|
| `plugev-api` | Core API (users, roles, networks, stations, chargers) **and the charging module chargers connect to** (OCPP 1.5/1.6 SOAP and 1.6J, port 3003). NestJS + PostgreSQL | current |
| `plugev-admin` | Admin portal. React + TypeScript | current |

The Phase 0 apps (`plugev-server`, the charger gateway with MongoDB, and `plugev-portal`, the old portal with its
charger console) were removed in Phase 3 step 4. They are in git history before that. No MongoDB is needed.

## What runs where

| # | What | Folder | Command | Address |
|---|---|---|---|---|
| 1 | PostgreSQL | — | Windows service | `localhost:5432` |
| 2 | API + charger port | `plugev-api` | `npm run start:dev` | http://localhost:4000/api/v1 (docs: http://localhost:4000/api/docs); chargers: port **3003** |
| 3 | ngrok (lets chargers on the internet reach port 3003) | — | `ngrok http 3003 --scheme http` | the `….ngrok-free.dev` address it prints; inspector http://127.0.0.1:4040 |
| 4 | Admin portal | `plugev-admin` | `npm run dev` | http://localhost:3000 |

```
charger / SETEC tablet ──ngrok──▶ API charger port :3003 ─┐
                                                          ├─ plugev-api ── PostgreSQL
admin portal :3000 ─────────────▶ API :4000 ──────────────┘
```

Each one runs in its own terminal and keeps running; stop it with **Ctrl+C**. Start them in this order.

---

## A. One-time setup

Once per PC, or again after a fresh clone.

### 1. Install the tools

- **Node.js 22.12 or later** (24 recommended): https://nodejs.org. Check with `node -v`.
- **PostgreSQL** (18 on the dev PC): https://www.postgresql.org/download/windows/
- **ngrok**: https://dashboard.ngrok.com/get-started/setup/windows, then register your auth token (ngrok dashboard →
  *Your Authtoken*):
  ```
  ngrok config add-authtoken <your token>
  ```

### 2. Create the database

```
psql -U postgres
CREATE DATABASE plugev;
\q
```

(Type each line separately. Or use pgAdmin. Forgot the password? See [Troubleshooting](#forgot-the-postgresql-password).)

### 3. Install the packages

```
cd "C:\Users\AYESH\Documents\Projects\PlugEV Dashboard\ev-dashboard"
cd plugev-api
npm install
cd ..\plugev-admin
npm install
```

### 4. Make the `.env` files

Each app reads its settings from `.env` in its folder. Copy `.env.example` to `.env`, then fill it in.
**Never commit `.env` files** (git ignores them). A change only takes effect after restarting that app.

Random values:

```
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

The first gives a long secret; the second a 32-byte base64 key.

**`plugev-api\.env`**

| Setting | Value |
|---|---|
| `DATABASE_URL` | `postgres://postgres:<postgres password>@localhost:5432/plugev` |
| `JWT_ACCESS_SECRET` | a long secret (first command) |
| `MFA_ENCRYPTION_KEY` | a 32-byte key (second command). **Keep it**: changing it breaks everyone's two-step verification |
| `PORTAL_URL`, `CORS_ORIGINS` | `http://localhost:3000` (default) |
| `OCPP_PORT` | `3003` (default): the port chargers and ngrok use |
| `OCPP_TRUSTED_PROXIES` | `1` when chargers come through ngrok (as in `.env.example`), so the API sees their real address |

Charger settings, all with working defaults:

| Setting | Default | Meaning |
|---|---|---|
| `OCPP_ENABLED` | `true` | Charger port on or off |
| `OCPP_PORT` | `3003` | The port chargers (and ngrok) connect to |
| `OCPP_HEARTBEAT_INTERVAL_SEC` | `30` | Heartbeat interval given to chargers at boot |
| `CHARGER_OFFLINE_AFTER_SEC` | `120` | No message for this long → shown offline |
| `OCPP_ID_TAG_ALLOWLIST` | (empty) | Comma separated idTags allowed to charge; empty = all |
| `OCPP_MESSAGE_RETENTION_DAYS` | `30` | How long the OCPP message log is kept |
| `OCPP_REMOTE_ID_TAG` | `PLUGEV-ADMIN` | The card (idTag) a remote start from the portal uses unless another is typed in; always accepted |
| `OCPP_COMMAND_TIMEOUT_MS` | `30000` | How long to wait for an OCPP 1.6 (JSON) charger to answer a command |
| `OCPP_SOAP_COMMAND_TIMEOUT_MS` | `15000` | The same for SOAP chargers |
| `OCPP_TRUSTED_PROXIES` | `0` | Proxies in front of the charger port that add `X-Forwarded-For`: **`1` with ngrok**. With `0` every charger seems to come from ngrok (`127.0.0.1`) |
| `OCPP_ALLOW_UNSECURED_CHARGERS` | yes, no in production | Accept chargers that have neither a password nor allowed addresses (section C.3) |

Email: `MAIL_TRANSPORT=log` (default) writes emails, links included, to the API terminal instead of sending them.

**`plugev-admin\.env`** (optional, the defaults work)

| Setting | Value |
|---|---|
| `VITE_API_URL` | `http://localhost:4000/api/v1` |

### 5. Create the first Super Admin

```
cd plugev-api
npm run seed:super-admin -- --email you@example.com --name "Your Name"
```

It asks for the password. The first sign-in then sets up two-step verification (Google or Microsoft Authenticator)
and shows recovery codes once: save them.

---

## B. Every day: start the project

### The quickest way: in VS Code

Open the project folder in VS Code and press **Ctrl+Shift+B** (or *Terminal → Run Task… → PLUG EV: start*).

1. **PLUG EV: checks** runs first: Node, `plugev-api\.env`, packages, PostgreSQL, free ports. If something is wrong,
   it says what and nothing else starts.
2. Then each app gets its own VS Code terminal: **PLUG EV: API**, **PLUG EV: ngrok**, **PLUG EV: admin portal**, and
   **PLUG EV: simulator** (the charger simulator `SIM-001`, see below).
3. **PLUG EV: status** waits until they're up, opens http://localhost:3000 and prints the charger address
   `http://<ngrok host>/ocpp/c1` (also copied to the clipboard).

**The charger simulator** `SIM-001` (OCPP 1.6 JSON, 2 connectors) starts with the rest. It connects once a charger
with Charger ID `SIM-001` and protocol *OCPP 1.6 (JSON)* is registered in the portal; until then it keeps retrying,
which is harmless. Without it: *Terminal → Run Task… → **PLUG EV: start without simulator***.

Stop: *Terminal → Run Task… → **PLUG EV: stop*** (the simulator too). The tasks are in `.vscode/tasks.json`.

### Or: one script, Windows Terminal tabs

Double-click **`start-dev.cmd`** in the project folder (or run `.\start-dev.cmd` in a terminal). It:

1. checks Node, `plugev-api\.env` and the packages (runs `npm install` the first time);
2. checks PostgreSQL is running (and starts it if it can);
3. checks ports 4000, 3003 and 3000 are free, and tells you what holds them if not;
4. opens one Windows Terminal window with a tab each for the **API**, **ngrok**, the **admin portal** and the charger
   **simulator** `SIM-001`;
5. waits until they're up, opens http://localhost:3000, and prints the charger address
   `http://<ngrok host>/ocpp/c1`, already copied to the clipboard for the tablet.

Stop everything with **`stop-dev.cmd`**. The tabs stay open so you can still read the logs; close the window after.
PostgreSQL keeps running.

Options: `.\start-dev.cmd -NoNgrok` (no charger from outside), `-NoBrowser`, `-ChargerId SIM-001` (the ID in the
printed address), `-NoWindowsTerminal` (separate PowerShell windows instead of tabs), `-NoSimulator` (no charger
simulator), `-SimulatorId <ID>` (the simulator's Charger ID, default `SIM-001`). The scripts are in `scripts\`.

### By hand

Open one terminal per step, each starting in the project folder:

```
cd "C:\Users\AYESH\Documents\Projects\PlugEV Dashboard\ev-dashboard"
```

### 1. PostgreSQL

Normally starts with Windows. Check:

```
Get-Service postgresql*
```

If *Stopped*: PowerShell **as Administrator** → `Start-Service postgresql-x64-18`.

### 2. API

```
cd plugev-api
npm run start:dev
```

Ready when it logs both:

```
Chargers connect on port 3003: SOAP http://<host>/ocpp/<Charger ID>, OCPP-J ws://<host>/ocpp/<Charger ID>
PLUG EV API listening on http://localhost:4000/api/v1 (docs: /api/docs)
```

Database migrations run automatically at start-up. Every charger message is printed here, e.g.
`[c1] <- CALL Heartbeat`.

### 3. ngrok

```
ngrok http 3003 --scheme http
```

It prints the public address, e.g. `http://wen-conductorial-unmellifluously.ngrok-free.dev`. Every charger request
shows in this window and at http://127.0.0.1:4040.

- `--scheme http` gives a plain `http://` address, which SOAP chargers like the SETEC tablet need (port 80).
- For OCPP-J chargers with a password, `ngrok http 3003 --scheme http,https` adds an `https://` address too, so they
  can connect with `wss://` and the password is encrypted. SOAP chargers keep using `http://`.
- **The address changes each time ngrok restarts** (unless you reserve a static domain in the ngrok dashboard).
  Then the charger needs the new address (section C).

### 4. Admin portal

```
cd plugev-admin
npm run dev
```

Open http://localhost:3000 and sign in.

---

## C. Connecting a charger

### 1. Register it in the admin portal

Only registered chargers are served: an unregistered one gets *Rejected* at boot (SOAP) or its connection refused
(OCPP-J).

**Stations → a station → Add new terminal**:

- **Charger ID**: exactly the ID at the end of the OCPP URL (`c1` for the tablet)
- **Protocol**: what the charger speaks (the tablet: *OCPP 1.5 (SOAP)*)
- its connectors (type and power)

### 2. Charger settings

Use the host ngrok printed (without `http://`):

| Charger | OCPP URL |
|---|---|
| OCPP 1.5 / 1.6 **SOAP** (e.g. SETEC tablet `c1`) | `http://<ngrok host>/ocpp/c1`, port 80 |
| OCPP 1.6 **JSON** | `ws://<ngrok host>/ocpp/<Charger ID>` (or `wss://…` on port 443 if the charger supports TLS) |

Within seconds of the charger's next message its page shows **Online**, the last message, what it reports about
itself and the connector statuses (refreshed every 15 seconds).

SOAP note: commands from the platform go **to** the address the charger reports. A charger behind a router or on
mobile data can't be reached without port forwarding or a VPN. See
[docs/phase-0/setec-site-setup.md](docs/phase-0/setec-site-setup.md).

### 3. Secure it

Otherwise anyone who knows the Charger ID and the ngrok address can connect as that charger. On the charger page,
**Connection security**:

| Charger | What to set |
|---|---|
| OCPP 1.6 **JSON** | **Set password**. The platform makes one and shows it once; enter it in the charger's OCPP settings as the Basic authentication password (user name: the Charger ID). If the charger has a fixed password, enter that one instead. Prefer `wss://` (section B.3), so the password travels encrypted |
| OCPP **SOAP** (e.g. c1) | **Edit allowed addresses**: the public address of the site's internet connection. *Add … (where it last connected from)* fills in the address the charger used last. It must not change, so the site needs a fixed public IP |

- *Last refused* on that page says when and why a connection was refused (no password, wrong password, address
  not allowed), and the API logs it too.
- Replacing a password closes the charger's open connection; it must reconnect with the new one.
- Every change is in the audit log.
- `OCPP_ALLOW_UNSECURED_CHARGERS` (yes by default, no in production) decides whether chargers with neither are
  accepted at all.
- With ngrok, `OCPP_TRUSTED_PROXIES=1` must be set, or every charger seems to come from ngrok's own address.

### No charger at hand? Use the simulator

Register `SIM-001` first (protocol *OCPP 1.6 (JSON)*, two connectors), then:

```
cd plugev-api
npm run simulate -- --url ws://localhost:3003/ocpp/SIM-001 --connectors 2
```

Options: `--power 7400` (W), `--meter-interval 10` (s). Stop it with Ctrl+C: the charger shows Offline.

If `SIM-001` has a password (section C.3), give it with `--password <password>`, or in the `SIM_CHARGER_PASSWORD`
environment variable to keep it out of the command line. Without the right one the simulator logs
*Refused: HTTP 401* and keeps retrying.

**To see a charging session**, add `--charge 1`: after start-up a "car" plugs into connector 1 and charges, sending
meter readings every 10 seconds. Ctrl+C unplugs it first, so the session ends as *Completed*.

```
npm run simulate -- --url ws://localhost:3003/ocpp/SIM-001 --connectors 2 --charge 1
```

---

## D. Testing the charging module

What to check:

| # | Do | Expect |
|---|---|---|
| 1 | Start the API | logs `Chargers connect on port 3003` |
| 2 | Start ngrok; keep c1 pointed at `http://<ngrok host>/ocpp/c1` | c1's page: **Online**, firmware and model, last message |
| 3 | Start the simulator for `SIM-001` | **Online**, both connectors *Available* |
| 4 | Stop the simulator | **Offline** shortly after |
| 5 | Point a charger at an unregistered ID, e.g. `/ocpp/nobody` | API logs *no charger with this Charger ID is registered*; SOAP boot is *Rejected* |
| 6 | Disable a charger in the portal, then let it boot or start | charging refused; it stays online and its status keeps updating |
| 7 | `SIM-001` → Connection security → *Set password*; restart the simulator without `--password`, then with it | without: *Refused: HTTP 401*, and *Last refused … sent no password* on the page; with: **Online** |
| 8 | c1 → *Edit allowed addresses* → *Add … (where it last connected from)* → Save | c1 stays online. Change the address to `192.0.2.1`: c1 is refused, *Last refused … not allowed* |
| 9 | Open `SIM-001`'s page (the header says **Live**), then stop and start the simulator, or start charging from another tab | the page changes within a second or two, without reloading |
| 10 | Stop the API while a page is open, then start it again | header: *Live updates paused*, then **Live** again by itself; the page catches up |
| 11 | Sign in as a Network or Station Admin of `SIM-001`'s station. Stop the simulator for more than 5 minutes, then start it | the charger page lists an *Offline* outage. The bell shows *Charger offline* after 5 minutes, then *Charger back online*. The API terminal shows the email (`MAIL_TRANSPORT=log`) |
| 12 | *My Profile → Charger alerts*: untick *Also email them* | alerts still appear under the bell, but no more emails |
| 13 | As Super Admin, *Mark inactive* `SIM-001`'s station (or suspend its network), then start charging in the simulator or with *Remote Start* | the simulator's card is *Blocked*; *Remote Start* says the station (or network) is not active. A session already charging carries on. *Mark active* again afterwards |
| 14 | Give `SIM-001`'s station its coordinates (*Edit details*, e.g. `6.8418, 79.9654`), then open **Dashboard** | the station is a dot on the Sri Lanka map, listed under its district; *Live status* counts its connectors. Stop the simulator: after `CHARGER_OFFLINE_AFTER_SEC` the dot turns grey and the charger appears under *Needs attention* |
| 15 | As Super Admin, open **Audit Log**, then disable and enable a charger in another tab and reload | two rows: *Enabled or disabled a charger*, your name, the charger as a link, *status: active → disabled*. *What → Chargers and commands* and *Who* narrow the list; a Network Admin sees only their network's rows |
| 16 | Open **Reports**: *Energy* for *This month*, then *One row per → Charger*; *Uptime & outages*; then **Export CSV** | sessions and kWh per station, then per charger, with a *Total* row; each charger's *Online (%)*, outages and mean time to repair. The CSV opens in Excel with the same columns, and **Audit Log → What → Report exports** shows the export. A Station Admin sees only their station and no export button |
| 17 | Open a charger with an outage, click **Raise ticket** in its *Outages* list, assign it to a Station Admin, then open **Maintenance** | the ticket T-1 with the charger, connector and outage filled in; the outage now links to *T-1*; the API log shows the assignment email (`MAIL_TRANSPORT=log`). On the ticket: *Start work*, a comment, then *Close ticket* (asks what was done); each step appears in the timeline and *Audit Log → Maintenance tickets* |
| 18 | Open **Prices & Offers**, set the network price (e.g. 85 per kWh, start fee 50) and create an offer (20%, every day, no times). On the page of an online charger with a free connector, click **What drivers see** under its QR code, tap **Get 20% off**, then start and stop a charging session there within 15 minutes. Then charge again without tapping | the page opens without signing in; after the tap it says the discount is ready and until when. The first session's *Cost* shows the estimate while charging, then the final cost with the offer; the second is full price; the offer's *Used* count goes up by one |

**Charging sessions** show under *Stations → Charging Sessions*, on each charger, station and network page, and on a
connector while it charges (*Charging now*). The tablet can't simulate charging, so make one with the simulator: its
`--charge 1` option (section C), or *Start charging* on its connector in the portal.

**Remote commands** are on the charger page:
- on each connector: *Start charging*, *Stop charging*, *Unlock* and *Make (un)available*;
- under **Remote Control**: *Soft reset*, *Hard reset* and *Make charger (un)available*, with the recent commands, the
  charger's answer and whether its later messages confirmed it;
- **Configuration**: read and change the charger's settings.

The simulator answers all of them. A SOAP charger like c1 takes commands at the address it reports (the tablet: its LAN
address), or at the *Command address* set under *Edit charger* (for a charger behind a router, see
[docs/phase-0/setec-site-setup.md](docs/phase-0/setec-site-setup.md)).

To look at the stored data directly:

```
psql -U postgres -d plugev
SELECT status, connector_number, started_at, stopped_at, energy_wh FROM charging_sessions ORDER BY created_at DESC LIMIT 10;
SELECT identity, direction, kind, action, created_at FROM ocpp_messages ORDER BY id DESC LIMIT 20;
\q
```

---

## E. Running with Docker instead

Needs Docker Desktop. Runs PostgreSQL, the API (with the charger port) and the admin portal.

1. In the project folder, copy `compose.env.example` to `.env` and fill in `POSTGRES_PASSWORD`,
   `JWT_ACCESS_SECRET` and `MFA_ENCRYPTION_KEY` (commands in A.4).
2. Start:
   ```
   docker compose up -d --build
   ```
3. Create the first Super Admin:
   ```
   docker compose exec -it api node dist/cli/create-super-admin.js --email you@example.com --name "Your Name"
   ```
4. ngrok, same as without Docker: `ngrok http 3003 --scheme http`

| What | Address |
|---|---|
| Admin portal | http://localhost:8080 |
| API docs | http://localhost:4000/api/docs |
| Chargers | `http://localhost:3003/ocpp/<Charger ID>` (through ngrok from outside) |

Email links: `docker compose logs api`. Stop: `docker compose down` (the data is kept in a Docker volume).

Docker and the local setup both use ports 4000 and 3003, so run one or the other, not both.

---

## F. Tests

| Folder | Command | Needs |
|---|---|---|
| `plugev-api` | `npm test` | nothing: it starts its own temporary PostgreSQL; your database isn't touched |
| `plugev-api` | `npm run build` | — |
| `plugev-admin` | `npm test`, `npm run typecheck`, `npm run build` | nothing: a fake API |

---

## G. Troubleshooting

| You see | Meaning | Fix |
|---|---|---|
| ngrok shows `502 Bad Gateway` for `POST /ocpp/c1` | Nothing is listening on 3003 | Start the API; check it logged `Chargers connect on port 3003` |
| API logs `Port 3003 is already in use` | Another program has the charger port, often a second copy of the API | Close it (`stop-dev.cmd` finds it), restart the API |
| API logs `no charger with this Charger ID is registered` | That Charger ID isn't in the portal | Register it, or fix the ID (*Edit charger*) |
| Charger *Online* but no connector status | It hasn't reported a status yet (only does when one changes) | Plug in or unplug, or wait |
| Charger page warns about the protocol | It connects with a different protocol than registered | *Edit charger*, pick the one in the warning |
| c1 stopped connecting after a restart | ngrok gave a new address | Put the new address in the tablet |
| Portal says *Cannot reach the PLUG EV server* | API not running, or `VITE_API_URL` wrong | Start the API; check `plugev-admin\.env` |
| `EADDRINUSE` / port already in use, or `start-dev` says a port is in use | That app already runs in another window (or in Docker) | `stop-dev.cmd`, or close that window |
| Header says *Live updates paused* | The portal can't keep its live stream to the API open (API restarting, network) | It reconnects by itself, and pages refresh every few seconds meanwhile. If it stays paused, check the API is running |
| No alerts under the bell | Super Admins don't get alerts; offline alerts wait `ALERT_OFFLINE_AFTER_SEC` (5 min) | Sign in as the station's Network or Station Admin. To test faster, set `ALERT_OFFLINE_AFTER_SEC=30` in `plugev-api\.env` and restart the API |
| Invitation or reset email never arrives | Emails are only logged (`MAIL_TRANSPORT=log`) | Copy the link from the API terminal |

### Forgot the PostgreSQL password

1. PowerShell **as Administrator**.
2. In `C:\Program Files\PostgreSQL\18\data\pg_hba.conf`, change `scram-sha-256` to `trust` on the `127.0.0.1` and
   `::1` lines.
3. `Restart-Service postgresql-x64-18`
4. Set a new password (one line at a time):
   ```
   psql -U postgres
   ALTER USER postgres PASSWORD 'new password';
   \q
   ```
5. Change `trust` back to `scram-sha-256`, then `Restart-Service postgresql-x64-18` again.
6. Put the new password in `DATABASE_URL` in `plugev-api\.env`.

---

---

More detail: API features and endpoints in [plugev-api/README.md](plugev-api/README.md), portal features in
[plugev-admin/README.md](plugev-admin/README.md), status and plans in `docs/phase-0` … `docs/phase-3`.
