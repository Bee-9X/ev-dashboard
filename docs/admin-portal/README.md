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
| 2 | **Operations dashboard** (FR MON 001, §13.1): connectors by status, active sessions, energy today and this month, open outages, chargers needing attention, and the **map of Sri Lanka** with the stations, as in the old portal; live, within each role's scope | ✅ (branch `admin-2-dashboard-map`) |
| 3 | **Audit log page** (§3.2, §11.3): who did what, when, with what outcome; filters by person, action and date | |
| 4 | **Reports with CSV export** (FR REP 001–004, AC 10): sessions, energy per station or charger, uptime and outages (fault frequency, time to repair); each export audited | |
| 5 | **Maintenance tickets** (FR SUP 002), optional: raise, assign and close fault and repair records per charger | |

Going live on a server (hosting, HTTPS and `wss://`, a real mail provider, backups with a restore test, AC 12) is a
separate decision.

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
- **Map data:** the district outlines come from the old portal's map (`sriLankaHigh`, amCharts geodata), simplified to
  about 300 m and stored in `plugev-admin/src/pages/dashboard/sriLankaDistricts.json`. Check its licence before go-live;
  Natural Earth (public domain) is the fallback.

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
