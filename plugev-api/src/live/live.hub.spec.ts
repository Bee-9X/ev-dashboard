import { parseNotice } from './live.hub';

const S = '3a9fa60c-ffcb-4b88-8fc2-2e14e2aeaa44';
const N = 'c67f4db1-556b-4fb8-a0fb-b5f01bd8f0b7';
const E = '0b3bf2b5-2f30-4d7b-b561-570bf287ad3f';

describe('parseNotice', () => {
    it('reads a notice from the database', () => {
        expect(parseNotice(JSON.stringify({ k: 'session', e: E, s: S, n: N, id: E }))).toEqual({
            kind: 'session', evseId: E, stationId: S, networkId: N, id: E,
        });
        expect(parseNotice(JSON.stringify({ k: 'charger', e: E, s: S, n: N, id: null }))).toMatchObject({ id: null });
    });

    it('drops anything unexpected', () => {
        expect(parseNotice(undefined)).toBeNull();
        expect(parseNotice('not json')).toBeNull();
        expect(parseNotice(JSON.stringify({ k: 'user', e: E, s: S, n: N }))).toBeNull();
        expect(parseNotice(JSON.stringify({ k: 'charger', e: E, n: N }))).toBeNull(); // no station: nobody could be told
        expect(parseNotice(JSON.stringify({ k: 'charger', e: '<script>', s: S, n: N }))).toMatchObject({ evseId: null });
    });
});
