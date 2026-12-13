import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Evse, Station, TicketCategory, TicketDetail, TicketPerson, TicketPriority } from '../../api/types';
import { useSubmit } from '../../components/dialogs';
import { Alert, Button, Modal, SelectField, TextAreaField, TextField } from '../../components/ui';
import { evseTitle } from '../stations/equipment';
import { CATEGORIES, PRIORITIES, ticketRef } from './ticketText';

/** What a new ticket starts with, e.g. raised from a charger's page or one of its outages. */
export interface TicketDraft {
    stationId?: string;
    evseId?: string;
    connectorNumber?: number | null;
    outageId?: string;
    category?: TicketCategory;
    priority?: TicketPriority;
    title?: string;
    /** Shown instead of the station and charger fields when they are fixed. */
    where?: string;
}

/** Raise a maintenance ticket (FR SUP 002). */
export function NewTicketDialog({ draft = {}, onClose, onCreated }: {
    draft?: TicketDraft;
    onClose: () => void;
    onCreated: (t: TicketDetail) => void;
}) {
    const fixed = !!draft.where;
    const [stations, setStations] = useState<Station[]>([]);
    const [chargers, setChargers] = useState<Evse[]>([]);
    const [assignees, setAssignees] = useState<TicketPerson[]>([]);
    const [stationId, setStationId] = useState(draft.stationId ?? '');
    const [evseId, setEvseId] = useState(draft.evseId ?? '');
    const [connector, setConnector] = useState(draft.connectorNumber == null ? '' : String(draft.connectorNumber));
    const [category, setCategory] = useState<TicketCategory>(draft.category ?? 'fault');
    const [priority, setPriority] = useState<TicketPriority>(draft.priority ?? 'normal');
    const [title, setTitle] = useState(draft.title ?? '');
    const [description, setDescription] = useState('');
    const [assigneeId, setAssigneeId] = useState('');
    const [tried, setTried] = useState(false);

    useEffect(() => {
        if (!fixed) api.listStations().then((p) => setStations(p.items), () => setStations([]));
    }, [fixed]);
    useEffect(() => {
        setAssignees([]);
        if (!stationId) return;
        api.ticketAssignees(stationId).then(setAssignees, () => setAssignees([]));
        if (!fixed) api.evsesPage({ stationId, pageSize: 100 }).then((p) => setChargers(p.items), () => setChargers([]));
    }, [stationId, fixed]);
    useEffect(() => {
        if (fixed && draft.evseId) api.getEvse(draft.evseId).then((e) => setChargers([e]), () => setChargers([]));
    }, [fixed, draft.evseId]);

    const charger = chargers.find((c) => c.id === evseId);
    const { busy, error, run } = useSubmit(async () => {
        const created = await api.createTicket({
            stationId,
            evseId: evseId || undefined,
            connectorNumber: evseId && connector !== '' ? Number(connector) : undefined,
            outageId: draft.outageId,
            category,
            priority,
            title: title.trim(),
            description: description.trim() || undefined,
            assigneeId: assigneeId || undefined,
        });
        onCreated(created);
    });

    return (
        <Modal title="Raise a maintenance ticket" onClose={onClose} busy={busy} wide>
            <form
                onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    setTried(true);
                    if (stationId && title.trim()) void run();
                }}
                noValidate
            >
                {error && <Alert kind="error">{error}</Alert>}
                {fixed ? (
                    <p className="muted">For {draft.where}</p>
                ) : (
                    <div className="form-grid">
                        <SelectField
                            label="Station"
                            value={stationId}
                            onChange={(v) => {
                                setStationId(v);
                                setEvseId('');
                                setConnector('');
                                setAssigneeId('');
                            }}
                            placeholder="Choose a station"
                            options={stations.map((s) => ({ value: s.id, label: s.name }))}
                            error={tried && !stationId ? 'Choose the station' : null}
                            required
                        />
                        <SelectField
                            label="Charger"
                            value={evseId}
                            onChange={(v) => {
                                setEvseId(v);
                                setConnector('');
                            }}
                            placeholder="The station as a whole"
                            options={chargers.map((c) => ({ value: c.id, label: evseTitle(c) }))}
                            disabled={!stationId}
                        />
                    </div>
                )}
                {charger && charger.connectors.length > 0 && (
                    <SelectField
                        label="Connector"
                        value={connector}
                        onChange={setConnector}
                        placeholder="The charger as a whole"
                        options={charger.connectors.map((c) => ({ value: String(c.connectorNumber), label: `Connector ${c.connectorNumber}` }))}
                    />
                )}
                <TextField
                    label="Title"
                    value={title}
                    onChange={setTitle}
                    maxLength={200}
                    placeholder="e.g. Connector 2 trips on start"
                    error={tried && !title.trim() ? 'Say briefly what is wrong' : null}
                    required
                    autoFocus
                />
                <TextAreaField label="Description" value={description} onChange={setDescription} maxLength={4000} hint="What happened, what was tried, who to call." />
                <div className="form-grid">
                    <SelectField label="Kind" value={category} onChange={(v) => setCategory(v as TicketCategory)} options={CATEGORIES} />
                    <SelectField label="Priority" value={priority} onChange={(v) => setPriority(v as TicketPriority)} options={PRIORITIES} />
                </div>
                <SelectField
                    label="Assign to"
                    value={assigneeId}
                    onChange={setAssigneeId}
                    placeholder="Nobody yet"
                    options={assignees.map((a) => ({ value: a.id, label: `${a.fullName} (${a.email})` }))}
                    disabled={!stationId}
                    hint="They get an email."
                />
                <div className="modal-actions">
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={busy}>
                        Raise ticket
                    </Button>
                </div>
            </form>
        </Modal>
    );
}

