/** What an alert says (in the portal and by email). Plain text; the mail templates escape it. */

export type AlertKind = 'charger_offline' | 'charger_online' | 'charger_fault' | 'fault_cleared';

export interface AlertFacts {
    kind: AlertKind;
    /** The charger's name, or its Charger ID. */
    charger: string;
    station: string;
    /** Faults: the connector (0 = the charger as a whole). */
    connectorNumber: number | null;
    startedAt: Date;
    endedAt: Date | null;
    reason: string | null;
    /** The station's (or network's) time zone, for the times in the text. */
    timeZone: string;
}

export function formatDuration(ms: number): string {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec} s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
    const d = Math.floor(h / 24);
    return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

export function formatTime(at: Date, timeZone: string): string {
    const options: Intl.DateTimeFormatOptions = {
        day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
    };
    try {
        return new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(at);
    } catch {
        return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(at);
    }
}

export function alertText(f: AlertFacts): { title: string; body: string } {
    const where = `${f.charger} at ${f.station}`;
    const since = formatTime(f.startedAt, f.timeZone);
    const lasted = f.endedAt ? formatDuration(f.endedAt.getTime() - f.startedAt.getTime()) : '';
    const what = f.connectorNumber ? `Connector ${f.connectorNumber} of ${where}` : where;
    switch (f.kind) {
        case 'charger_offline':
            return {
                title: `Charger offline: ${f.charger}`,
                body: `${where} has been offline since ${since}${f.reason ? ` (${f.reason})` : ''}. Drivers cannot use it until it reconnects.`,
            };
        case 'charger_online':
            return {
                title: `Charger back online: ${f.charger}`,
                body: `${where} is back online after ${lasted} offline.`,
            };
        case 'charger_fault':
            return {
                title: `Fault on ${f.charger}`,
                body: `${what} reported a fault at ${since}${f.reason ? `: ${f.reason}` : ''}.`,
            };
        case 'fault_cleared':
            return {
                title: `Fault cleared on ${f.charger}`,
                body: `${what} no longer reports a fault. It lasted ${lasted}.`,
            };
    }
}
