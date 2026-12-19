import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Me, Offer, Pricing, PublicConnector } from '../../api/types';
import { apiError, fakeApi, ME, tokens, type Handler } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';
import { daysText, parseAmount, timesText } from './pricingText';

const ADMIN: Me = { ...ME, permissions: ['network.read', 'station.read', 'tariff.manage'] };
const PRICING: Pricing = {
    networkId: 'n1', currency: 'LKR', price: { currency: 'LKR', pricePerKwh: 85, startFee: 50, since: '2026-12-01T00:00:00Z', setBy: 'Ada Lovelace' },
    stations: [
        { id: 's1', name: 'Galle', price: { currency: 'LKR', pricePerKwh: 70.5, startFee: 0, since: '2026-12-02T00:00:00Z', setBy: null } },
        { id: 's2', name: 'Kottawa', price: null },
    ],
};
const OFFER: Offer = {
    id: 'o1', networkId: 'n1', stationId: 's2', stationName: 'Kottawa', name: 'Night charging', percentOff: 20, requiresScan: true, startsOn: '2026-12-01', endsOn: null,
    days: [1, 2, 3, 4, 5], fromTime: '22:00', toTime: '06:00', state: 'running', sessions: 3, discounts: [{ currency: 'LKR', amount: 540 }],
};

function signedIn(routes: Record<string, Handler> = {}) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: ADMIN }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        'GET /networks': () => ({ body: { items: [{ id: 'n1', name: 'Plug EV', status: 'active' }], page: 1, pageSize: 100, total: 1 } }),
        'GET /pricing': () => ({ body: PRICING }),
        'GET /offers': () => ({ body: [OFFER] }),
        ...routes,
    });
}

describe('pricing texts', () => {
    it('says when an offer runs, and reads amounts', () => {
        expect(daysText([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
        expect(daysText([5, 1, 2, 3, 4])).toBe('Mon–Fri');
        expect(daysText([6, 7])).toBe('Sat, Sun');
        expect(timesText({ fromTime: '22:00', toTime: '06:00' })).toBe('22:00–06:00 (next day)');
        expect(timesText({ fromTime: null, toTime: null })).toBe('All day');
        expect(parseAmount('85,5')).toBe(85.5);
        expect(parseAmount('85.555')).toBeNull();
        expect(parseAmount('')).toBeNull();
    });
});

describe('the Prices & Offers page', () => {
    it('shows the network price, stations with their own, and the offers', async () => {
        signedIn();
        renderApp('/pricing');
        const prices = await screen.findByRole('table', { name: 'Prices' });
        const [, network, galle, kottawa] = within(prices).getAllByRole('row');
        expect(within(network!).getByText('LKR 85.00')).toBeInTheDocument();
        expect(within(galle!).getByText('LKR 70.50')).toBeInTheDocument();
        expect(within(galle!).getByText('Own price')).toBeInTheDocument();
        expect(within(kottawa!).getByText('LKR 85.00')).toBeInTheDocument();
        const offers = screen.getByRole('table', { name: 'Offers' });
        expect(within(offers).getByText('Mon–Fri, 22:00–06:00 (next day)')).toBeInTheDocument();
        expect(within(offers).getByText('Running now')).toBeInTheDocument();
        expect(within(offers).getByText('LKR 540.00 off')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Prices & Offers/ })).toBeInTheDocument();
    });

    it('sets a station\'s own price', async () => {
        let sent: unknown = null;
        signedIn({ 'PUT /pricing': (body) => { sent = body; return { body: PRICING }; } });
        const { user } = renderApp('/pricing');
        await user.click(await screen.findByRole('button', { name: 'Set own price: Kottawa' }));
        const dialog = await screen.findByRole('dialog', { name: 'Price at Kottawa' });
        const kwh = within(dialog).getByLabelText('Price per kWh (LKR)');
        await user.clear(kwh);
        await user.type(kwh, 'abc');
        await user.click(within(dialog).getByRole('button', { name: 'Save price' }));
        expect(within(dialog).getByText(/Enter an amount/)).toBeInTheDocument();
        expect(sent).toBeNull();
        await user.clear(kwh);
        await user.type(kwh, '60');
        expect(within(dialog).getByText(/20 kWh charge costs LKR 1,250.00/)).toBeInTheDocument();
        await user.click(within(dialog).getByRole('button', { name: 'Save price' }));
        expect(await screen.findByText('Price at Kottawa saved.')).toBeInTheDocument();
        expect(sent).toEqual({ networkId: 'n1', stationId: 's2', pricePerKwh: 60, startFee: 50 });
    });

    it('creates an offer, and ends one', async () => {
        let sent: unknown = null;
        let ended = false;
        signedIn({
            'POST /offers': (body) => { sent = body; return { status: 201, body: { ...OFFER, name: 'Weekend' } }; },
            'POST /offers/o1/end': () => { ended = true; return { body: { ...OFFER, state: 'ended' } }; },
        });
        const { user } = renderApp('/pricing');
        await user.click(await screen.findByRole('button', { name: /New offer/ }));
        const dialog = await screen.findByRole('dialog', { name: 'New offer' });
        await user.click(within(dialog).getByRole('button', { name: 'Create offer' }));
        expect(within(dialog).getByText('A whole number from 1 to 100')).toBeInTheDocument();
        expect(sent).toBeNull();
        await user.type(within(dialog).getByLabelText('Name'), 'Weekend');
        await user.type(within(dialog).getByLabelText('Discount (%)'), '15');
        for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) await user.click(within(dialog).getByRole('button', { name: d }));
        await user.click(within(dialog).getByRole('button', { name: 'Create offer' }));
        expect(await screen.findByText('Offer "Weekend" saved.')).toBeInTheDocument();
        expect(sent).toMatchObject({ networkId: 'n1', name: 'Weekend', percentOff: 15, requiresScan: true, days: [6, 7] });

        await user.click(screen.getByRole('button', { name: 'End offer: Night charging' }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'End offer' }));
        await waitFor(() => expect(ended).toBe(true));
    });
});

