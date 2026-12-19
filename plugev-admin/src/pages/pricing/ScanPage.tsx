import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { CircleCheck, MapPin, Tag } from 'lucide-react';
import { api, ApiError, describeError } from '../../api/client';
import type { PublicConnector } from '../../api/types';
import logo from '../../assets/logo-color.png';
import { useSubmit } from '../../components/dialogs';
import { Alert, Button } from '../../components/ui';
import { CONNECTOR_LABELS, formatKw } from '../stations/equipment';
import '../../styles/auth.css';
import { datesText, daysText, formatMoney, timesText } from './pricingText';

const REFRESH_MS = 30000;
const STATES: Record<PublicConnector['state'], { label: string; badge: string }> = {
    available: { label: 'Available', badge: 'badge badge-dot badge-success' },
    in_use: { label: 'In use', badge: 'badge badge-dot badge-info' },
    unavailable: { label: 'Not available right now', badge: 'badge badge-dot badge-warning' },
};

/** What a driver's phone opens from a connector's QR sticker: the price, and the offer they get by scanning. No sign-in. */
export function ScanPage() {
    const { code = '' } = useParams();
    const [data, setData] = useState<PublicConnector | null>(null);
    const [problem, setProblem] = useState<'unknown' | string | null>(null);

    const load = useCallback(async () => {
        try {
            setData(await api.publicConnector(code));
            setProblem(null);
        } catch (err) {
            setProblem(err instanceof ApiError && err.status === 404 ? 'unknown' : describeError(err));
        }
    }, [code]);

    useEffect(() => {
        void load();
        const timer = setInterval(() => void load(), REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    return (
        <main className="auth-page">
            <div className="auth-card">
                <div className="auth-logo">
                    <img src={logo} alt="PLUG EV" />
                </div>
                <section className="auth-panel scan" aria-labelledby="scan-title">
                    {data && problem !== 'unknown' ? (
                        <Connector c={data} onChange={setData} />
                    ) : problem ? (
                        <>
                            <h1 id="scan-title">{problem === 'unknown' ? 'Charger not found' : 'Something went wrong'}</h1>
                            <p className="muted">
                                {problem === 'unknown' ? `The code ${code.toUpperCase()} does not belong to a PLUG EV charger. Check the code under the QR sticker.` : problem}
                            </p>
                            {problem !== 'unknown' && <Button onClick={() => void load()}>Try again</Button>}
                        </>
                    ) : (
                        <span className="spinner" aria-label="Loading" />
                    )}
                </section>
            </div>
        </main>
    );
}

function Connector({ c, onChange }: { c: PublicConnector; onChange: (c: PublicConnector) => void }) {
    const { price, offer, held } = c;
    const { busy, error, run } = useSubmit(async () => onChange(await api.holdOffer(c.code)));
    // what the next session here costs as things stand
    const reduced = held ?? (offer && !offer.requiresScan ? offer : null);
    return (
        <>
            <h1 id="scan-title">{c.station}</h1>
            {c.address && (
                <p className="muted">
                    <MapPin size={14} aria-hidden /> {c.address}
                </p>
            )}
            <p>
                {c.charger ? `${c.charger}, connector` : 'Connector'} {c.connectorNumber} · {CONNECTOR_LABELS[c.connectorType]} · {formatKw(c.maxPowerKw)}
            </p>
            <p>
                <span className={STATES[c.state].badge}>{STATES[c.state].label}</span>
            </p>

            {held ? (
                <div className="scan-offer" role="status">
                    <CircleCheck size={20} aria-hidden />
                    <div>
                        <strong>
                            {held.percentOff}% off is ready: {held.name}
                        </strong>
                        <div>Start charging on this connector by {new Date(held.until).toLocaleTimeString(undefined, { timeStyle: 'short' })}.</div>
                    </div>
                </div>
            ) : (
                offer && (
                    <div className="scan-offer">
                        <Tag size={20} aria-hidden />
                        <div>
                            <strong>
                                {offer.percentOff}% off: {offer.name}
                            </strong>
                            {!offer.requiresScan ? (
                                <div>Start charging now to get it.{offer.toTime && ` It runs until ${offer.toTime}.`}</div>
                            ) : c.state === 'available' ? (
                                <>
                                    <div>Tap the button before you start charging.</div>
                                    <Button loading={busy} onClick={() => void run()}>
                                        Get {offer.percentOff}% off
                                    </Button>
                                </>
                            ) : (
                                <div>You can get it here once this connector is free.</div>
                            )}
                        </div>
                    </div>
                )
            )}
            {error && <Alert kind="error">{error}</Alert>}

            {price ? (
                <dl className="scan-price" aria-label="Price">
                    <dt>Energy, per kWh</dt>
                    <dd>
                        {reduced && <s>{formatMoney(price.pricePerKwh, price.currency)}</s>} <strong>{formatMoney(reduced?.pricePerKwh ?? price.pricePerKwh, price.currency)}</strong>
                    </dd>
                    {price.startFee > 0 && (
                        <>
                            <dt>Start fee</dt>
                            <dd>
                                {reduced && <s>{formatMoney(price.startFee, price.currency)}</s>} <strong>{formatMoney(reduced?.startFee ?? price.startFee, price.currency)}</strong>
                            </dd>
                        </>
                    )}
                </dl>
            ) : (
                <p className="muted">No price has been set for this station yet.</p>
            )}

            {c.otherOffers.length > 0 && (
                <>
                    <h2>{offer ? 'Other offers here' : 'Offers here'}</h2>
                    <ul className="scan-others">
                        {c.otherOffers.map((o, i) => (
                            <li key={i}>
                                <strong>
                                    {o.percentOff}% off: {o.name}
                                </strong>
                                <div className="muted small">
                                    {daysText(o.days)}, {timesText(o)} · {datesText(o)}
                                </div>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            <p className="muted small">Code {c.code}</p>
        </>
    );
}
