import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Me, Ticket, TicketDetail } from '../../api/types';
import { fakeApi, ME, tokens, type Handler } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';
import { eventText } from './ticketText';

const ADMIN: Me = { ...ME, permissions: ['station.read', 'evse.read', 'session.read', 'ticket.read', 'ticket.manage'] };
const KAMAL = { id: 'u2', fullName: 'Kamal Silva', email: 'kamal@plugev.test' };
const ADA = { id: 'u1', fullName: 'Ada Lovelace', email: 'ada@plugev.test' };

const ticket = (id: string, over: Partial<Ticket> = {}): Ticket => ({
    id, number: 12, networkId: 'n1', networkName: 'Plug EV Colombo', stationId: 's1', stationName: 'Kottawa', evseId: 'e1',
    chargerName: 'Bay 1', chargerId: 'k1', connectorNumber: 2, outage: null, category: 'fault', priority: 'high', status: 'open',
    title: 'Connector 2 ground fault', description: 'Trips on every start', assignee: KAMAL, createdBy: ADA,
    createdAt: '2026-12-13T08:00:00Z', updatedAt: '2026-12-13T08:00:00Z', closedAt: null, closedBy: null, resolution: null, ...over,
});

const detail = (over: Partial<TicketDetail> = {}): TicketDetail => ({
    ...ticket('t1'),
    canManage: true,
    events: [
        { id: 'v1', at: '2026-12-13T08:00:00Z', kind: 'created', user: ADA, body: null, data: {} },
        { id: 'v2', at: '2026-12-13T08:00:01Z', kind: 'assigned', user: ADA, body: null, data: { from: null, to: KAMAL } },
        { id: 'v3', at: '2026-12-13T09:00:00Z', kind: 'comment', user: KAMAL, body: 'Ordered a new contactor', data: {} },
    ],
    ...over,
});

function signedIn(routes: Record<string, Handler> = {}, me: Me = ADMIN) {
    localStorage.setItem('plugev.refreshToken', 'refresh-0');
    return fakeApi({
        'POST /auth/refresh': () => ({ body: tokens(1) }),
        'GET /users/me': () => ({ body: me }),
        'GET /users/me/mfa': () => ({ body: { enabled: true, required: true, recoveryCodesLeft: 8 } }),
        'GET /stations': () => ({ body: { items: [{ id: 's1', networkId: 'n1', name: 'Kottawa', status: 'active' }], page: 1, pageSize: 100, total: 1 } }),
        'GET /tickets/assignees': () => ({ body: [ADA, KAMAL] }),
        ...routes,
    });
}

describe('ticket texts', () => {
    it('tells the timeline in words', () => {
        expect(eventText({ kind: 'assigned', data: { from: null, to: KAMAL } })).toBe('assigned it to Kamal Silva');
        expect(eventText({ kind: 'assigned', data: { from: KAMAL, to: null } })).toBe('unassigned Kamal Silva');
        expect(eventText({ kind: 'priority', data: { from: 'normal', to: 'urgent' } })).toBe('changed the priority from Normal to Urgent');
        expect(eventText({ kind: 'status', data: { from: 'open', to: 'in_progress' } })).toBe('moved it to In progress');
        expect(eventText({ kind: 'status', data: { from: 'closed', to: 'open' } })).toBe('reopened the ticket');
        expect(eventText({ kind: 'edited', data: { changes: { title: { from: 'a', to: 'b' }, description: true } } }))
            .toBe('changed the title from "a" to "b", the description');
    });
});

