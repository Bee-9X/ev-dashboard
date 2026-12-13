import type { TicketCategory, TicketEvent, TicketPerson, TicketPriority, TicketStatus } from '../../api/types';

export const ticketRef = (t: { number: number }) => `T-${t.number}`;

export const CATEGORIES: { value: TicketCategory; label: string }[] = [
    { value: 'fault', label: 'Fault' },
    { value: 'repair', label: 'Repair' },
    { value: 'inspection', label: 'Inspection' },
    { value: 'other', label: 'Other' },
];

export const PRIORITIES: { value: TicketPriority; label: string }[] = [
    { value: 'urgent', label: 'Urgent' },
    { value: 'high', label: 'High' },
    { value: 'normal', label: 'Normal' },
    { value: 'low', label: 'Low' },
];

export const STATUSES: { value: TicketStatus; label: string }[] = [
    { value: 'open', label: 'Open' },
    { value: 'in_progress', label: 'In progress' },
    { value: 'closed', label: 'Closed' },
];

const label = <T extends string>(list: { value: T; label: string }[], v: unknown) => list.find((x) => x.value === v)?.label ?? String(v);
export const categoryLabel = (v: TicketCategory) => label(CATEGORIES, v);
export const priorityLabel = (v: TicketPriority) => label(PRIORITIES, v);
export const statusLabel = (v: TicketStatus) => label(STATUSES, v);

export const PRIORITY_BADGES: Record<TicketPriority, string> = {
    urgent: 'badge badge-danger',
    high: 'badge badge-warning',
    normal: 'badge badge-info',
    low: 'badge badge-neutral',
};

export const STATUS_BADGES: Record<TicketStatus, string> = {
    open: 'badge badge-dot badge-warning',
    in_progress: 'badge badge-dot badge-info',
    closed: 'badge badge-dot badge-success',
};

const FIELD_LABELS: Record<string, string> = { title: 'title', category: 'category', description: 'description', resolution: 'resolution' };
const name = (p: unknown) => (p && typeof p === 'object' && 'fullName' in p ? String((p as TicketPerson).fullName) : 'nobody');

/** One timeline entry in words, without who and when (shown beside it). */
export function eventText(e: Pick<TicketEvent, 'kind' | 'data'>): string {
    const d = e.data ?? {};
    switch (e.kind) {
        case 'created':
            return 'raised the ticket';
        case 'comment':
            return 'commented';
        case 'assigned':
            return d.to ? `assigned it to ${name(d.to)}` : `unassigned ${name(d.from)}`;
        case 'priority':
            return `changed the priority from ${priorityLabel(d.from as TicketPriority)} to ${priorityLabel(d.to as TicketPriority)}`;
        case 'status':
            if (d.to === 'closed') return 'closed the ticket';
            if (d.from === 'closed') return 'reopened the ticket';
            return `moved it to ${statusLabel(d.to as TicketStatus)}`;
        case 'edited': {
            const changes = (d.changes ?? {}) as Record<string, { from?: unknown; to?: unknown } | true>;
            const parts = Object.entries(changes).map(([field, c]) => {
                const what = FIELD_LABELS[field] ?? field;
                if (c === true || typeof c !== 'object') return `the ${what}`;
                const show = (v: unknown) => (field === 'category' ? categoryLabel(v as TicketCategory) : `"${String(v)}"`);
                return `the ${what} from ${show(c.from)} to ${show(c.to)}`;
            });
            return `changed ${parts.join(', ') || 'the details'}`;
        }
    }
}
