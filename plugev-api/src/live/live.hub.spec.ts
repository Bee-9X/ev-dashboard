import { AccessContext } from '../access/access-context';
import { P } from '../access/permissions';
import { maySee } from './live.controller';
import { parseNotice } from './live.hub';

const S = '3a9fa60c-ffcb-4b88-8fc2-2e14e2aeaa44';
const N = 'c67f4db1-556b-4fb8-a0fb-b5f01bd8f0b7';
const E = '0b3bf2b5-2f30-4d7b-b561-570bf287ad3f';

describe('parseNotice', () => {
    it('reads a notice from the database', () => {
        expect(parseNotice(JSON.stringify({ k: 'session', e: E, s: S, n: N, id: E }))).toEqual({
            kind: 'session', evseId: E, stationId: S, networkId: N, id: E, userId: null,
        });
        expect(parseNotice(JSON.stringify({ k: 'notification', e: E, s: S, n: N, id: E, u: N }))).toMatchObject({ kind: 'notification', userId: N });
        expect(parseNotice(JSON.stringify({ k: 'charger', e: E, s: S, n: N, id: null }))).toMatchObject({ id: null });
    });

    it('drops anything unexpected', () => {
        expect(parseNotice(undefined)).toBeNull();
        expect(parseNotice('not json')).toBeNull();
        expect(parseNotice(JSON.stringify({ k: 'user', e: E, s: S, n: N }))).toBeNull();
        expect(parseNotice(JSON.stringify({ k: 'charger', e: E, n: N }))).toBeNull(); // no station: nobody could be told
        expect(parseNotice(JSON.stringify({ k: 'charger', e: '<script>', s: S, n: N }))).toMatchObject({ evseId: null });
        expect(parseNotice(JSON.stringify({ k: 'notification', e: E, s: S, n: N, id: E }))).toBeNull(); // whose? nobody is told
    });

    it('passes a notification only to its own user', () => {
        const change = { kind: 'notification' as const, evseId: E, stationId: S, networkId: N, id: E, userId: N };
        const ctx = (userId: string) => new AccessContext(userId, 'x@plugev.test', [{
            assignmentId: 'a', role: 'SUPER_ADMIN', scopeType: 'platform', networkId: null, stationId: null,
            permissions: new Set([P.EVSE_READ, P.SESSION_READ]),
        }]);
        expect(maySee(ctx(N), change)).toBe(true);
        expect(maySee(ctx(S), change)).toBe(false); // not even a Super Admin sees someone else's
    });
});
