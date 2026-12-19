import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Dashboard, MapStation, Me } from '../../api/types';
import { EMPTY_DASHBOARD, fakeApi, liveStream, ME, tokens, type Handler } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';
import { connectorSummary, districtOf, stationState } from './map';

const NONE = { available: 0, in_use: 0, faulted: 0, unavailable: 0, offline: 0, unknown: 0, disabled: 0 };
const NET_ADMIN: Me = {
    ...ME,
    roles: [{ assignmentId: 'x', role: 'NETWORK_ADMIN', networkId: 'n1', stationId: null, effectiveFrom: '2026-11-01T00:00:00Z' }],
    permissions: ['station.read', 'evse.read', 'session.read'],
};
const station = (id: string, name: string, over: Partial<MapStation> = {}): MapStation => ({
    id, name, networkId: 'n1', network: 'Plug EV Colombo', status: 'active', publicVisible: true, latitude: null, longitude: null,
    chargers: 1, connectors: { ...NONE, available: 1 }, ...over,
});
const DATA: Dashboard = {
    ...EMPTY_DASHBOARD,
    stations: 3,
    chargers: { total: 4, online: 2, offline: 1, neverConnected: 1, disabled: 0 },
    connectors: { ...NONE, total: 6, available: 2, in_use: 1, faulted: 1, offline: 1, unknown: 1 },
    sessions: { active: 1, powerKw: 7.2, today: 5, month: 42, energyTodayKwh: 61.45, energyMonthKwh: 812.3 },
    openOutages: 2,
    attention: [
        { evseId: 'e1', charger: 'Bay 1', stationId: 's1', station: 'Kottawa', problem: 'fault', connectorNumber: 2, since: new Date().toISOString(), detail: 'GroundFailure' },
        { evseId: 'e2', charger: 'Bay 2', stationId: 's1', station: 'Kottawa', problem: 'offline', connectorNumber: null, since: new Date().toISOString(), detail: null },
    ],
    attentionTotal: 2,
    stationsOnMap: [
        station('s1', 'Kottawa', { latitude: 6.8418, longitude: 79.9654, chargers: 2, connectors: { ...NONE, in_use: 1, faulted: 1, offline: 1 } }),
        station('s2', 'Kandy City', { latitude: 7.2906, longitude: 80.6337 }),
        station('s3', 'Depot'),
    ],
};

function signedIn(routes: Record<string, Handler> = {}, me: Me = NET_ADMIN) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: me }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        ...routes,
    });
}

describe('the map helpers', () => {
    it('finds the district of a point, and none far out at sea', () => {
        expect(districtOf(79.8612, 6.9271)?.name).toBe('Colombo');
        expect(districtOf(80.6337, 7.2906)?.name).toBe('Kandy');
        expect(districtOf(80.2170, 6.0535)?.name).toBe('Galle');
        expect(districtOf(80.0255, 9.6615)?.name).toBe('Jaffna');
        expect(districtOf(80.4550, 5.9480)?.name).toBe('Matara'); // on the coast, just outside the drawn outline
        expect(districtOf(78.5, 7.5)).toBeNull();
    });

    it('sums up a station: a fault first, then whether a driver could charge now', () => {
        const s = (c: Partial<typeof NONE>, over = {}) => stationState({ status: 'active', chargers: 1, connectors: { ...NONE, ...c }, ...over });
        expect(s({ available: 3, faulted: 1 })).toBe('faulted');
        expect(s({ available: 1, in_use: 1 })).toBe('available');
        expect(s({ in_use: 2 })).toBe('in_use');
        expect(s({ offline: 2 })).toBe('offline');
        expect(s({ available: 1 }, { status: 'inactive' })).toBe('inactive');
        expect(s({}, { chargers: 0 })).toBe('empty');
        expect(connectorSummary({ ...NONE, available: 2, in_use: 1, faulted: 1 })).toBe('2 available · 1 in use · 1 fault');
    });
});

