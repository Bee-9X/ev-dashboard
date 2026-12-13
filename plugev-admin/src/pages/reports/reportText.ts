import type { EnergyGroup, ReportColumnType, ReportKind } from '../../api/types';

export const REPORTS: { kind: ReportKind; label: string; permission: string; about: string }[] = [
    { kind: 'energy', label: 'Energy', permission: 'session.read', about: 'Sessions and energy delivered, per station, charger or day' },
    { kind: 'sessions', label: 'Sessions', permission: 'session.read', about: 'Every charging session in the period' },
    { kind: 'uptime', label: 'Uptime & outages', permission: 'evse.read', about: 'How long each charger was online, its outages and the time to repair them' },
];

export const GROUPS: { value: EnergyGroup; label: string }[] = [
    { value: 'station', label: 'Station' },
    { value: 'charger', label: 'Charger' },
    { value: 'day', label: 'Day' },
];

export const SESSION_STATUSES = [
    { value: 'active', label: 'Charging now' },
    { value: 'completed', label: 'Completed' },
    { value: 'interrupted', label: 'Interrupted (stop missed)' },
    { value: 'orphan', label: 'Unmatched stop' },
];

/** A local calendar day as YYYY-MM-DD. */
export function isoDay(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export type Preset = 'today' | 'last7' | 'month' | 'lastMonth';
export const PRESETS: { value: Preset; label: string }[] = [
    { value: 'today', label: 'Today' },
    { value: 'last7', label: 'Last 7 days' },
    { value: 'month', label: 'This month' },
    { value: 'lastMonth', label: 'Last month' },
];

/** The first and last day (inclusive) of a preset period, relative to today. */
export function presetDays(preset: Preset, today = new Date()): { from: string; to: string } {
    const y = today.getFullYear();
    const m = today.getMonth();
    switch (preset) {
        case 'today':
            return { from: isoDay(today), to: isoDay(today) };
        case 'last7':
            return { from: isoDay(new Date(y, m, today.getDate() - 6)), to: isoDay(today) };
        case 'month':
            return { from: isoDay(new Date(y, m, 1)), to: isoDay(today) };
        case 'lastMonth':
            return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
    }
}

/** A report cell as text on screen. The CSV keeps the plain numbers. */
export function formatCell(value: string | number | null | undefined, type: ReportColumnType): string {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'string') return value;
    const n = (v: number, digits: number) => v.toLocaleString(undefined, { maximumFractionDigits: digits });
    switch (type) {
        case 'kwh':
            return `${n(value, 2)} kWh`;
        case 'hours':
            return `${n(value, 1)} h`;
        case 'percent':
            return `${n(value, 2)} %`;
        case 'minutes': {
            const total = Math.round(value);
            if (total < 60) return `${total} min`;
            const days = Math.floor(total / 1440);
            const hours = Math.floor((total % 1440) / 60);
            const mins = total % 60;
            return [days && `${days} d`, hours && `${hours} h`, mins && `${mins} min`].filter(Boolean).join(' ');
        }
        default:
            return n(value, 3);
    }
}

/** Right-aligned columns: anything numeric. */
export const isNumeric = (type: ReportColumnType) => !['text', 'localtime', 'date'].includes(type);

export function csvName(kind: ReportKind, groupBy: EnergyGroup | null, from: string, to: string): string {
    return `plugev-${kind}${groupBy ? `-by-${groupBy}` : ''}-${from}-to-${to}.csv`;
}
