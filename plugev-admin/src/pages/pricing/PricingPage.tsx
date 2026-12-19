import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { CircleDollarSign, Plus, Tag } from 'lucide-react';
import { api, describeError } from '../../api/client';
import type { Network, Offer, Pricing, StationPricing } from '../../api/types';
import { ConfirmDialog } from '../../components/dialogs';
import { Alert, Button, SelectField } from '../../components/ui';
import { formatDate } from '../format';
import { OfferDialog, PriceDialog } from './PricingDialogs';
import { datesText, daysText, formatMoney, timesText } from './pricingText';

const STATES: Record<Offer['state'], { label: string; badge: string }> = {
    running: { label: 'Running now', badge: 'badge badge-dot badge-success' },
    waiting: { label: 'Not now', badge: 'badge badge-dot badge-info' },
    ended: { label: 'Ended', badge: 'badge badge-dot badge-neutral' },
};

type Dialog =
    | { kind: 'price'; station: StationPricing | null }
    | { kind: 'removePrice'; station: StationPricing }
    | { kind: 'offer'; offer: Offer | null }
    | { kind: 'endOffer'; offer: Offer };

/** What charging costs, and the offers drivers see when they scan a charger's QR sticker (FR TAR 001). */
export function PricingPage() {
    const [params, setParams] = useSearchParams();
    const [networks, setNetworks] = useState<Network[] | null>(null);
    const [pricing, setPricing] = useState<Pricing | null>(null);
    const [offers, setOffers] = useState<Offer[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const asked = params.get('network');
    const network = networks?.find((n) => n.id === asked) ?? networks?.[0];
    const networkId = network?.id;

    useEffect(() => {
        api.listNetworks().then((p) => setNetworks(p.items.filter((n) => n.status !== 'archived')), (err) => setError(describeError(err)));
    }, []);

    const load = useCallback(async () => {
        if (!networkId) return;
        setError(null);
        try {
            const [p, o] = await Promise.all([api.pricing(networkId), api.offers(networkId)]);
            setPricing(p);
            setOffers(o);
        } catch (err) {
            setError(describeError(err));
        }
    }, [networkId]);

    useEffect(() => {
        setPricing(null);
        setOffers(null);
        void load();
    }, [load]);

    const close = () => setDialog(null);
    const savedPrice = (p: Pricing, message: string) => {
        setPricing(p);
        setNotice(message);
        close();
    };
    const savedOffer = (message: string) => {
        setNotice(message);
        close();
        void load();
    };
    const noPrice = pricing && !pricing.price && !pricing.stations.some((s) => s.price);

    return (
        <>
            <div className="page-title">
                <h1>Prices &amp; Offers</h1>
                <p>What charging costs, and the offers drivers see when they scan a charger's QR sticker</p>
            </div>

            {networks && networks.length > 1 && (
                <div className="toolbar">
                    <div className="narrow">
                        <SelectField
                            label="Network"
                            value={networkId ?? ''}
                            onChange={(v) => {
                                setNotice(null);
                                setParams({ network: v }, { replace: true });
                            }}
                            options={networks.map((n) => ({ value: n.id, label: n.name }))}
                        />
                    </div>
                </div>
            )}

            {notice && <Alert kind="success">{notice}</Alert>}
            {error && (
                <Alert kind="error">
                    {error}{' '}
                    <Button variant="link" onClick={() => void load()}>
                        Try again
                    </Button>
                </Alert>
            )}
            {networks?.length === 0 && <Alert kind="info">Create a charging network first; prices are set per network.</Alert>}
            {!error && (!networks || (networkId && (!pricing || !offers))) && <span className="spinner" aria-label="Loading" style={{ display: 'inline-block' }} />}

            {pricing && (
                <section className="widget" aria-labelledby="prices-title">
                    <div className="widget-head">
                        <h2 className="widget-title" id="prices-title">
                            <CircleDollarSign size={20} aria-hidden /> Prices
                        </h2>
                        <Button variant="secondary" onClick={() => setDialog({ kind: 'price', station: null })}>
                            {pricing.price ? 'Change network price' : 'Set network price'}
                        </Button>
                    </div>
                    <p className="muted small">For information only: sessions show what they cost, but drivers are not charged yet.</p>
                    <div className="table-wrap">
                        <table className="table" aria-label="Prices">
                            <thead>
                                <tr>
                                    <th>Where</th>
                                    <th className="num">Per kWh</th>
                                    <th className="num">Start fee</th>
                                    <th>Set</th>
                                    <th className="num">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr>
                                    <td>
                                        <strong>Whole network</strong>
                                    </td>
                                    <td className="num nowrap">{pricing.price ? formatMoney(pricing.price.pricePerKwh, pricing.price.currency) : <span className="muted">Not set</span>}</td>
                                    <td className="num nowrap">{pricing.price ? formatMoney(pricing.price.startFee, pricing.price.currency) : '—'}</td>
                                    <td>{pricing.price ? `${formatDate(pricing.price.since)}${pricing.price.setBy ? ` by ${pricing.price.setBy}` : ''}` : '—'}</td>
                                    <td />
                                </tr>
                                {pricing.stations.map((s) => {
                                    const p = s.price ?? pricing.price;
                                    return (
                                        <tr key={s.id}>
                                            <td>
                                                {s.name}
                                                <div className="muted small">{s.price ? 'Own price' : 'Network price'}</div>
                                            </td>
                                            <td className={`num nowrap${s.price ? '' : ' muted'}`}>{p ? formatMoney(p.pricePerKwh, p.currency) : '—'}</td>
                                            <td className={`num nowrap${s.price ? '' : ' muted'}`}>{p ? formatMoney(p.startFee, p.currency) : '—'}</td>
                                            <td>{s.price ? `${formatDate(s.price.since)}${s.price.setBy ? ` by ${s.price.setBy}` : ''}` : '—'}</td>
                                            <td className="num nowrap">
                                                <Button variant="link" aria-label={`${s.price ? 'Change' : 'Set own'} price: ${s.name}`} onClick={() => setDialog({ kind: 'price', station: s })}>
                                                    {s.price ? 'Change' : 'Set own price'}
                                                </Button>
                                                {s.price && (
                                                    <>
                                                        {' · '}
                                                        <Button variant="link" aria-label={`Use network price: ${s.name}`} onClick={() => setDialog({ kind: 'removePrice', station: s })}>
                                                            Use network price
                                                        </Button>
                                                    </>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {pricing && offers && (
                <section className="widget" aria-labelledby="offers-title">
                    <div className="widget-head">
                        <h2 className="widget-title" id="offers-title">
                            <Tag size={20} aria-hidden /> Offers
                        </h2>
                        <Button onClick={() => setDialog({ kind: 'offer', offer: null })}>
                            <Plus size={18} aria-hidden /> New offer
                        </Button>
                    </div>
                    <p className="muted small">
                        Drivers scan the charger's QR sticker, tap the offer, and get the discount if they start charging there within 15 minutes. If several offers run at once, the biggest discount counts.
                    </p>
                    {noPrice && <Alert kind="warning">Set a price first: an offer has nothing to take a discount off until then.</Alert>}
                    <div className="table-wrap">
                        <table className="table" aria-label="Offers">
                            <thead>
                                <tr>
                                    <th>Offer</th>
                                    <th className="num">Discount</th>
                                    <th>Where</th>
                                    <th>When</th>
                                    <th>Status</th>
                                    <th className="num">Used</th>
                                    <th className="num">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {offers.map((o) => (
                                    <tr key={o.id}>
                                        <td>
                                            <strong>{o.name}</strong>
                                            <div className="muted small">{o.requiresScan ? 'Scan to get it' : 'For everyone'}</div>
                                        </td>
                                        <td className="num">{o.percentOff}%</td>
                                        <td>{o.stationName ?? 'Every station'}</td>
                                        <td>
                                            {daysText(o.days)}, {timesText(o)}
                                            <div className="muted small">{datesText(o)}</div>
                                        </td>
                                        <td>
                                            <span className={STATES[o.state].badge}>{STATES[o.state].label}</span>
                                        </td>
                                        <td className="num nowrap">
                                            {o.sessions} {o.sessions === 1 ? 'session' : 'sessions'}
                                            {o.discounts.map((d) => (
                                                <div key={d.currency} className="muted small">
                                                    {formatMoney(d.amount, d.currency)} off
                                                </div>
                                            ))}
                                        </td>
                                        <td className="num nowrap">
                                            {o.state !== 'ended' && (
                                                <>
                                                    <Button variant="link" aria-label={`Edit offer: ${o.name}`} onClick={() => setDialog({ kind: 'offer', offer: o })}>
                                                        Edit
                                                    </Button>
                                                    {' · '}
                                                    <Button variant="link" aria-label={`End offer: ${o.name}`} onClick={() => setDialog({ kind: 'endOffer', offer: o })}>
                                                        End
                                                    </Button>
                                                </>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {offers.length === 0 && <div className="empty">No offers yet.</div>}
                    </div>
                </section>
            )}

            {pricing && dialog?.kind === 'price' && (
                <PriceDialog pricing={pricing} station={dialog.station} onClose={close} onSaved={(p) => savedPrice(p, dialog.station ? `Price at ${dialog.station.name} saved.` : 'Network price saved.')} />
            )}
            {pricing && dialog?.kind === 'removePrice' && (
                <ConfirmDialog
                    title={`Use network price: ${dialog.station.name}`}
                    explain="The station's own price is removed. Sessions that start from now on cost the network's price."
                    confirm="Use network price"
                    danger={false}
                    onClose={close}
                    onConfirm={async () => savedPrice(await api.removeStationPrice(pricing.networkId, dialog.station.id), `${dialog.station.name} uses the network price.`)}
                />
            )}
            {pricing && dialog?.kind === 'offer' && (
                <OfferDialog pricing={pricing} offer={dialog.offer} onClose={close} onSaved={(o) => savedOffer(`Offer "${o.name}" saved.`)} />
            )}
            {dialog?.kind === 'endOffer' && (
                <ConfirmDialog
                    title={`End offer: ${dialog.offer.name}`}
                    explain="Drivers can no longer get it. Sessions that already have it keep it, and so do drivers who scanned in the last 15 minutes. An ended offer cannot be started again."
                    confirm="End offer"
                    onClose={close}
                    onConfirm={async () => {
                        await api.endOffer(dialog.offer.id);
                        savedOffer(`Offer "${dialog.offer.name}" ended.`);
                    }}
                />
            )}
        </>
    );
}