/** Change a ticket's title, description and kind. */
export function EditTicketDialog({ ticket, onClose, onSaved }: { ticket: TicketDetail; onClose: () => void; onSaved: (t: TicketDetail) => void }) {
    const [title, setTitle] = useState(ticket.title);
    const [description, setDescription] = useState(ticket.description);
    const [category, setCategory] = useState<TicketCategory>(ticket.category);
    const { busy, error, run } = useSubmit(async () => {
        onSaved(await api.updateTicket(ticket.id, { title: title.trim(), description: description.trim(), category }));
    });
    return (
        <Modal title={`Edit ${ticketRef(ticket)}`} onClose={onClose} busy={busy} wide>
            <form
                onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    if (title.trim()) void run();
                }}
                noValidate
            >
                {error && <Alert kind="error">{error}</Alert>}
                <TextField label="Title" value={title} onChange={setTitle} maxLength={200} error={!title.trim() ? 'A title is needed' : null} required autoFocus />
                <TextAreaField label="Description" value={description} onChange={setDescription} maxLength={4000} />
                <SelectField label="Kind" value={category} onChange={(v) => setCategory(v as TicketCategory)} options={CATEGORIES} />
                <div className="modal-actions">
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={busy} disabled={!title.trim()}>
                        Save
                    </Button>
                </div>
            </form>
        </Modal>
    );
}

/** Close a ticket: what was done goes on the ticket and in its timeline. */
export function CloseTicketDialog({ ticket, onClose, onClosed }: { ticket: TicketDetail; onClose: () => void; onClosed: (t: TicketDetail) => void }) {
    const [resolution, setResolution] = useState('');
    const { busy, error, run } = useSubmit(async () => {
        onClosed(await api.updateTicket(ticket.id, { status: 'closed', resolution: resolution.trim() }));
    });
    return (
        <Modal title={`Close ${ticketRef(ticket)}`} onClose={onClose} busy={busy}>
            <form
                onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    if (resolution.trim()) void run();
                }}
                noValidate
            >
                {error && <Alert kind="error">{error}</Alert>}
                <TextAreaField label="What was done" value={resolution} onChange={setResolution} maxLength={2000} hint="e.g. Replaced the contactor; tested two sessions." autoFocus required />
                <div className="modal-actions">
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={busy} disabled={!resolution.trim()}>
                        Close ticket
                    </Button>
                </div>
            </form>
        </Modal>
    );
}
