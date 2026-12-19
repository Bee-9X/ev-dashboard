// Shapes returned by plugev-api (see http://localhost:4000/api/docs).

export interface TokenResponse {
    tokenType: 'Bearer';
    accessToken: string;
    expiresIn: number;
    refreshToken: string;
    refreshTokenExpiresAt: string;
}

export interface SignedIn extends TokenResponse {
    status: 'authenticated';
    user: { id: string; email: string; fullName: string };
}

export interface MfaPending {
    status: 'mfa_required' | 'mfa_enrollment_required';
    mfaToken: string;
    mfaTokenExpiresIn: number;
}

export type LoginResult = SignedIn | MfaPending;

export interface EnrolledSignIn extends SignedIn {
    recoveryCodes: string[];
}

export interface MfaSetup {
    secret: string;
    otpauthUrl: string;
}

export interface MfaStatus {
    enabled: boolean;
    required: boolean;
    enabledAt: string | null;
    recoveryCodesRemaining: number;
}

export interface RoleAssignment {
    assignmentId: string;
    role: string;
    networkId: string | null;
    stationId: string | null;
    effectiveFrom: string;
}

export interface Me {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    status: string;
    mfaEnabled: boolean;
    mfaRequired: boolean;
    lastLoginAt: string | null;
    createdAt: string;
    roles: RoleAssignment[];
    permissions: string[];
}

/** Body of every API error: {error:{code,message,correlationId,details?}} */
export interface ApiErrorBody {
    error: { code: string; message: string; correlationId?: string; details?: unknown };
}

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export const ROLE_LABELS: Record<string, string> = {
    SUPER_ADMIN: 'Super Admin',
    NETWORK_ADMIN: 'Network Admin',
    STATION_ADMIN: 'Station Admin',
    EV_USER: 'EV User',
};

export interface Page<T> {
    items: T[];
    page: number;
    pageSize: number;
    total: number;
}

export type UserStatus = 'invited' | 'active' | 'suspended' | 'deactivated';

/** A user as administrators see it (GET /users, /users/:id). */
export interface UserSummary {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    status: UserStatus;
    mfaEnabled: boolean;
    lastLoginAt: string | null;
    createdAt: string;
    roles: RoleAssignment[];
}

export type AdminRole = 'SUPER_ADMIN' | 'NETWORK_ADMIN' | 'STATION_ADMIN';

export interface RoleTarget {
    role: AdminRole;
    networkId?: string;
    stationId?: string;
}

export type NetworkStatus = 'active' | 'suspended' | 'archived';

export interface Network {
    id: string;
    name: string;
    status: NetworkStatus;
    defaultCurrency: string;
    timeZone: string;
    createdAt?: string;
    /** Only in the list (GET /networks). */
    stationCount?: number;
}

export type StationStatus = 'active' | 'inactive';

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const WEEKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export interface TimeRange {
    open: string;
    close: string;
}
/** Local times "HH:MM"; "24:00" closes at midnight. A missing or empty day is closed. */
export type OperatingHours = { type: 'always' } | { type: 'weekly'; days: Partial<Record<Weekday, TimeRange[]>> };

export const AMENITIES = ['parking', 'restrooms', 'food', 'wifi', 'shopping', 'lodging', 'waiting_area'] as const;
export type Amenity = (typeof AMENITIES)[number];

export interface Station {
    id: string;
    networkId: string;
    name: string;
    status: StationStatus;
    address?: string | null;
    phone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    /** Null: the network's time zone. */
    timeZone?: string | null;
    operatingHours?: OperatingHours | null;
    amenities?: string[];
    /** Shown in the customer app. */
    publicVisible?: boolean;
    createdAt?: string;
}

export interface StationDetails {
    address: string | null;
    phone: string | null;
    latitude: number | null;
    longitude: number | null;
    timeZone: string | null;
    operatingHours: OperatingHours | null;
    amenities: string[];
}

