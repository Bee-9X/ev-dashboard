# Prices and QR offers

Backlog E5.1 (tariffs, in part) and E5.6 (QR discounts). Brought forward on 2026-12-19, while hosting and the customer
app are parked. The product owner chose option **B, an offer at the charger**, and a price **per kWh plus a start fee**.
Payments do not exist yet: sessions show what they cost, and nobody is charged.

## How it works

1. A Network Admin or Super Admin sets prices under **Prices & Offers** (`/pricing`, permission `tariff.manage`): one for
   the network, and optionally another for a station, which then replaces the network's.
2. They create an offer: a name, a percentage, every station or one, first and last day, weekdays, and optionally times.
   22:00–06:00 runs past midnight and belongs to the day it began. Times are the station's. By default drivers must scan
   to get it; switched off, the offer is for everyone.
3. A driver scans the connector's existing QR sticker. The link opens a public page (`/c/<code>`, no sign-in) with the
   station, whether the connector is free, the price and the offers. They tap **Get 20% off**, which holds the offer for
   that connector for 15 minutes.
4. The next session on that connector gets the held offer and uses the hold up. Without a scan it pays the normal price.
   It keeps the price and offer it started with, whatever changes later
   (FR TAR 003). While charging the cost is an estimate (FR TAR 004); the final cost comes from the meter at the stop.

## Rules

- Cost = energy × price per kWh + start fee, less the discount on both, rounded to cents. No energy, no cost.
- Offers do not add up: the biggest percentage counts.
- **The hold belongs to the connector, not to a person**, because there are no driver accounts. If a driver scans and
  leaves, the next one there within 15 minutes gets it. A driver can scan again for every session, and offers cannot be
  limited to new customers. A saved link works like a scan, but only for charging on that connector.
- The connector must be free when the driver asks; scanning after charging has started does not change that session.
- A hold keeps the percentage it promised, even if the offer is changed or ended in those 15 minutes.
- A start happening now is priced by the server's clock; one the charger queued while offline (more than 5 minutes
  old) by the charger's.
- No price set, or a stop without a meter reading: the cost is unknown, not zero.
- Prices and offers are recorded in the audit log (*What → Prices*, *Offers*).

## Not included

Per-minute and idle fees, tax and invoices (FR TAR 002, 005), prices set ahead for a later date, costs in reports,
payments (E5.3), poster codes and referrals (options A and C; they need driver accounts).

**Before printing stickers for the public:** the link uses `QR_LINK_BASE`, which must be the final public domain. On a
development machine it points to `localhost`, which a phone cannot open.