describe('the page behind a QR sticker', () => {
    const CONNECTOR: PublicConnector = {
        code: 'K7M3QX-1', station: 'Kottawa', address: 'High Level Road', charger: 'Bay 1', connectorNumber: 1, connectorType: 'CCS2', currentType: 'DC',
        maxPowerKw: 60, state: 'available', price: { currency: 'LKR', pricePerKwh: 85, startFee: 50 },
        offer: { name: 'Night charging', percentOff: 20, requiresScan: true, pricePerKwh: 68, startFee: 40, startsOn: '2026-12-01', endsOn: null, days: [1, 2, 3, 4, 5, 6, 7], fromTime: '22:00', toTime: '06:00' },
        held: null, otherOffers: [],
    };

    it('gives the discount to a driver who scans and taps, without signing in', async () => {
        const held = { name: 'Night charging', percentOff: 20, pricePerKwh: 68, startFee: 40, until: '2026-12-19T17:15:00Z' };
        const fetch = fakeApi({
            'GET /public/connectors/K7M3QX-1': () => ({ body: CONNECTOR }),
            'POST /public/connectors/K7M3QX-1/hold': () => ({ body: { ...CONNECTOR, held } }),
        });
        const { user } = renderApp('/c/K7M3QX-1');
        const button = await screen.findByRole('button', { name: 'Get 20% off' });
        expect(screen.getByText('LKR 85.00')).toBeInTheDocument(); // the normal price until they ask for it
        expect(screen.queryByText('LKR 68.00')).not.toBeInTheDocument();
        await user.click(button);
        expect(await screen.findByText('20% off is ready: Night charging')).toBeInTheDocument();
        expect(screen.getByText(/Start charging on this connector by/)).toBeInTheDocument();
        expect(screen.getByText('LKR 68.00')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Get 20% off' })).not.toBeInTheDocument();
        expect(fetch.mock.calls.every((c) => !(c[1]?.headers as Record<string, string>)?.Authorization)).toBe(true);
    });

    it('cannot be asked for while the connector is in use', async () => {
        fakeApi({ 'GET /public/connectors/K7M3QX-1': () => ({ body: { ...CONNECTOR, state: 'in_use' } }) });
        renderApp('/c/K7M3QX-1');
        expect(await screen.findByText(/once this connector is free/)).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('shows an offer for everyone with its price, and nothing to tap', async () => {
        const fetch = fakeApi({ 'GET /public/connectors/K7M3QX-1': () => ({ body: { ...CONNECTOR, offer: { ...CONNECTOR.offer, requiresScan: false } } }) });
        renderApp('/c/K7M3QX-1');
        expect(await screen.findByRole('heading', { name: 'Kottawa' })).toBeInTheDocument();
        expect(screen.getByText('20% off: Night charging')).toBeInTheDocument();
        expect(screen.getByText(/It runs until 06:00/)).toBeInTheDocument();
        expect(screen.getByText('LKR 68.00')).toBeInTheDocument();
        expect(screen.getByText('LKR 85.00')).toBeInTheDocument();
        expect(screen.getByText('Available')).toBeInTheDocument();
        expect(fetch.mock.calls.every((c) => !(c[1]?.headers as Record<string, string>)?.Authorization)).toBe(true);
    });

    it('says so when the code is unknown', async () => {
        fakeApi({ 'GET /public/connectors/nope-1': () => apiError(404, 'NOT_FOUND') });
        renderApp('/c/nope-1');
        expect(await screen.findByRole('heading', { name: 'Charger not found' })).toBeInTheDocument();
    });
});
