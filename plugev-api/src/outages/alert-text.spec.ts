import { alertText, formatDuration, formatTime } from './alert-text';

describe('alert text', () => {
    const at = new Date('2026-11-29T08:30:00Z');
    const base = { charger: 'Bay 1', station: 'Kottawa', connectorNumber: null, startedAt: at, endedAt: null, reason: null, timeZone: 'Asia/Colombo' };

    it('formats durations', () => {
        expect([0, 45_000, 60_000, 125 * 60_000, 120 * 60_000, 26 * 3600_000, 48 * 3600_000].map(formatDuration))
            .toEqual(['0 s', '45 s', '1 min', '2 h 5 min', '2 h', '1 d 2 h', '2 d']);
    });

    it('gives times in the station’s time zone, or UTC for an unknown one', () => {
        expect(formatTime(at, 'Asia/Colombo')).toBe('29 Nov 2026, 14:00 GMT+5:30');
        expect(formatTime(at, 'Not/AZone')).toBe('29 Nov 2026, 08:30 UTC');
    });

    it('says what happened, where, and since when', () => {
        expect(alertText({ ...base, kind: 'charger_offline', reason: 'WebSocket closed' })).toEqual({
            title: 'Charger offline: Bay 1',
            body: 'Bay 1 at Kottawa has been offline since 29 Nov 2026, 14:00 GMT+5:30 (WebSocket closed). Drivers cannot use it until it reconnects.',
        });
        expect(alertText({ ...base, kind: 'charger_online', endedAt: new Date(at.getTime() + 95 * 60_000) }).body)
            .toBe('Bay 1 at Kottawa is back online after 1 h 35 min offline.');
        expect(alertText({ ...base, kind: 'charger_fault', connectorNumber: 2, reason: 'GroundFailure' }).body)
            .toBe('Connector 2 of Bay 1 at Kottawa reported a fault at 29 Nov 2026, 14:00 GMT+5:30: GroundFailure.');
        expect(alertText({ ...base, kind: 'fault_cleared', connectorNumber: 0, endedAt: new Date(at.getTime() + 30_000) }).body)
            .toBe('Bay 1 at Kottawa no longer reports a fault. It lasted 30 s.');
    });
});