export type EvseProtocol = 'OCPP_1_6_J' | 'OCPP_1_6_S' | 'OCPP_1_5_S';
export type EquipmentStatus = 'active' | 'disabled';
export type ConnectorType = 'CCS2' | 'CCS1' | 'CHADEMO' | 'TYPE2' | 'TYPE1' | 'GBT';
export const CONNECTOR_TYPES: ConnectorType[] = ['CCS2', 'CHADEMO', 'TYPE2', 'GBT', 'CCS1', 'TYPE1'];
/** The chargers in use have one or two connectors (the API enforces the same). */
export const MAX_CONNECTORS = 2;

/** The last status a charger reported for a connector (OCPP StatusNotification). */
export interface ConnectorLive {
    status: string;
    errorCode: string | null;
    info: string | null;
    vendorErrorCode: string | null;
    statusAt: string;
}

/** What the charger last reported to PLUG EV. */
export interface EvseLive {
    /** Connected and heard from recently. */
    online: boolean;
    connectionState: 'online' | 'offline';
    /** The protocol it connects with, e.g. ocpp1.5-soap. */
    protocol: string | null;
    lastSeenAt: string | null;
    connectedAt: string | null;
    disconnectedAt: string | null;
    disconnectReason: string | null;
    lastBootAt: string | null;
    reported: { vendor: string | null; model: string | null; serialNumber: string | null; firmwareVersion: string | null };
    /** Connector 0: the charger as a whole. */
    chargerStatus: ConnectorLive | null;
    /** Connector numbers the charger reports that are not registered. */
    unregisteredConnectors: number[];
}

/** One plug (or socket) of a charger: the part that goes into the car. */
export interface Connector {
    id: string;
    evseId: string;
    connectorNumber: number;
    connectorType: ConnectorType;
    currentType: 'AC' | 'DC';
    maxPowerKw: number;
    format: 'cable' | 'socket';
    status: EquipmentStatus;
    /** Printed under the QR code, e.g. K7M3QX-1. */
    qrCode: string;
    /** What the QR code contains. */
    qrUrl: string;
    /** Null until the charger reports a status for it. */
    live?: ConnectorLive | null;
    /** The session charging on it right now; null when nothing is charging. */
    activeSession?: ActiveSession | null;
}

export interface ConnectorInput {
    connectorNumber: number;
    connectorType: ConnectorType;
    currentType?: 'AC' | 'DC';
    maxPowerKw: number;
    format?: 'cable' | 'socket';
}

/** A charger (the spec's EVSE; "charger terminal" in the old portal). */
export interface Evse {
    id: string;
    networkId: string;
    stationId: string;
    publicCode: string;
    name: string | null;
    protocol: EvseProtocol;
    protocolIdentity: string;
    vendor: string;
    model: string;
    serialNumber: string | null;
    firmwareVersion: string | null;
    maxPowerKw: number | null;
    status: EquipmentStatus;
    /** SOAP only: where commands go instead of the address the charger reports. */
    commandUrl?: string | null;
    createdAt: string;
    connectors: Connector[];
    /** Null until the charger is first heard from. */
    live?: EvseLive | null;
}

/** Why the platform last refused a connection from the charger. */
export type ConnectionRefusal = 'address_not_allowed' | 'password_missing' | 'password_wrong' | 'not_secured';

/** How a charger proves itself when it connects (spec 7.5). The password itself is only shown once, when set. */
export interface ChargerSecurity {
    passwordSet: boolean;
    passwordSetAt: string | null;
    /** Addresses or CIDR ranges it may connect from; empty = from anywhere. */
    allowedAddresses: string[];
    /** Has a password or allowed addresses. */
    secured: boolean;
    /** Whether the platform accepts chargers that are not secured (off in production). */
    unsecuredAccepted: boolean;
    /** Where it last connected from. */
    lastAddress: string | null;
    lastRefusal: { at: string; address: string | null; reason: ConnectionRefusal } | null;
}

export interface EvseInput {
    name: string | null;
    protocol: EvseProtocol;
    protocolIdentity: string;
    vendor: string;
    model: string;
    serialNumber: string | null;
    maxPowerKw: number | null;
}

/** What a session's latest meter readings say. Null where the charger did not report it. */
export interface SessionLive {
    /** Energy delivered so far (latest meter reading minus the meter start). */
    energyWh: number | null;
    powerW: number | null;
    /** Battery state of charge, if the charger reports it. */
    socPercent: number | null;
    /** When the newest reading used was taken. */
    readingAt: string | null;
}

