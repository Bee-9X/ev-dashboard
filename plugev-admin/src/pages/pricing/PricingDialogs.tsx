import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Offer, Pricing, StationPricing } from '../../api/types';
import { useSubmit } from '../../components/dialogs';
import { Alert, Button, Modal, SelectField, TextField } from '../../components/ui';
import { isoDay } from '../reports/reportText';
import { DAYS, formatMoney, parseAmount } from './pricingText';

/** The price of the whole network, or of one station. Applies to sessions that start from now on. */
export function PriceDialog({ pricing, station, onClose, onSaved }: {
    pricing: Pricing;
    station: StationPricing | null;
    onClose: () => void;
    onSaved: (p: Pricing) => void;
}) {
    const current = station ? (station.price ?? pricing.price) : pricing.price;
    const [perKwh, setPerKwh] = useState(current ? String(current.pricePerKwh) : '');
    const [startFee, setStartFee] = useState(current ? String(current.startFee) : '0');
    const [tried, setTried] = useState(false);
    const kwh = parseAmount(perKwh);
    const fee = parseAmount(startFee);
    const { busy, error, run } = useSubmit(async () => {
        onSaved(await api.setPrice({ networkId: pricing.networkId, stationId: station?.id, pricePerKwh: kwh!, startFee: fee! }));
    });
    const wrong = 'Enter an amount, e.g. 85 or 85.50';
    return (
        <Modal title={station ? `Price at ${station.name}` : 'Network price'} onClose={onClose} busy={busy}>
            <form
                onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    setTried(true);
                    if (kwh !== null && fee !== null) void run();
                }}
                noValidate
            >
                <p className="muted">Applies to sessions that start from now on. Sessions already charging keep their price.</p>
                {error && <Alert kind="error">{error}</Alert>}
                <TextField label={`Price per kWh (${pricing.currency})`} value={perKwh} onChange={setPerKwh} inputMode="decimal" error={tried && kwh === null ? wrong : null} required autoFocus />
                <TextField label={`Start fee per session (${pricing.currency})`} value={startFee} onChange={setStartFee} inputMode="decimal" error={tried && fee === null ? wrong : null} hint="0 for no start fee" required />
                {kwh !== null && fee !== null && (
                    <p className="muted small">Example: a 20 kWh charge costs {formatMoney(Math.round((20 * kwh + fee) * 100) / 100, pricing.currency)}.</p>
                )}
                <div className="modal-actions">
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={busy}>
                        Save price
                    </Button>
                </div>
            </form>
        </Modal>
    );
}

/** Create an offer, or change one that has not ended. */
export function OfferDialog({ pricing, offer, onClose, onSaved }: { pricing: Pricing; offer: Offer | null; onClose: () => void; onSaved: (o: Offer) => void }) {
    const [name, setName] = useState(offer?.name ?? '');
    const [percent, setPercent] = useState(offer ? String(offer.percentOff) : '');
    const [stationId, setStationId] = useState(offer?.stationId ?? '');
    const [startsOn, setStartsOn] = useState(offer?.startsOn ?? isoDay(new Date()));
    const [endsOn, setEndsOn] = useState(offer?.endsOn ?? '');
    const [days, setDays] = useState<number[]>(offer?.days ?? [1, 2, 3, 4, 5, 6, 7]);
    const [fromTime, setFromTime] = useState(offer?.fromTime ?? '');
    const [toTime, setToTime] = useState(offer?.toTime ?? '');
    const [requiresScan, setRequiresScan] = useState(offer?.requiresScan ?? true);
    const [tried, setTried] = useState(false);

    const off = /^\d{1,3}$/.test(percent.trim()) ? Number(percent) : 0;
    const problems = {
        name: name.trim() ? null : 'Give the offer a name; drivers see it',
        percent: off >= 1 && off <= 100 ? null : 'A whole number from 1 to 100',
        startsOn: startsOn ? null : 'Choose the first day',
        endsOn: endsOn && endsOn < startsOn ? 'The last day is before the first day' : null,
        days: days.length ? null : 'Choose at least one day',
        times: !fromTime !== !toTime ? 'Give both times, or neither for all day' : fromTime && fromTime === toTime ? 'The times are the same' : null,
    };
    const { busy, error, run } = useSubmit(async () => {
        const body = {
            networkId: pricing.networkId,
            stationId: stationId || undefined,
            name: name.trim(),
            percentOff: off,
            requiresScan,
            startsOn,
            endsOn: endsOn || undefined,
            days: [...days].sort((a, b) => a - b),
            fromTime: fromTime || undefined,
            toTime: toTime || undefined,
        };
        onSaved(offer ? await api.updateOffer(offer.id, body) : await api.createOffer(body));
    });
    const show = (p: string | null) => (tried ? p : null);

    return (
        <Modal title={offer ? `Edit offer: ${offer.name}` : 'New offer'} onClose={onClose} busy={busy} wide>
            <form
                onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    setTried(true);
                    if (Object.values(problems).every((p) => !p)) void run();
                }}
                noValidate
            >
                {error && <Alert kind="error">{error}</Alert>}
                <div className="form-grid">
                    <TextField label="Name" value={name} onChange={setName} maxLength={80} placeholder="e.g. Night charging" hint="Drivers see this when they scan." error={show(problems.name)} required autoFocus />
                    <TextField label="Discount (%)" value={percent} onChange={setPercent} inputMode="numeric" maxLength={3} hint="Off the energy and the start fee." error={show(problems.percent)} required />
                </div>
                <label className="checkbox">
                    <input type="checkbox" checked={requiresScan} onChange={(e) => setRequiresScan(e.target.checked)} />
                    Drivers must scan the charger's QR code to get it
                </label>
                <p className="muted small">{requiresScan ? 'Without a scan they pay the normal price.' : 'Everyone who starts charging while it runs gets it.'}</p>
                <SelectField
                    label="Where"
                    value={stationId}
                    onChange={setStationId}
                    placeholder="Every station of the network"
                    options={pricing.stations.map((s) => ({ value: s.id, label: s.name }))}
                />
                <div className="form-grid">
                    <TextField label="First day" type="date" value={startsOn} onChange={setStartsOn} error={show(problems.startsOn)} required />
                    <TextField label="Last day" type="date" value={endsOn} min={startsOn} onChange={setEndsOn} hint="Leave empty to run until you end it." error={show(problems.endsOn)} />
                </div>
                <fieldset className="day-picker">
                    <legend>Days</legend>
                    {DAYS.map((label, i) => {
                        const on = days.includes(i + 1);
                        return (
                            <button key={label} type="button" className="chip" aria-pressed={on} onClick={() => setDays(on ? days.filter((d) => d !== i + 1) : [...days, i + 1])}>
                                {label}
                            </button>
                        );
                    })}
                    {show(problems.days) && <span className="field-error">{problems.days}</span>}
                </fieldset>
                <div className="form-grid">
                    <TextField label="From" type="time" value={fromTime} onChange={setFromTime} hint="Leave both empty for all day." error={show(problems.times)} />
                    <TextField label="To" type="time" value={toTime} onChange={setToTime} hint={fromTime && toTime && fromTime > toTime ? 'Ends the next day.' : "In the station's time."} />
                </div>
                <div className="modal-actions">
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={busy}>
                        {offer ? 'Save offer' : 'Create offer'}
                    </Button>
                </div>
            </form>
        </Modal>
    );
}
