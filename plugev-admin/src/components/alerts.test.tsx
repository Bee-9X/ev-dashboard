import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AppNotification, Evse, Me, Network, NotificationPage, Outage, Station } from '../api/types';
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
const CHARGER: Evse = {
    id: ID, networkId: NET.id, stationId: ST.id, publicCode: 'K7M3QX', name: 'Bay 1', protocol: 'OCPP_1_6_J', protocolIdentity: 'SIM-001',
    vendor: 'PlugEV', model: 'Sim', serialNumber: null, firmwareVersion: null, maxPowerKw: 22, status: 'active', commandUrl: null,
    createdAt: '2026-11-22T00:00:00Z', connectors: [], live: null,
};
const STATION_ADMIN: Me = {
    ...ME,
    roles: [{ assignmentId: 'x', role: 'STATION_ADMIN', networkId: null, stationId: ST.id, effectiveFrom: '2026-11-01T00:00:00Z' }],
    permissions: ['station.read', 'evse.read', 'session.read'],
};
const page = <T,>(items: T[]) => ({ body: { items, page: 1, pageSize: 10, total: items.length } });

const alert = (id: string, over: Partial<AppNotification> = {}): AppNotification => ({
    id, kind: 'charger_offline', title: 'Charger offline: Bay 1', body: 'Bay 1 at Kottawa Kinro has been offline since 14:00.',
    evseId: ID, createdAt: new Date().toISOString(), readAt: null, ...over,
});
const alerts = (items: AppNotification[]): { body: NotificationPage } => ({
    body: { items, page: 1, pageSize: 8, total: items.length, unread: items.filter((n) => !n.readAt).length },
});

function signedIn(routes: Record<string, Handler> = {}, me: Me = STATION_ADMIN) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: me }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        'GET /stations': () => page([ST]),
        [`GET /stations/${ST.id}`]: () => ({ body: ST }),
        [`GET /evses/${ID}`]: () => ({ body: CHARGER }),
        [`GET /evses/${ID}/commands`]: () => page([]),
        [`GET /evses/${ID}/security`]: () => ({
            body: { passwordSet: false, passwordSetAt: null, allowedAddresses: [], secured: false, unsecuredAccepted: true, lastAddress: null, lastRefusal: null },
        }),
        'GET /sessions': () => page([]),
        'GET /notifications/preferences': () => ({ body: { email: true } }),
        ...routes,
    });
}