describe('the Maintenance page', () => {
    it('lists open tickets, most urgent first, with counts; the menu has it', async () => {
        const fetch = signedIn({
            'GET /tickets': () => ({
                body: {
                    items: [ticket('t1'), ticket('t2', { number: 13, title: 'Monthly check', priority: 'low', status: 'in_progress', assignee: null })],
                    page: 1, pageSize: 25, total: 2, counts: { open: 1, inProgress: 1, closed: 4, mine: 0 },
                },
            }),
        });
        const { user } = renderApp('/tickets');

        await screen.findByText('Connector 2 ground fault');
        const table = screen.getByRole('table', { name: 'Tickets' });
        const [, first, second] = within(table).getAllByRole('row');
        expect(within(first!).getByRole('link', { name: /T-12 Connector 2 ground fault/ })).toHaveAttribute('href', '/tickets/t1');
        expect(within(first!).getByText('Kottawa · Bay 1, connector 2')).toBeInTheDocument();
        expect(within(first!).getByText('High')).toBeInTheDocument();
        expect(within(first!).getByText('Kamal Silva')).toBeInTheDocument();
        expect(within(second!).getByText('In progress')).toBeInTheDocument();
        expect(within(second!).getByText('Nobody yet')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /Open\s*2/ })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('link', { name: /Maintenance/ })).toBeInTheDocument();

        await user.click(screen.getByRole('tab', { name: /Assigned to me/ }));
        await waitFor(() => expect(fetch.mock.calls.some((c) => String(c[0]).includes('assignee=me') && String(c[0]).includes('status=active'))).toBe(true));
    });

    it('raises a ticket and opens it', async () => {
        let sent: unknown = null;
        signedIn({
            'GET /tickets': () => ({ body: { items: [], page: 1, pageSize: 25, total: 0, counts: { open: 0, inProgress: 0, closed: 0, mine: 0 } } }),
            'GET /evses': () => ({ body: { items: [], page: 1, pageSize: 100, total: 0 } }),
            'POST /tickets': (body) => {
                sent = body;
                return { status: 201, body: detail() };
            },
            'GET /tickets/t1': () => ({ body: detail() }),
        });
        const { user } = renderApp('/tickets');
        await screen.findByText('No open tickets.');

        await user.click(screen.getByRole('button', { name: /Raise ticket/ }));
        const dialog = await screen.findByRole('dialog', { name: 'Raise a maintenance ticket' });
        await user.click(within(dialog).getByRole('button', { name: 'Raise ticket' }));
        expect(within(dialog).getByText('Choose the station')).toBeInTheDocument();
        expect(sent).toBeNull();

        await user.selectOptions(within(dialog).getByLabelText('Station'), 's1');
        await user.type(within(dialog).getByLabelText('Title'), 'Screen broken');
        await user.selectOptions(within(dialog).getByLabelText('Priority'), 'urgent');
        await waitFor(() => expect(within(dialog).getByRole('option', { name: /Kamal Silva/ })).toBeInTheDocument());
        await user.selectOptions(within(dialog).getByLabelText('Assign to'), 'u2');
        await user.click(within(dialog).getByRole('button', { name: 'Raise ticket' }));

        await screen.findByRole('heading', { name: /T-12 Connector 2 ground fault/ });
        expect(sent).toEqual({ stationId: 's1', category: 'fault', priority: 'urgent', title: 'Screen broken', assigneeId: 'u2' });
    });
});

describe('a ticket', () => {
    it('shows its details and timeline; work starts, a comment is added, and closing asks what was done', async () => {
        const updates: unknown[] = [];
        let comment: unknown = null;
        signedIn({
            'GET /tickets/t1': () => ({ body: detail() }),
            'PATCH /tickets/t1': (body) => {
                updates.push(body);
                const b = body as { status?: string; resolution?: string };
                return { body: detail({ status: (b.status as TicketDetail['status']) ?? 'open', resolution: b.resolution ?? null, closedAt: b.status === 'closed' ? '2026-12-13T10:00:00Z' : null, closedBy: b.status === 'closed' ? ADA : null }) };
            },
            'POST /tickets/t1/comments': (body) => {
                comment = body;
                return { status: 201, body: detail() };
            },
        });
        const { user } = renderApp('/tickets/t1');

        await screen.findByRole('heading', { name: /T-12 Connector 2 ground fault/ });
        expect(screen.getByText('Trips on every start')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Bay 1, connector 2' })).toHaveAttribute('href', '/stations/chargers/e1');
        const timeline = screen.getByRole('list', { name: 'Timeline' });
        expect(within(timeline).getByText('assigned it to Kamal Silva')).toBeInTheDocument();
        expect(within(timeline).getByText('Ordered a new contactor')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /Start work/ }));
        await waitFor(() => expect(updates).toEqual([{ status: 'in_progress' }]));

        await user.type(screen.getByLabelText('Add a comment'), 'Technician on site');
        await user.click(screen.getByRole('button', { name: 'Comment' }));
        await waitFor(() => expect(comment).toEqual({ body: 'Technician on site' }));

        await user.click(screen.getByRole('button', { name: /Close ticket/ }));
        const dialog = await screen.findByRole('dialog', { name: 'Close T-12' });
        expect(within(dialog).getByRole('button', { name: 'Close ticket' })).toBeDisabled();
        await user.type(within(dialog).getByLabelText('What was done'), 'Replaced the contactor');
        await user.click(within(dialog).getByRole('button', { name: 'Close ticket' }));
        await waitFor(() => expect(updates.at(-1)).toEqual({ status: 'closed', resolution: 'Replaced the contactor' }));
        expect(await screen.findByRole('button', { name: /Reopen/ })).toBeInTheDocument();
        expect(screen.getByText('Replaced the contactor')).toBeInTheDocument();
    });

    it('is read-only for someone who may only view tickets', async () => {
        signedIn({ 'GET /tickets/t1': () => ({ body: detail({ canManage: false }) }) }, { ...ADMIN, permissions: ['station.read', 'ticket.read'] });
        renderApp('/tickets/t1');
        await screen.findByRole('heading', { name: /T-12/ });
        expect(screen.queryByRole('button', { name: /Close ticket/ })).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
        expect(within(screen.getByRole('region', { name: 'Progress' })).getByText('Kamal Silva')).toBeInTheDocument();
    });
});
