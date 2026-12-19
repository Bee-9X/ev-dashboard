import type { AuditRecord } from '../../api/types';
import { formatDate, roleLabel } from '../format';
import { datesText, daysText, timesText } from '../pricing/pricingText';

/** What each recorded action means, in plain words. Unknown actions are shown by their code. */
export const ACTION_LABELS: Record<string, string> = {
    'auth.refresh_token_reuse': 'Stolen sign-in suspected: sessions ended',
    'user.invite': 'Invited an admin',
    'user.invite_accepted': 'Accepted the invitation',
    'user.password_reset': 'Reset the password',
    'user.status_change': 'Changed account status',
    'user.locked': 'Account locked after failed sign-ins',
    'user.mfa_enabled': 'Turned on 2-step verification',
    'user.mfa_disabled': 'Turned off 2-step verification',
    'user.mfa_reset': 'Reset 2-step verification',
    'user.mfa_recovery_code_used': 'Signed in with a recovery code',
    'user.mfa_recovery_codes_regenerated': 'Made new recovery codes',
    'role.assign': 'Gave a role',
    'role.revoke': 'Removed a role',
    'role.mfa_policy_change': 'Changed the 2-step rule of a role',
    'network.create': 'Created a network',
    'network.update': 'Edited a network',
    'network.status_change': 'Changed network status',
    'station.create': 'Created a station',
    'station.update': 'Edited a station',
    'station.status_change': 'Marked a station active or inactive',
    'station.visibility_change': 'Showed or hid a station in the app',
    'evse.create': 'Registered a charger',
    'evse.update': 'Edited a charger',
    'evse.status_change': 'Enabled or disabled a charger',
    'evse.move': 'Moved a charger to another station',
    'evse.command': 'Sent a command to a charger',
    'evse.password_set': 'Set a charger password',
    'evse.password_replace': 'Replaced a charger password',
    'evse.password_remove': 'Removed a charger password',
    'evse.allowed_addresses_change': 'Changed allowed addresses',
    'connector.create': 'Added a connector',
    'connector.update': 'Edited a connector',
    'connector.status_change': 'Enabled or disabled a connector',
    'report.export': 'Exported a report',
    'tariff.set': 'Set a price',
    'tariff.remove': 'Removed a station\'s own price',
    'offer.create': 'Created an offer',
    'offer.update': 'Edited an offer',
    'offer.end': 'Ended an offer',
    'ticket.create': 'Raised a maintenance ticket',
    'ticket.update': 'Edited a maintenance ticket',
    'ticket.assign': 'Assigned a maintenance ticket',
    'ticket.status_change': 'Changed a ticket\'s status',
};

export const AREAS: { value: string; label: string }[] = [
    { value: 'user', label: 'Accounts' },
    { value: 'role', label: 'Roles' },
    { value: 'auth', label: 'Sign-in security' },
    { value: 'network', label: 'Networks' },
    { value: 'station', label: 'Stations' },
    { value: 'evse', label: 'Chargers and commands' },
    { value: 'connector', label: 'Connectors' },
    { value: 'report', label: 'Report exports' },
    { value: 'ticket', label: 'Maintenance tickets' },
    { value: 'tariff', label: 'Prices' },
    { value: 'offer', label: 'Offers' },
];

export const OUTCOMES: { value: AuditRecord['outcome']; label: string }[] = [
    { value: 'success', label: 'Done' },
    { value: 'denied', label: 'Denied' },
    { value: 'failure', label: 'Failed' },
];

export function actionLabel(action: string): string {
    return ACTION_LABELS[action] ?? action;
}

/** Where the record's resource is in the portal, if it has a page. */
export function resourceLink(r: Pick<AuditRecord, 'resourceType' | 'resourceId' | 'details'>): string | null {
    if (!r.resourceId) return null;
    switch (r.resourceType) {
        case 'user':
            return `/users/${r.resourceId}`;
        case 'network':
            return `/stations/networks/${r.resourceId}`;
        case 'station':
            return `/stations/${r.resourceId}`;
        case 'evse':
            return `/stations/chargers/${r.resourceId}`;
        case 'connector':
            return typeof r.details.evseId === 'string' ? `/stations/chargers/${r.details.evseId}` : null;
        case 'ticket':
            return `/tickets/${r.resourceId}`;
        default:
            return null;
    }
}