describe('charger alerts under the bell', () => {
    it('shows how many are unread; opening one marks it read and goes to the charger', async () => {
        let list = [alert('n1'), alert('n2', { kind: 'charger_online', title: 'Charger back online: Bay 1', readAt: '2026-11-29T08:00:00Z' })];
        const read: string[] = [];
        signedIn({
            'GET /notifications': () => alerts(list),
            'PATCH /notifications/n1/read': () => {
                read.push('n1');
                list = list.map((n) => (n.id === 'n1' ? { ...n, readAt: new Date().toISOString() } : n));
                return { status: 204 };
            },
        });
        const { user } = renderApp('/');

        const bell = await screen.findByRole('button', { name: 'Alerts, 1 unread' });
        await user.click(bell);
        const menu = screen.getByRole('menu', { name: 'Alerts' });
        expect(within(menu).getByText('Charger back online: Bay 1')).toBeInTheDocument();
        await user.click(within(menu).getByText('Charger offline: Bay 1'));

        expect(read).toEqual(['n1']);
        expect(await screen.findByRole('heading', { name: 'Bay 1', level: 1 })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Alerts' })).toBeInTheDocument(); // none unread now
    });

    it('marks them all read at once', async () => {
        let list = [alert('n1'), alert('n2')];
        signedIn({
            'GET /notifications': () => alerts(list),
            'POST /notifications/read-all': () => {
                list = list.map((n) => ({ ...n, readAt: new Date().toISOString() }));
                return { status: 204 };
            },
        });
        const { user } = renderApp('/');
        await user.click(await screen.findByRole('button', { name: 'Alerts, 2 unread' }));
        await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
        expect(await screen.findByRole('button', { name: 'Alerts' })).toBeInTheDocument();
    });

    it('a new alert appears as soon as it is announced (live updates)', async () => {
        const stream = liveStream();
        let list: AppNotification[] = [];
        signedIn({ 'GET /live': stream.handler, 'GET /notifications': () => alerts(list) });
        renderApp('/');
        await screen.findByText('Live');
        expect(await screen.findByRole('button', { name: 'Alerts' })).toBeInTheDocument();

        list = [alert('n1', { kind: 'charger_fault', title: 'Fault on Bay 1' })];
        stream.send('change', { kind: 'notification', evseId: ID, stationId: ST.id, networkId: NET.id, id: 'n1' });
        expect(await screen.findByRole('button', { name: 'Alerts, 1 unread' })).toBeInTheDocument();
    });

    it('is not shown to users who manage no chargers', async () => {
        const api = signedIn({}, ME);
        renderApp('/');
        await screen.findByRole('button', { name: /Ada Lovelace/ });
        expect(screen.queryByRole('button', { name: /^Alerts/ })).not.toBeInTheDocument();
        expect(api.mock.calls.some(([url]) => String(url).includes('/notifications'))).toBe(false);
    });

    it('alert emails can be turned off in My Profile', async () => {
        const sent: unknown[] = [];
        signedIn({
            'PUT /notifications/preferences': (body) => {
                sent.push(body);
                return { body };
            },
        });
        const { user } = renderApp('/profile');
        const box = await screen.findByRole('checkbox', { name: `Also email them to ${ME.email}` });
        expect(box).toBeChecked();
        await user.click(box);
        await waitFor(() => expect(box).not.toBeChecked());
        expect(sent).toEqual([{ email: false }]);
        expect(screen.getByText(/They still appear under the bell/)).toBeInTheDocument();
    });
});

describe('outages on the charger page', () => {
    it('lists ongoing outages first, with how long they lasted and whether admins were alerted', async () => {
        const outages: Outage[] = [
            {
                id: 'o1', kind: 'fault', connectorNumber: 2, startedAt: '2026-11-29T08:00:00Z', endedAt: null, durationSec: 300,
                resolution: null, reason: 'GroundFailure', alertedAt: '2026-11-29T08:00:10Z',
            },
            {
                id: 'o2', kind: 'offline', connectorNumber: null, startedAt: '2026-11-28T08:00:00Z', endedAt: '2026-11-28T08:01:30Z',
                durationSec: 90, resolution: 'recovered', reason: 'WebSocket closed', alertedAt: null,
            },
        ];
        signedIn({ [`GET /evses/${ID}/outages`]: () => ({ body: { items: outages, page: 1, pageSize: 10, total: 2 } }) });
        renderApp(`/stations/chargers/${ID}`);

        const table = await screen.findByRole('table', { name: 'Outages' });
        const rows = within(table).getAllByRole('row').slice(1);
        expect(within(rows[0]).getByText('Fault on connector 2')).toBeInTheDocument();
        expect(within(rows[0]).getByText('Ongoing')).toBeInTheDocument();
        expect(within(rows[0]).getByText('5 min')).toBeInTheDocument();
        expect(within(rows[0]).getByText(/Admins alerted/)).toBeInTheDocument();
        expect(within(rows[1]).getByText('Offline')).toBeInTheDocument();
        expect(within(rows[1]).getByText('1 min')).toBeInTheDocument();
        expect(within(rows[1]).getByText('No alert sent')).toBeInTheDocument();
    });

    it('says so when there are none', async () => {
        signedIn();
        renderApp(`/stations/chargers/${ID}`);
        expect(await screen.findByText(/No outages recorded/)).toBeInTheDocument();
    });
});