export interface ActiveSession extends SessionLive {
    id: string;
    startedAt: string | null;
}

/**
 * active: charging now. completed: stopped. interrupted: a new start on the connector came before the stop.
 * orphan: a stop for a transaction the platform never started.
 */
export type SessionStatus = 'active' | 'completed' | 'interrupted' | 'orphan';
export const SESSION_STATUSES: SessionStatus[] = ['active', 'completed', 'interrupted', 'orphan'];

/** A charging session, as administrators see it. */
export interface ChargingSession {
    id: string;
    networkId: string;
    networkName: string;
    stationId: string;
    stationName: string;
    evseId: string;
    evseName: string | null;
    protocolIdentity: string;
    connectorNumber: number;
    connectorType: ConnectorType | null;
    /** The transaction id the charger uses. */
    ocppTransactionId: number | null;
    /** The RFID card or app token that started it. */
    idTag: string | null;
    stopIdTag: string | null;
    startedAt: string | null;
    stoppedAt: string | null;
    /** Until now while charging. */
    durationSec: number | null;
    meterStartWh: number | null;
    meterStopWh: number | null;
    /** Final energy from the meter start and stop. */
    energyWh: number | null;
    status: SessionStatus;
    /** As the charger gave it, e.g. EVDisconnected, Local, Remote. */
    stopReason: string | null;
    notes: string[];
    createdAt: string;
    /** Latest readings while charging. */
    live: SessionLive | null;
    /** The price it started with and its cost; null when no price was set then. */
    price?: SessionPrice | null;
}

export interface SessionPrice {
    currency: string;
    pricePerKwh: number;
    startFee: number;
    offerName: string | null;
    discountPercent: number;
    /** Null while unknown (no meter reading). */
    cost: { gross: number; discount: number; total: number } | null;
    /** Still charging: the cost so far. */
    estimated: boolean;
}

export interface MeterReading {
    measuredAt: string;
    measurand: string;
    phase: string | null;
    unit: string | null;
    value: string;
    numericValue: number | null;
    context: string | null;
    location: string | null;
    source: 'MeterValues' | 'StopTransaction';
}

export interface ChargingSessionDetail extends ChargingSession {
    readings: MeterReading[];
    /** More readings exist than were returned. */
    readingsTruncated: boolean;
}

export interface SessionQuery {
    page?: number;
    pageSize?: number;
    networkId?: string;
    stationId?: string;
    evseId?: string;
    status?: SessionStatus;
}

export type CommandStatus = 'queued' | 'sent' | 'accepted' | 'rejected' | 'failed' | 'timed_out';

/** A remote command and what came of it. "accepted" means the charger took it, not that it physically happened. */
export interface ChargerCommand {
    id: string;
    evseId: string;
    /** The OCPP operation, e.g. RemoteStartTransaction. */
    action: string;
    connectorNumber: number | null;
    payload: Record<string, unknown>;
    status: CommandStatus;
    /** What the charger answered, e.g. Accepted, Rejected, Unlocked, Scheduled. */
    responseStatus: string | null;
    error: string | null;
    requestedBy: { id: string; name: string } | null;
    createdAt: string;
    sentAt: string | null;
    answeredAt: string | null;
    /** Whether the charger's later messages showed it happened. Null when there is nothing to confirm. */
    confirmation: {
        state: 'confirmed' | 'waiting' | 'not_confirmed';
        at: string | null;
        detail: string | null;
        sessionId: string | null;
    } | null;
}

export interface ChargerConfiguration {
    /** Null until read from the charger. */
    readAt: string | null;
    keys: { key: string; value: string | null; readonly: boolean }[];
    unknownKeys: string[];
}

