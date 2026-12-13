# Finishing the admin portal

Reference: spec §4 (FR NET, FR MON, FR REP, FR SUP), §11.3, §13 and §15.2, and the backlog in
[../phase-0/backlog.md](../phase-0/backlog.md).

On 2026-11-29 the product owner parked the customer app (Phase 4) and the QR discounts (backlog E5.6) for later, to
finish the admin portal first. This plan closes the admin side gaps left after Phases 1–3. Tariffs and revenue reports
stay in Phase 5: they only matter once drivers pay.

## Plan

| Step | What | Status |
|---|---|---|
| 1 | **Suspension stops charging** (FR NET 005): a suspended or archived network, or an inactive station, takes no new charging sessions; running ones finish | ✅ (branch `admin-1-suspension-blocks-charging`) |
| 2 | **Operations dashboard** (FR MON 001, §13.1): connectors by status, active sessions, energy today and this month, open outages, chargers needing attention; live, within each role's scope | |
| 3 | **Audit log page** (§3.2, §11.3): who did what, when, with what outcome; filters by person, action and date | |
| 4 | **Reports with CSV export** (FR REP 001–004, AC 10): sessions, energy per station or charger, uptime and outages (fault frequency, time to repair); each export audited | |
| 5 | **Maintenance tickets** (FR SUP 002), optional: raise, assign and close fault and repair records per charger | |

Going live on a server (hosting, HTTPS and `wss://`, a real mail provider, backups with a restore test, AC 12) is a
separate decision.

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
