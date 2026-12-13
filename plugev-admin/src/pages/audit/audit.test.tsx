import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AuditRecord, Me } from '../../api/types';
import { fakeApi, ME, tokens, type Handler } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';
import { dayRange, detailsSummary, resourceLink } from './auditText';

const SUPER: Me = { ...ME, permissions: ['user.read', 'audit.read', 'station.read'] };
const STATION_ADMIN: Me = {
    ...ME,
    roles: [{ assignmentId: 'x', role: 'STATION_ADMIN', networkId: null, stationId: 's1', effectiveFrom: '2026-11-01T00:00:00Z' }],
    permissions: ['station.read', 'evse.read', 'session.read'],
};

const record = (id: string, over: Partial<AuditRecord> = {}): AuditRecord => ({
    id, occurredAt: '2026-12-13T08:30:00Z', actorUserId: 'u2', actorRoles: ['NETWORK_ADMIN'],
    actor: { fullName: 'Nimal Perera', email: 'nimal@plugev.test' },
    networkId: 'n1', networkName: 'Plug EV Colombo', stationId: 's1', stationName: 'Kottawa',
    action: 'evse.status_change', resourceType: 'evse', resourceId: 'e1', resourceName: 'Bay 1', outcome: 'success',
    correlationId: 'corr-1', ip: '10.0.0.5', details: { changes: { status: { from: 'active', to: 'disabled' } } }, ...over,
});

function signedIn(routes: Record<string, Handler> = {}, me: Me = SUPER) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: me }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        ...routes,
    });
}

describe('audit texts', () => {
    it('sums up what changed in plain words', () => {
        expect(detailsSummary({ action: 'evse.status_change', details: { changes: { status: { from: 'active', to: 'disabled' } } } })).toBe('status: active → disabled');
        expect(detailsSummary({ action: 'role.assign', details: { role: 'STATION_ADMIN', assignmentId: 'a1' } })).toBe('role: Station Admin');
        expect(detailsSummary({ action: 'evse.command', details: { commandId: 'c1', command: 'RemoteStartTransaction', connectorNumber: 1, payload: {} } }))
            .toBe('Remote Start Transaction · connector 1');
        expect(detailsSummary({ action: 'user.status_change', details: { from: 'active', to: 'suspended', reason: 'Left the company' } }))
            .toBe('active → suspended; reason: Left the company');
        const exported = detailsSummary({ action: 'report.export', details: {
            from: new Date(2026, 11, 1).toISOString(), to: new Date(2026, 11, 14).toISOString(), groupBy: 'station', status: null, rows: 2, truncated: false,
        } });
        expect(exported).toMatch(/^Dec 1, 2026 – Dec 13, 2026 · per station · 2 rows$|1 Dec 2026 – 13 Dec 2026 · per station · 2 rows/);
        expect(resourceLink({ resourceType: 'connector', resourceId: 'c9', details: { evseId: 'e1' } })).toBe('/stations/chargers/e1');
        expect(resourceLink({ resourceType: 'role', resourceId: 'NETWORK_ADMIN', details: {} })).toBeNull();
    });

    it('turns local days into a time range that includes the whole last day', () => {
        const r = dayRange('2026-12-01', '2026-12-13');
        expect(new Date(r.from!).getDate()).toBe(1);
        expect(new Date(r.to!).getTime() - new Date(`2026-12-13T00:00:00`).getTime()).toBe(86_400_000);
        expect(dayRange('', '')).toEqual({});
    });
});

describe('the Audit Log page', () => {
    it('lists who did what, where and with what outcome; the menu has it', async () => {
        signedIn({
            'GET /audit-logs': () => ({
                body: {
                    items: [
                        record('a1'),
                        record('a2', { actor: null, actorUserId: null, actorRoles: [], action: 'user.locked', resourceType: 'user', resourceId: 'u3',
                            resourceName: 'Kamal', networkId: null, networkName: null, stationId: null, stationName: null, outcome: 'failure',
                            details: { failedAttempts: 5 } }),
                    ],
                    page: 1, pageSize: 25, total: 2,
                },
            }),
        });
        const { user } = renderApp('/audit');

        await screen.findByText('Nimal Perera');
        const table = screen.getByRole('table', { name: 'Audit log' });
        const [first, second] = within(table).getAllByRole('row').slice(1);
        expect(within(first).getByText('Nimal Perera')).toBeInTheDocument();
        expect(within(first).getByText(/nimal@plugev.test · Network Admin/)).toBeInTheDocument();
        expect(within(first).getByText('Enabled or disabled a charger')).toBeInTheDocument();
        expect(within(first).getByRole('link', { name: 'Bay 1' })).toHaveAttribute('href', '/stations/chargers/e1');
        expect(within(first).getByText('status: active → disabled')).toBeInTheDocument();
        expect(within(first).getByText('Kottawa')).toBeInTheDocument();
        expect(within(first).getByText('Done')).toBeInTheDocument();
        await user.click(within(first).getByText('More'));
        expect(within(first).getByText('corr-1')).toBeVisible();

        expect(within(second).getByText('System')).toBeInTheDocument();
        expect(within(second).getByText('Account locked after failed sign-ins')).toBeInTheDocument();
        expect(within(second).getByText('Platform')).toBeInTheDocument();
        expect(within(second).getByText('Failed')).toBeInTheDocument();

        expect(screen.getByRole('link', { name: /Audit Log/ })).toHaveAttribute('href', '/audit');
    });

    it('filters by who, what, outcome and days', async () => {
        const asked: URLSearchParams[] = [];
        signedIn({
            'GET /audit-logs': (_b, _i, url) => {
                asked.push(url.searchParams);
                return { body: { items: [], page: 1, pageSize: 25, total: 0 } };
            },
        });
        const { user } = renderApp('/audit');
        expect(await screen.findByText('Nothing recorded yet.')).toBeInTheDocument();

        await user.selectOptions(screen.getByRole('combobox', { name: 'What' }), 'evse');
        await user.selectOptions(screen.getByRole('combobox', { name: 'Outcome' }), 'denied');
        await user.type(screen.getByRole('searchbox', { name: 'Who' }), 'nimal');
        await waitFor(() => expect(asked.at(-1)?.get('actor')).toBe('nimal'));
        const last = asked.at(-1)!;
        expect(last.get('area')).toBe('evse');
        expect(last.get('outcome')).toBe('denied');
        expect(await screen.findByText('Nothing matches these filters.')).toBeInTheDocument();

        await user.type(screen.getByLabelText('From'), '2026-12-01');
        await waitFor(() => expect(asked.at(-1)?.get('from')).toBe(new Date('2026-12-01T00:00:00').toISOString()));

        await user.click(screen.getByRole('button', { name: 'Clear' }));
        await waitFor(() => expect([...asked.at(-1)!.keys()].sort()).toEqual(['page', 'pageSize']));
    });

    it('is not offered to Station Admins', async () => {
        signedIn({}, STATION_ADMIN);
        renderApp('/audit');
        expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: /Audit Log/ })).not.toBeInTheDocument();
    });
});