/** One time a charger was offline, or one of its connectors reported a fault. */
export interface Outage {
    id: string;
    kind: 'offline' | 'fault';
    /** Faults: the connector that reported it (0 = the charger as a whole). */
    connectorNumber: number | null;
    startedAt: string;
    /** Null while it lasts. */
    endedAt: string | null;
    /** How long it lasted, or has lasted so far. */
    durationSec: number;
    /** stopped: no longer watched, because the charger or connector was disabled. */
    resolution: 'recovered' | 'stopped' | null;
    reason: string | null;
    /** When the admins were told; null if it ended before an alert was due. */
    alertedAt: string | null;
    /** The latest maintenance ticket raised for this outage. */
    ticket?: { id: string; number: number; status: TicketStatus } | null;
}

export type NotificationKind = 'charger_offline' | 'charger_online' | 'charger_fault' | 'fault_cleared';

export interface AppNotification {
    id: string;
    kind: NotificationKind;
    title: string;
    body: string;
    evseId: string;
    createdAt: string;
    readAt: string | null;
}

export type NotificationPage = Page<AppNotification> & { unread: number };

/** What a connector is doing, as the dashboard counts it. */
export type ConnectorState = 'available' | 'in_use' | 'faulted' | 'unavailable' | 'offline' | 'unknown' | 'disabled';
export type ConnectorCounts = Record<ConnectorState, number>;

export interface AttentionItem {
    evseId: string;
    charger: string;
    stationId: string;
    station: string;
    problem: 'offline' | 'fault' | 'never_connected';
    connectorNumber: number | null;
    since: string | null;
    detail: string | null;
}

export interface MapStation {
    id: string;
    name: string;
    networkId: string;
    network: string;
    status: StationStatus;
    publicVisible: boolean;
    latitude: number | null;
    longitude: number | null;
    chargers: number;
    connectors: ConnectorCounts;
}

/** The operations overview on the home page (FR MON 001), within the user's scope. */
export interface Dashboard {
    generatedAt: string;
    /** null unless the user oversees the whole platform. */
    networks: number | null;
    stations: number;
    chargers: { total: number; online: number; offline: number; neverConnected: number; disabled: number };
    connectors: ConnectorCounts & { total: number };
    sessions: { active: number; powerKw: number; today: number; month: number; energyTodayKwh: number; energyMonthKwh: number };
    openOutages: number;
    attention: AttentionItem[];
    attentionTotal: number;
    stationsOnMap: MapStation[];
}

/** One audit record (spec 3.2, 11.3), with names for the ids in it. */
export interface AuditRecord {
    id: string;
    occurredAt: string;
    actorUserId: string | null;
    actorRoles: string[];
    /** null for the system, e.g. a lockout after failed sign-ins. */
    actor: { fullName: string; email: string } | null;
    networkId: string | null;
    networkName: string | null;
    stationId: string | null;
    stationName: string | null;
    action: string;
    resourceType: string;
    resourceId: string | null;
    /** The resource's current name; null if it no longer exists. */
    resourceName: string | null;
    outcome: 'success' | 'denied' | 'failure';
    correlationId: string | null;
    ip: string | null;
    details: Record<string, unknown>;
}

export type AuditQuery = {
    page?: number;
    pageSize?: number;
    area?: string;
    actor?: string;
    outcome?: string;
    from?: string;
    to?: string;
};

export type ReportKind = 'sessions' | 'energy' | 'uptime';
export type EnergyGroup = 'station' | 'charger' | 'day';

/** How a report column's values are given; they are already in the unit shown. */
export type ReportColumnType = 'text' | 'number' | 'kwh' | 'minutes' | 'hours' | 'percent' | 'localtime' | 'date';
export interface ReportColumn {
    key: string;
    label: string;
    type: ReportColumnType;
}
export type ReportRow = Record<string, string | number | null>;

/** A report as a table (GET /reports/:kind); the CSV export has the same columns. */
export interface Report {
    kind: ReportKind;
    from: string;
    to: string;
    groupBy: EnergyGroup | null;
    columns: ReportColumn[];
    rows: ReportRow[];
    totals: ReportRow | null;
    totalRows: number;
    truncated: boolean;
}

export type ReportQuery = {
    from: string;
    to: string;
    networkId?: string;
    stationId?: string;
    evseId?: string;
    status?: string;
    groupBy?: EnergyGroup;
};

export type TicketCategory = 'fault' | 'repair' | 'inspection' | 'other';
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TicketStatus = 'open' | 'in_progress' | 'closed';

