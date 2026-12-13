import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus, Wrench } from 'lucide-react';
import { api, describeError } from '../../api/client';
import type { TicketPage } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button } from '../../components/ui';
import { useLiveRefresh } from '../../live/LiveProvider';
import { NewTicketDialog } from './TicketDialogs';
import { TicketsTable } from './TicketsPage';

const SHOWN = 5;
const FALLBACK_REFRESH_MS = 30000;

/** A charger's maintenance tickets, open ones first, on its page. */
export function ChargerTicketsSection({ evseId, stationId, where }: { evseId: string; stationId: string; where: string }) {
    const { can } = useAuth();
    const navigate = useNavigate();
    const [data, setData] = useState<TicketPage | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [raising, setRaising] = useState(false);

    const load = useCallback(async () => {
        try {
            setData(await api.tickets({ evseId, pageSize: SHOWN }));
            setError(null);
        } catch (err) {
            setError(describeError(err));
        }
    }, [evseId]);

    useEffect(() => {
        void load();
    }, [load]);
    useLiveRefresh((c) => c.kind === 'ticket' && c.evseId === evseId, () => void load(), { fallbackMs: FALLBACK_REFRESH_MS });

    return (
        <section className="widget" aria-labelledby="charger-tickets">
            <div className="widget-head">
                <h2 className="widget-title" id="charger-tickets">
                    <Wrench size={20} aria-hidden /> Maintenance tickets
                </h2>
                {can('ticket.manage') && (
                    <Button variant="secondary" onClick={() => setRaising(true)}>
                        <Plus size={18} aria-hidden /> Raise ticket
                    </Button>
                )}
            </div>
            {error && <Alert kind="error">{error}</Alert>}
            {data && (
                <div className="table-wrap">
                    <TicketsTable tickets={data.items} showStation={false} label="Charger tickets" />
                    {data.items.length === 0 && <div className="empty">No tickets for this charger.</div>}
                </div>
            )}
            {data && data.total > data.items.length && (
                <p className="small" style={{ marginTop: 10 }}>
                    <Link to={`/tickets?view=all&station=${stationId}`}>See all tickets of this station</Link>
                </p>
            )}
            {raising && (
                <NewTicketDialog
                    draft={{ stationId, evseId, where }}
                    onClose={() => setRaising(false)}
                    onCreated={(t) => navigate(`/tickets/${t.id}`)}
                />
            )}
        </section>
    );
}
