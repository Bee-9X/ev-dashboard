import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readEvents } from '../api/live';
import type { Evse, EvseLive, Me, Network, Station } from '../api/types';
import { fakeApi, liveStream, ME, tokens, type Handler } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';

const NET: Network = {
    id: '11111111-1111-4111-8111-111111111111', name: 'Plug EV Colombo', status: 'active', defaultCurrency: 'LKR',
    timeZone: 'Asia/Colombo', createdAt: '2026-11-01T00:00:00Z',
};
const ST: Station = {
    id: '33333333-3333-4333-8333-333333333333', networkId: NET.id, name: 'Kottawa Kinro', status: 'active',
    address: null, phone: null, latitude: null, longitude: null, timeZone: null, operatingHours: null, amenities: [],
    publicVisible: false, createdAt: '2026-11-02T00:00:00Z',
};
const ID = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const live = (online: boolean): EvseLive => ({
    online, connectionState: online ? 'online' : 'offline', protocol: 'ocpp1.6-json', lastSeenAt: new Date().toISOString(),
    connectedAt: null, disconnectedAt: null, disconnectReason: null, lastBootAt: null,
    reported: { vendor: null, model: null, serialNumber: null, firmwareVersion: null }, chargerStatus: null, unregisteredConnectors: [],
});
const charger = (online: boolean): Evse => ({
    id: ID, networkId: NET.id, stationId: ST.id, publicCode: 'K7M3QX', name: null, protocol: 'OCPP_1_6_J', protocolIdentity: 'SIM-001',
    vendor: 'PlugEV', model: 'Sim', serialNumber: null, firmwareVersion: null, maxPowerKw: 22, status: 'active', commandUrl: null,
    createdAt: '2026-11-22T00:00:00Z', connectors: [], live: live(online),
});
const NET_ADMIN: Me = {
    ...ME,
    roles: [{ assignmentId: 'x', role: 'NETWORK_ADMIN', networkId: NET.id, stationId: null, effectiveFrom: '2026-11-01T00:00:00Z' }],
    permissions: ['network.read', 'station.read', 'evse.read', 'session.read'],
};
const page = <T,>(items: T[]) => ({ body: { items, page: 1, pageSize: 10, total: items.length } });

function signedIn(getEvse: Handler, routes: Record<string, Handler> = {}) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: NET_ADMIN }),
        'GET /networks': () => page([NET]),
        [`GET /networks/${NET.id}`]: () => ({ body: NET }),
        'GET /stations': () => page([ST]),
        [`GET /stations/${ST.id}`]: () => ({ body: ST }),
        [`GET /evses/${ID}`]: getEvse,
        [`GET /evses/${ID}/commands`]: () => page([]),
        [`GET /evses/${ID}/security`]: () => ({
            body: { passwordSet: false, passwordSetAt: null, allowedAddresses: [], secured: false, unsecuredAccepted: true, lastAddress: null, lastRefusal: null },
        }),
        'GET /sessions': () => page([]),
        ...routes,
    });
}

const change = (evseId: string, kind = 'charger') => ({ kind, evseId, stationId: ST.id, networkId: NET.id, id: null });

describe('reading the live stream', () => {
    it('splits events across chunks, and skips keepalive comments', async () => {
        const parts = ['event: ready\ndata: {}\n\n: keepalive\n\nevent: chan', 'ge\r\ndata: {"kind":"charger"}\r\n\r\n', 'data: a\ndata: b\n\n'];
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            start(c) {
                parts.forEach((p) => c.enqueue(encoder.encode(p)));
                c.close();
            },
        });
        const got: [string, string][] = [];
        await readEvents(body, (e, d) => got.push([e, d]));
        expect(got).toEqual([['ready', '{}'], ['change', '{"kind":"charger"}'], ['message', 'a\nb']]);
    });
});

describe('live updates on the charger page', () => {
    it('shows "Live" and re-reads the charger as soon as it changes, not for other chargers', async () => {
        const stream = liveStream();
        let online = false;
        let reads = 0;
        signedIn(() => {
            reads++;
            return { body: charger(online) };
        }, { 'GET /live': stream.handler });
        renderApp(`/stations/chargers/${ID}`);

        await screen.findByText('Live');
        const header = screen.getByRole('banner');
        expect(within(header).getByText('Live')).toBeInTheDocument();
        await screen.findAllByText('Offline');
        const before = reads;

        stream.send('change', change(OTHER));
        await new Promise((r) => setTimeout(r, 700));
        expect(reads).toBe(before);

        online = true;
        stream.send('change', change(ID));
        expect((await screen.findAllByText('Online')).length).toBeGreaterThan(0);
        expect(reads).toBe(before + 1);
    });

    it('says live updates are paused when the stream cannot be opened, and the page still works', async () => {
        signedIn(() => ({ body: charger(true) }));
        renderApp(`/stations/chargers/${ID}`);
        expect(await screen.findByText('Live updates paused')).toBeInTheDocument();
        expect((await screen.findAllByText('Online')).length).toBeGreaterThan(0);
    });

    it('reconnects after the stream ends, and re-reads what may have changed meanwhile', async () => {
        const stream = liveStream();
        let online = false;
        signedIn(() => ({ body: charger(online) }), { 'GET /live': stream.handler });
        renderApp(`/stations/chargers/${ID}`);
        await screen.findByText('Live');
        await screen.findAllByText('Offline');

        online = true; // changed while the stream was gone: nobody announced it
        stream.end();
        expect(await screen.findByText('Live updates paused')).toBeInTheDocument();
        await waitFor(() => expect(stream.openCount).toBe(1), { timeout: 4000 });
        expect(await screen.findByText('Live')).toBeInTheDocument();
        expect((await screen.findAllByText('Online', {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    });
});