export interface TicketPerson {
    id: string;
    fullName: string;
    email: string;
}

/** A maintenance ticket (FR SUP 002). */
export interface Ticket {
    id: string;
    number: number;
    networkId: string;
    networkName: string;
    stationId: string;
    stationName: string;
    evseId: string | null;
    chargerName: string | null;
    chargerId: string | null;
    connectorNumber: number | null;
    outage: { id: string; kind: 'offline' | 'fault'; startedAt: string; endedAt: string | null } | null;
    category: TicketCategory;
    priority: TicketPriority;
    status: TicketStatus;
    title: string;
    description: string;
    assignee: TicketPerson | null;
    createdBy: TicketPerson | null;
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
    closedBy: TicketPerson | null;
    resolution: string | null;
}

export interface TicketEvent {
    id: string;
    at: string;
    kind: 'created' | 'comment' | 'status' | 'assigned' | 'priority' | 'edited';
    user: TicketPerson | null;
    body: string | null;
    data: Record<string, unknown>;
}

export type TicketDetail = Ticket & { events: TicketEvent[]; canManage: boolean };
export type TicketPage = Page<Ticket> & { counts: { open: number; inProgress: number; closed: number; mine: number } };

export type TicketQuery = {
    page?: number;
    pageSize?: number;
    status?: TicketStatus | 'active';
    priority?: TicketPriority;
    stationId?: string;
    evseId?: string;
    assignee?: string;
    q?: string;
};

export interface TicketInput {
    stationId: string;
    evseId?: string;
    connectorNumber?: number;
    outageId?: string;
    category: TicketCategory;
    priority: TicketPriority;
    title: string;
    description?: string;
    assigneeId?: string;
}

export interface TicketUpdate {
    title?: string;
    description?: string;
    category?: TicketCategory;
    priority?: TicketPriority;
    assigneeId?: string | null;
    status?: TicketStatus;
    resolution?: string;
}

/** A price per kWh and a fee per session (FR TAR 001). */
export interface PriceInfo {
    currency: string;
    pricePerKwh: number;
    startFee: number;
}
export type CurrentPrice = PriceInfo & { since: string; setBy: string | null };
export interface StationPricing {
    id: string;
    name: string;
    /** Null: the network's price applies. */
    price: CurrentPrice | null;
}
export interface Pricing {
    networkId: string;
    currency: string;
    price: CurrentPrice | null;
    stations: StationPricing[];
}

/** When an offer runs, in the station's time. Days: 1 = Monday. No times: all day. */
export interface OfferSchedule {
    startsOn: string;
    endsOn: string | null;
    days: number[];
    fromTime: string | null;
    toTime: string | null;
}
export interface Offer extends OfferSchedule {
    id: string;
    networkId: string;
    stationId: string | null;
    stationName: string | null;
    name: string;
    percentOff: number;
    /** Only for drivers who scan the QR sticker first; false: for everyone. */
    requiresScan: boolean;
    state: 'running' | 'waiting' | 'ended';
    sessions: number;
    discounts: { currency: string; amount: number }[];
}
export interface OfferInput {
    networkId: string;
    stationId?: string;
    name: string;
    percentOff: number;
    requiresScan: boolean;
    startsOn: string;
    endsOn?: string;
    days: number[];
    fromTime?: string;
    toTime?: string;
}

/** What a connector's QR sticker opens; no sign-in. */
export interface PublicConnector {
    code: string;
    station: string;
    address: string | null;
    charger: string | null;
    connectorNumber: number;
    connectorType: ConnectorType;
    currentType: string;
    maxPowerKw: number;
    state: 'available' | 'in_use' | 'unavailable';
    price: PriceInfo | null;
    /** With requiresScan the driver must hold it first. */
    offer: (OfferSchedule & { name: string; percentOff: number; requiresScan: boolean; pricePerKwh: number; startFee: number }) | null;
    /** Held by a scan for the next session on this connector. */
    held: { name: string; percentOff: number; pricePerKwh: number; startFee: number; until: string } | null;
    otherOffers: (OfferSchedule & { name: string; percentOff: number })[];
}