describe('the dashboard', () => {
    it('shows charging, energy, connectors by status and what needs attention', async () => {
        signedIn({ 'GET /dashboard': () => ({ body: DATA }) });
        renderApp('/');

        const live = await screen.findByRole('region', { name: 'Live status' });
        expect(within(live).getByRole('img', { name: '2 available, 1 in use, 1 fault, 1 offline, 1 no status' })).toBeInTheDocument();
        const attention = within(live).getByRole('table', { name: 'Needs attention' });
        const rows = within(attention).getAllByRole('row').slice(1);
        expect(within(rows[0]).getByRole('link', { name: 'Bay 1' })).toHaveAttribute('href', '/stations/chargers/e1');
        expect(within(rows[0]).getByText('Fault · connector 2')).toBeInTheDocument();
        expect(within(rows[0]).getByText('GroundFailure')).toBeInTheDocument();
        expect(within(rows[1]).getByText('Offline')).toBeInTheDocument();

        const charging = screen.getByRole('region', { name: 'Charging' });
        expect(within(charging).getByText('7.2 kW')).toBeInTheDocument();
        expect(within(screen.getByRole('region', { name: 'Energy delivered' })).getByText('61.5 kWh')).toBeInTheDocument();
        const equipment = screen.getByRole('region', { name: 'Equipment' });
        expect(within(equipment).getByText('2 / 4')).toBeInTheDocument();
    });

    it('places stations on the map of Sri Lanka by district; search and the district filter narrow the list', async () => {
        signedIn({ 'GET /dashboard': () => ({ body: DATA }) });
        const { user, container } = renderApp('/');

        const map = await screen.findByRole('region', { name: 'Charging stations in Sri Lanka' });
        expect(within(map).getByRole('img', { name: 'Map of Sri Lanka with 2 of your stations' })).toBeInTheDocument();
        expect(container.querySelectorAll('.map-district')).toHaveLength(25);
        expect(container.querySelectorAll('circle.map-station.state-faulted')).toHaveLength(1);

        const list = within(map).getByRole('list', { name: 'Stations' });
        expect(within(list).getByText(/Colombo · Plug EV Colombo/)).toBeInTheDocument(); // Kottawa lies in Colombo district
        expect(within(list).getByText(/No location set/)).toBeInTheDocument();
        expect(within(map).getByText(/1 station is not on the map/)).toBeInTheDocument();

        await user.selectOptions(within(map).getByRole('combobox', { name: 'District' }), 'Kandy');
        expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['Kandy City']);
        expect(within(map).getByText('1 of 3 stations')).toBeInTheDocument();

        await user.selectOptions(within(map).getByRole('combobox', { name: 'District' }), '');
        await user.type(within(map).getByRole('textbox', { name: 'Search stations' }), 'depot');
        expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['Depot']);
    });

    it('updates itself when a charger changes (live updates)', async () => {
        const stream = liveStream();
        let data: Dashboard = { ...DATA, attention: [], attentionTotal: 0 };
        signedIn({ 'GET /live': stream.handler, 'GET /dashboard': () => ({ body: data }) });
        renderApp('/');
        expect(await screen.findByText(/Nothing needs attention/)).toBeInTheDocument();
        await screen.findByText('Live');

        data = DATA;
        stream.send('change', { kind: 'charger', evseId: 'e1', stationId: 's1', networkId: 'n1' });
        expect(await screen.findByRole('table', { name: 'Needs attention' })).toBeInTheDocument();
    });

    it('is left out for users who see no stations', async () => {
        const api = signedIn({}, ME);
        renderApp('/');
        expect(await screen.findByRole('heading', { name: /Welcome back, Ada/ })).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Live status' })).not.toBeInTheDocument();
        expect(api.mock.calls.some(([url]) => String(url).includes('/dashboard'))).toBe(false);
    });
});
