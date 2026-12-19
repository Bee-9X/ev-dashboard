import type { OfferSchedule } from '../../api/types';

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "LKR 85.00" */
export function formatMoney(amount: number, currency: string): string {
    return `${currency} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "Every day", "Mon–Fri", "Sat, Sun" */
export function daysText(days: number[]): string {
    if (days.length === 7) return 'Every day';
    const sorted = [...days].sort((a, b) => a - b);
    const inARow = sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1);
    if (inARow && sorted.length > 2) return `${DAYS[sorted[0]! - 1]}–${DAYS[sorted.at(-1)! - 1]}`;
    return sorted.map((d) => DAYS[d - 1]).join(', ');
}

/** "22:00–06:00", with a note when it runs past midnight; "All day" */
export function timesText(s: Pick<OfferSchedule, 'fromTime' | 'toTime'>): string {
    if (!s.fromTime || !s.toTime) return 'All day';
    return `${s.fromTime}–${s.toTime}${s.fromTime > s.toTime ? ' (next day)' : ''}`;
}

/** A plain calendar day ("2026-12-19") in the reader's format, without shifting it by time zone. */
export function formatDay(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(y!, m! - 1, d!));
}

export function datesText(s: Pick<OfferSchedule, 'startsOn' | 'endsOn'>): string {
    return s.endsOn ? (s.endsOn === s.startsOn ? formatDay(s.startsOn) : `${formatDay(s.startsOn)} – ${formatDay(s.endsOn)}`) : `From ${formatDay(s.startsOn)}`;
}

/** An amount typed by a person, with at most 2 decimals; null if it is not one. */
export function parseAmount(text: string): number | null {
    const t = text.trim().replace(',', '.');
    return /^\d{1,7}(\.\d{1,2})?$/.test(t) && Number(t) <= 1_000_000 ? Number(t) : null;
}
