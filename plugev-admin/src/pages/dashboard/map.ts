import type { ConnectorCounts, MapStation } from '../../api/types';
import districtsData from './sriLankaDistricts.json';

/**
 * Sri Lanka's 25 districts, outer outlines only, as [longitude, latitude] rings, rounded to about 100 m. Made with
 * Natural Earth (1:10m states and provinces), which is in the public domain: no permission or credit is needed.
 * Enough to place stations and draw the map, not for measuring.
 */
export interface District {
    id: string;
    name: string;
    province: string;
    rings: [number, number][][];
}
export const DISTRICTS = districtsData as District[];

const all = DISTRICTS.flatMap((d) => d.rings.flat());
const MIN_LNG = Math.min(...all.map((p) => p[0]));
const MAX_LNG = Math.max(...all.map((p) => p[0]));
const MIN_LAT = Math.min(...all.map((p) => p[1]));
const MAX_LAT = Math.max(...all.map((p) => p[1]));
// equirectangular, with longitude shortened as it is at the island's middle latitude, so the shape is not stretched
const K = Math.cos((((MIN_LAT + MAX_LAT) / 2) * Math.PI) / 180);
const SCALE = 100;
const PAD = 6;

export const VIEW_WIDTH = (MAX_LNG - MIN_LNG) * K * SCALE + PAD * 2;
export const VIEW_HEIGHT = (MAX_LAT - MIN_LAT) * SCALE + PAD * 2;

/** Map coordinates (SVG user units) of a point. */
export function project(lng: number, lat: number): [number, number] {
    return [PAD + (lng - MIN_LNG) * K * SCALE, PAD + (MAX_LAT - lat) * SCALE];
}

export function districtPath(d: District): string {
    return d.rings
        .map((ring) => 'M' + ring.map(([lng, lat]) => project(lng, lat).map((v) => v.toFixed(2)).join(',')).join('L') + 'Z')
        .join('');
}

function inRing(lng: number, lat: number, ring: [number, number][]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/**
 * The district a point lies in. A station just off the simplified coast (a harbour, a beach) gets the nearest
 * district within about 5 km; further out it is not in Sri Lanka and gets none.
 */
export function districtOf(lng: number, lat: number): District | null {
    const hit = DISTRICTS.find((d) => d.rings.some((r) => inRing(lng, lat, r)));
    if (hit) return hit;
    let best: District | null = null;
    let bestDist = 0.05; // degrees, about 5 km
    for (const d of DISTRICTS) {
        for (const ring of d.rings) {
            for (const [x, y] of ring) {
                const dist = Math.hypot((x - lng) * K, y - lat);
                if (dist < bestDist) {
                    bestDist = dist;
                    best = d;
                }
            }
        }
    }
    return best;
}

/** How a station is doing at a glance: a fault anywhere comes first, then whether a driver could charge there now. */
export type StationState = 'faulted' | 'available' | 'in_use' | 'offline' | 'unknown' | 'inactive' | 'empty';

export function stationState(s: Pick<MapStation, 'status' | 'chargers' | 'connectors'>): StationState {
    const c = s.connectors;
    if (s.status === 'inactive') return 'inactive';
    if (s.chargers === 0) return 'empty';
    if (c.faulted > 0) return 'faulted';
    if (c.available > 0) return 'available';
    if (c.in_use > 0) return 'in_use';
    if (c.offline > 0) return 'offline';
    return 'unknown';
}

export const STATE_LABELS: Record<StationState, string> = {
    faulted: 'Fault',
    available: 'Available',
    in_use: 'All in use',
    offline: 'Offline',
    unknown: 'No status yet',
    inactive: 'Inactive',
    empty: 'No chargers',
};

/** "2 available · 1 in use · 1 fault" */
export function connectorSummary(c: ConnectorCounts): string {
    const parts: [number, string][] = [
        [c.available, 'available'],
        [c.in_use, 'in use'],
        [c.faulted, c.faulted === 1 ? 'fault' : 'faults'],
        [c.unavailable, 'unavailable'],
        [c.offline, 'offline'],
        [c.unknown, 'no status'],
        [c.disabled, 'disabled'],
    ];
    const text = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
    return text.length ? text.join(' · ') : 'No connectors';
}
