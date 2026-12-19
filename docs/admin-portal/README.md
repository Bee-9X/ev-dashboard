# Finishing the admin portal

Reference: spec §4 (FR NET, FR MON, FR REP, FR SUP), §11.3, §13 and §15.2, and the backlog in
[../phase-0/backlog.md](../phase-0/backlog.md).

On 2026-11-29 the product owner parked the customer app (Phase 4) and the QR discounts (backlog E5.6) for later, to
finish the admin portal first. This plan closes the admin side gaps left after Phases 1–3. Tariffs and revenue reports
stay in Phase 5: they only matter once drivers pay.

## Plan

| Step | What | Status |
|---|---|---|
| 1 | **Suspension stops charging** (FR NET 005): a suspended or archived network, or an inactive station, takes no new charging sessions; running ones finish | ✅ (PR #14) |
| 2 | **Operations dashboard** (FR MON 001, §13.1): connectors by status, active sessions, energy today and this month, open outages, chargers needing attention, and the **map of Sri Lanka** with the stations, as in the old portal; live, within each role's scope | ✅ (PR #15) |
| 3 | **Audit log page** (§3.2, §11.3): who did what, when, with what outcome; filters by person, action and date | ✅ (PR #16) |
| 4 | **Reports with CSV export** (FR REP 001–004, AC 10): sessions, energy per station or charger, uptime and outages (fault frequency, time to repair); each export audited | ✅ (PR #17) |
| 5 | **Maintenance tickets** (FR SUP 002), optional: raise, assign and close fault and repair records per charger | ✅ (PR #18) |

Going live on a server (hosting, HTTPS and `wss://`, a real mail provider, backups with a restore test, AC 12) is a
separate decision.

## Step 5 in detail: maintenance tickets

*Maintenance* in the menu (`/tickets`): fault and repair records for the stations each admin looks after (FR SUP 002).
Super Admins, Network Admins and Station Admins all have it, each within their scope; the spec lets Station Admins
"raise maintenance/fault records". Two new permissions: `ticket.read` and `ticket.manage` (raise, assign, update,
comment, close).

| Part | What it does |
|---|---|
| **A ticket** | Numbered T-1, T-2, ...; for a station, a charger or one connector; a kind (fault, repair, inspection, other), a priority (urgent, high, normal, low), a title and a description |
| **Raising one** | *Raise ticket* on the Maintenance page or on a charger's page. On the charger's **Outages** list, *Raise ticket* on an outage fills in the charger, connector and what happened, and links the two: the outage then shows its ticket |
| **Assigning** | To anyone who may manage tickets at that station (its Station Admins, the network's admins, Super Admins). The person assigned gets an email, unless they assigned it to themselves |
| **Working it** | Open → *Start work* (in progress) → *Close ticket*, which asks what was done. A closed ticket can be reopened |
| **Timeline** | Comments and every change (status, assignee, priority, details), with who and when |
| **List** | Tabs *Open*, *Assigned to me*, *Closed*, *All* with counts; most urgent first; search by title or number (T-12); filter by priority and station. A charger's page lists its tickets |

- **Audit log:** raising, editing, assigning and closing are recorded (*What → Maintenance tickets*); comments stay
  in the ticket's timeline.
- **Live:** the list, the ticket and the charger page update when a ticket changes elsewhere.
- **Kept:** a ticket stays when its charger is removed (it then shows *Removed*).
- **Not included:** tickets from EV users (FR SUP 001, with the mobile app); opening a ticket automatically for every
  outage; due dates and SLA timers; photos and attachments.

## Step 4 in detail: reports with CSV export

*Reports* in the menu (`/reports`), for everyone who may see charging sessions. Each report covers a period: *Today*,
*Last 7 days*, *This month*, *Last month*, or any days (up to 400), and can be narrowed to a network or a station.

| Report | One row per | Columns |
|---|---|---|
| **Energy** | station, charger or day (the station's local date) | sessions, energy (kWh), charging time, average energy and duration per session; stations and chargers without sessions are listed with 0 |
| **Sessions** | charging session (filter by status) | start and stop in the station's time zone, network, station, charger, connector, card / ID tag, status, stop reason, duration, energy |
| **Uptime & outages** | charger | online (%), times offline and offline time, faults and fault time, mean time to repair, longest outage, outages open now |

- **Totals:** every report ends with a *Total* row; uptime's total online share is weighted by each charger's period.
- **Scope (AC 10):** a Super Admin sees the platform, a Network Admin their networks, a Station Admin their stations
  (FR REP 001–003). Sessions and energy need `session.read`; uptime needs `evse.read`.
- **CSV export:** *Export CSV* downloads the report as it is filtered, with all rows (up to 100,000; the screen shows
  500). Only roles with `report.export` have it: Super and Network Admins, not Station Admins. The file is UTF-8 with
  a byte-order mark so Excel reads it, and text cells starting with `=`, `+`, `-` or `@` get a leading `'` so a
  spreadsheet does not run them as formulas. Each export is recorded in the audit log (*Exported a report*, with the
  period and the number of rows), against the network exported.
- **How the figures are counted:**
  - A session belongs to the period it started in. Energy counts finished sessions; one still charging is counted
    without its energy.
  - Online (%) is the share of the period the charger was not in an offline outage, counted from when the charger was
    registered and up to now. A charger that never connected has no figure.
  - Mean time to repair is the average length of the outages (offline or fault) that ended; outages are recorded from
    Phase 3 on, so earlier periods show none.
- **Not included:** XLSX and PDF files (FR REP 004 lists them; CSV opens in Excel), scheduled or emailed reports, and
  revenue, which comes with tariffs and payments in Phase 5 (FR REP 005).

## Step 3 in detail: the audit log

*Audit Log* in the menu (`/audit`), for Super Admins (the whole platform) and Network Admins (their own networks).
Station Admins do not have it.

| Column | What it shows |
|---|---|
| When | The time of the change |
| Who | Name, email and role at the time; *System* for automatic actions, such as a lockout after failed sign-ins |
| What | The action in plain words (*Enabled or disabled a charger*), the thing changed with a link to it, and what changed (*status: active → disabled*). *More* shows the action code, correlation ID, IP address and the full record |
| Where | Station and network, or *Platform* |
| Outcome | Done, Denied or Failed |

- **Filters:** who (part of a name or email), what (accounts, roles, sign-in security, networks, stations, chargers and
  commands, connectors), outcome, and a range of days. They are kept in the page address, so a filtered view can be
  bookmarked or shared.
- **API:** `GET /api/v1/audit-logs` now also returns `actor`, `resourceName`, `networkName` and `stationName`, and takes
  `area`, `actor`, `stationId`, `from` and `to`. The earlier fields and filters are unchanged.
- **Records cannot be changed or deleted** from the portal or the API (spec 3.2).
- **Not covered:** sign-in events (each sign-in, failure and sign-out, FR AUTH 005) are recorded separately and not
  shown yet, and the log itself has no CSV export (step 4 exports reports, not the audit log).

## Step 2 in detail: the dashboard and the map

The home page keeps the old portal's layout: the map on the left, live status on the right, the figures below.

| Part | What it shows |
|---|---|
| **Charging stations in Sri Lanka** | The 25 districts, with a dot per station at its coordinates: green available, blue all in use, red a fault, grey offline. Districts with stations are brighter. Clicking a district (or choosing it in the list) filters the stations; the search finds a station, district or network. Stations without coordinates are listed and counted, not drawn |
| **Live status** | Every connector by what it does now (available, in use, fault, unavailable, offline, no status, disabled), and **Needs attention**: faults first, then offline chargers, then chargers that never connected, with since when |
| **Charging** | Sessions active now, their power, sessions started today |
| **Energy delivered** | Today and this month: finished sessions plus what running ones delivered so far |
| **Equipment** | Stations (and networks, for a Super Admin), chargers online, open outages |

- **Scope:** each admin sees only their networks or stations (`GET /api/v1/dashboard`); archived networks are left out.
- **Today and this month** follow each station's time zone (or its network's), and count sessions by when they started.
- **Live:** the page updates when a charger or session changes; meanwhile every minute (every 30 s without live updates).
- **A station's dot:** a fault on any connector shows red even if others are free, so problems stand out.
- **Map data:** the district outlines are Natural Earth's 1:10m states and provinces, rounded to about 100 m, in
  `plugev-admin/src/pages/dashboard/sriLankaDistricts.json`. They are in the
  [public domain](https://www.naturalearthdata.com/about/terms-of-use/): commercial use is allowed, and no permission or
  credit is needed. They replaced the old portal's amCharts outlines on 2026-12-19, whose free licence requires the
  amCharts logo on the map and their licence file with the data. Do not copy map data from the old portal again.

## Step 1 in detail: suspension stops charging

| Network or station | New charging | Sessions already running | Charger connection |
|---|---|---|---|
| Network **suspended** or **archived** | refused | finish and are recorded normally | stays up; status and outages keep coming in |
| Station **inactive** | refused | the same | the same |

- **At the charger:** an RFID card or a start at the charger gets `Blocked` (Authorize and StartTransaction), as
  for a disabled charger or connector (FR EVSE 006). The check is made on every message, so it applies at once.
- **From the portal:** *Remote Start* is refused with `NETWORK_NOT_ACTIVE` or `STATION_NOT_ACTIVE`. Remote Stop
  and the other commands still work, so an admin can end a session on a suspended network.
- **In the portal:** the network and station pages say so, in the confirm dialog and in a banner while it lasts.