const FIELD_LABELS: Record<string, string> = {
    status: 'status',
    pricePerKwh: 'price per kWh',
    startFee: 'start fee',
    name: 'name',
    publicVisible: 'shown in app',
    stationId: 'station',
    protocolIdentity: 'Charger ID',
    maxPowerKw: 'power (kW)',
    connectorType: 'type',
    timeZone: 'time zone',
    defaultCurrency: 'currency',
};
// ids and bookkeeping that mean nothing to a reader
const HIDDEN = new Set(['assignmentId', 'commandId', 'familyId', 'evseId', 'payload']);

function show(v: unknown): string {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (Array.isArray(v)) return v.length ? v.map(show).join(', ') : 'none';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
}

/** A one-line summary of what changed: "status: active → disabled", "Reset · connector 1", "role: Network Admin". */
export function detailsSummary(r: Pick<AuditRecord, 'action' | 'details'>): string {
    const d = r.details ?? {};
    const parts: string[] = [];
    if (r.action === 'report.export') {
        const day = (v: unknown) => (typeof v === 'string' ? formatDate(v) : '?');
        // the period ends at the start of the day after the last one
        const last = typeof d.to === 'string' ? new Date(new Date(d.to).getTime() - 1).toISOString() : null;
        parts.push(`${day(d.from)} – ${day(last)}`);
        if (typeof d.groupBy === 'string') parts.push(`per ${d.groupBy}`);
        if (typeof d.status === 'string') parts.push(`status ${d.status}`);
        if (typeof d.rows === 'number') parts.push(`${d.rows} rows${d.truncated ? ' (cut short)' : ''}`);
        return parts.join(' · ');
    }
    if (r.action === 'offer.create' || r.action === 'offer.update') {
        const when = { startsOn: String(d.startsOn), endsOn: typeof d.endsOn === 'string' ? d.endsOn : null };
        const times = { fromTime: typeof d.fromTime === 'string' ? d.fromTime : null, toTime: typeof d.toTime === 'string' ? d.toTime : null };
        return `${String(d.percentOff)}% off${d.requiresScan === true ? ' for drivers who scan' : ''} · ${daysText(Array.isArray(d.days) ? (d.days as number[]) : [])}, ${timesText(times)} · ${datesText(when)}`;
    }
    if (r.action === 'ticket.create') return [d.category, typeof d.priority === 'string' ? `${d.priority} priority` : null].filter(Boolean).join(' · ');
    if (r.action === 'ticket.assign') return d.to ? (d.from ? 'assigned to someone else' : 'assigned') : 'unassigned';
    if (r.action === 'ticket.update' && d.changes && typeof d.changes === 'object') {
        return Object.entries(d.changes as Record<string, { from?: unknown; to?: unknown } | true>)
            .map(([field, c]) => (c === true ? `${field} changed` : `${field}: ${show(c.from)} → ${show(c.to)}`))
            .join('; ');
    }
    if (r.action === 'ticket.status_change') return `${show(d.from)} → ${show(d.to)}`;
    if (r.action === 'evse.command' && typeof d.command === 'string') {
        parts.push(d.command.replace(/([a-z])([A-Z])/g, '$1 $2') + (typeof d.connectorNumber === 'number' ? ` · connector ${d.connectorNumber}` : ''));
    }
    for (const [key, value] of Object.entries(d)) {
        if (HIDDEN.has(key) || (r.action === 'evse.command' && (key === 'command' || key === 'connectorNumber'))) continue;
        if (key === 'changes' && value && typeof value === 'object') {
            for (const [field, change] of Object.entries(value as Record<string, { from?: unknown; to?: unknown }>)) {
                const label = FIELD_LABELS[field] ?? field;
                parts.push(change && typeof change === 'object' && 'to' in change ? `${label}: ${show(change.from)} → ${show(change.to)}` : `${label}: ${show(change)}`);
            }
        } else if (key === 'role' && typeof value === 'string') {
            parts.push(`role: ${roleLabel(value)}`);
        } else if (key === 'from' && 'to' in d) {
            parts.push(`${show(value)} → ${show(d.to)}`);
        } else if (key !== 'to' || !('from' in d)) {
            parts.push(`${FIELD_LABELS[key] ?? key}: ${show(value)}`);
        }
    }
    return parts.join('; ');
}

/** The local day as an ISO time range for the API: from the start of `from` to the end of `to`. */
export function dayRange(from: string, to: string): { from?: string; to?: string } {
    const start = (day: string) => new Date(`${day}T00:00:00`);
    const range: { from?: string; to?: string } = {};
    if (from) range.from = start(from).toISOString();
    if (to) {
        const end = start(to);
        end.setDate(end.getDate() + 1);
        range.to = end.toISOString();
    }
    return range;
}
