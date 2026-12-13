import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me, Report } from '../../api/types';
import { fakeApi, ME, tokens, type Handler } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';
import { formatCell, presetDays } from './reportText';

const NETWORK_ADMIN: Me = { ...ME, permissions: ['station.read', 'evse.read', 'session.read', 'report.export'] };
const STATION_ADMIN: Me = {
    ...ME,
    roles: [{ assignmentId: 'x', role: 'STATION_ADMIN', networkId: null, stationId: 's1', effectiveFrom: '2026-11-01T00:00:00Z' }],
    permissions: ['station.read', 'evse.read', 'session.read'],
};

const ENERGY: Report = {
    kind: 'energy', from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', groupBy: 'station',
    columns: [
        { key: 'network', label: 'Network', type: 'text' },
        { key: 'station', label: 'Station', type: 'text' },
        { key: 'sessions', label: 'Sessions', type: 'number' },
        { key: 'energyKwh', label: 'Energy (kWh)', type: 'kwh' },
        { key: 'avgMinutes', label: 'Average duration (min)', type: 'minutes' },
    ],
    rows: [
        { network: 'Plug EV Colombo', station: 'Kottawa', sessions: 4, energyKwh: 17, avgMinutes: 75 },
        { network: 'Plug EV Colombo', station: 'Galle', sessions: 0, energyKwh: 0, avgMinutes: null },
    ],
    totals: { network: 'Total', sessions: 4, energyKwh: 17, avgMinutes: 75 },
    totalRows: 2,
    truncated: false,
};

function signedIn(routes: Record<string, Handler> = {}, me: Me = NETWORK_ADMIN) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: me }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        'GET /stations': () => ({ body: { items: [], page: 1, pageSize: 100, total: 0 } }),
        ...routes,
    });
}

afterEach(() => vi.restoreAllMocks());

describe('report texts', () => {
    it('formats cells for the screen', () => {
        expect(formatCell(75, 'minutes')).toBe('1 h 15 min');
        expect(formatCell(1500, 'minutes')).toBe('1 d 1 h');
        expect(formatCell(42, 'minutes')).toBe('42 min');
        expect(formatCell(null, 'kwh')).toBe('—');
        expect(formatCell(17, 'kwh')).toBe('17 kWh');
        expect(formatCell('2026-12-13 14:05', 'localtime')).toBe('2026-12-13 14:05');
    });

    it('works out the preset periods', () => {
        const today = new Date(2026, 11, 13);
        expect(presetDays('month', today)).toEqual({ from: '2026-12-01', to: '2026-12-13' });
        expect(presetDays('lastMonth', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
        expect(presetDays('last7', today)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
        expect(presetDays('lastMonth', new Date(2026, 0, 5))).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    });
});

describe('the Reports page', () => {
    it('shows this month\'s energy per station with totals; the menu has it', async () => {
        const fetch = signedIn({ 'GET /reports/energy': () => ({ body: ENERGY }) });
        renderApp('/reports');

        await screen.findByText('Kottawa');
        const table = screen.getByRole('table', { name: 'Energy report' });
        const [, kottawa, galle, total] = within(table).getAllByRole('row');
        expect(within(kottawa!).getByText('17 kWh')).toBeInTheDocument();
        expect(within(kottawa!).getByText('1 h 15 min')).toBeInTheDocument();
        expect(within(galle!).getByText('—')).toBeInTheDocument();
        expect(within(total!).getByText('Total')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('link', { name: /Reports/ })).toBeInTheDocument();

        const url = new URL(String(fetch.mock.calls.find((c) => String(c[0]).includes('/reports/energy'))![0]));
        expect(url.searchParams.get('groupBy')).toBe('station');
        expect(new Date(url.searchParams.get('from')!).getDate()).toBe(1);
    });

    it('switches report and grouping, and asks again', async () => {
        const fetch = signedIn({
            'GET /reports/energy': () => ({ body: ENERGY }),
            'GET /reports/sessions': () => ({ body: { ...ENERGY, kind: 'sessions', groupBy: null, rows: [], totals: null, totalRows: 0 } }),
        });
        const { user } = renderApp('/reports');
        await screen.findByText('Kottawa');

        await user.selectOptions(screen.getByLabelText('One row per'), 'day');
        await waitFor(() => expect(fetch.mock.calls.some((c) => String(c[0]).includes('groupBy=day'))).toBe(true));

        await user.click(screen.getByRole('tab', { name: 'Sessions' }));
        expect(await screen.findByText('Nothing in this period.')).toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText('Status'), 'completed');
        await waitFor(() => expect(fetch.mock.calls.some((c) => String(c[0]).includes('/reports/sessions') && String(c[0]).includes('status=completed'))).toBe(true));
    });

    it('exports the report as a CSV file', async () => {
        let exported: URL | null = null;
        signedIn({
            'GET /reports/energy': () => ({ body: ENERGY }),
            'GET /reports/energy/export': (_b, _i, url) => {
                exported = url;
                return { body: 'Network,Station\r\n' };
            },
        });
        const createObjectURL = vi.fn(() => 'blob:report');
        Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const { user } = renderApp('/reports');
        await screen.findByText('Kottawa');

        await user.click(screen.getByRole('button', { name: /Export CSV/ }));
        await waitFor(() => expect(click).toHaveBeenCalled());
        expect(exported!.searchParams.get('groupBy')).toBe('station');
        expect(createObjectURL).toHaveBeenCalled();
        const a = click.mock.contexts[0] as HTMLAnchorElement;
        expect(a.download).toMatch(/^plugev-energy-by-station-\d{4}-\d{2}-01-to-\d{4}-\d{2}-\d{2}\.csv$/);
    });

    it('lets a Station Admin view reports without exporting them', async () => {
        signedIn({ 'GET /reports/energy': () => ({ body: ENERGY }) }, STATION_ADMIN);
        renderApp('/reports');
        await screen.findByText('Kottawa');
        expect(screen.queryByRole('button', { name: /Export CSV/ })).not.toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Uptime & outages' })).toBeInTheDocument();
    });
});
