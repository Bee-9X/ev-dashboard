import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MapPin, Search } from 'lucide-react';
import type { MapStation } from '../../api/types';
import { SelectField, TextField } from '../../components/ui';
import { connectorSummary, DISTRICTS, districtOf, districtPath, project, STATE_LABELS, stationState, VIEW_HEIGHT, VIEW_WIDTH } from './map';

const PATHS = DISTRICTS.map((d) => ({ id: d.id, name: d.name, path: districtPath(d) }));
const DISTRICT_OPTIONS = [...DISTRICTS].sort((a, b) => a.name.localeCompare(b.name)).map((d) => ({ value: d.name, label: d.name }));

/**
 * Where the user's stations are, on a map of Sri Lanka by district, with a searchable list beside it (as in the old
 * portal). Each dot is a station at its coordinates, coloured by how it is doing; a district filters the list.
 */
export function StationsMap({ stations }: { stations: MapStation[] }) {
    const navigate = useNavigate();
    const [search, setSearch] = useState('');
    const [district, setDistrict] = useState('');
    const [hovered, setHovered] = useState<string | null>(null);

    const placed = useMemo(
        () =>
            stations.map((s) => {
                const located = s.latitude !== null && s.longitude !== null;
                const d = located ? districtOf(s.longitude!, s.latitude!) : null;
                return { ...s, located, district: d?.name ?? null, state: stationState(s), point: d ? project(s.longitude!, s.latitude!) : null };
            }),
        [stations],
    );
    const withStations = new Set(placed.map((s) => s.district).filter(Boolean));

    const q = search.trim().toLowerCase();
    const shown = placed.filter(
        (s) =>
            (!district || s.district === district) &&
            (!q || [s.name, s.district ?? '', s.network].some((v) => v.toLowerCase().includes(q))),
    );
    const notOnMap = placed.filter((s) => !s.point).length;

    return (
        <div className="stations-map">
            <div className="map-figure">
                <svg
                    viewBox={`0 0 ${VIEW_WIDTH.toFixed(1)} ${VIEW_HEIGHT.toFixed(1)}`}
                    role="img"
                    aria-label={`Map of Sri Lanka with ${placed.filter((s) => s.point).length} of your ${stations.length === 1 ? 'station' : 'stations'}`}
                >
                    <defs>
                        <filter id="map-depth" x="-10%" y="-10%" width="120%" height="125%">
                            <feDropShadow dx="0" dy="2.5" stdDeviation="1.5" floodColor="#000" floodOpacity="0.55" />
                        </filter>
                    </defs>
                    <g filter="url(#map-depth)">
                        {PATHS.map((d) => (
                            <path
                                key={d.id}
                                d={d.path}
                                className={[
                                    'map-district',
                                    withStations.has(d.name) && 'has-stations',
                                    district === d.name && 'is-selected',
                                ]
                                    .filter(Boolean)
                                    .join(' ')}
                                onClick={() => setDistrict(district === d.name ? '' : d.name)}
                            >
                                <title>{d.name}</title>
                            </path>
                        ))}
                    </g>
                    {shown
                        .filter((s) => s.point)
                        .map((s) => (
                            <a
                                key={s.id}
                                href={`/stations/${s.id}`}
                                tabIndex={-1}
                                onClick={(e) => {
                                    e.preventDefault();
                                    navigate(`/stations/${s.id}`);
                                }}
                            >
                                <circle
                                    cx={s.point![0]}
                                    cy={s.point![1]}
                                    r={hovered === s.id ? 6 : 4.2}
                                    className={`map-station state-${s.state}`}
                                    onMouseEnter={() => setHovered(s.id)}
                                    onMouseLeave={() => setHovered(null)}
                                >
                                    <title>{`${s.name}: ${STATE_LABELS[s.state]}`}</title>
                                </circle>
                            </a>
                        ))}
                </svg>
                <ul className="map-legend" aria-label="Legend">
                    {(['available', 'in_use', 'faulted', 'offline'] as const).map((k) => (
                        <li key={k}>
                            <span className={`legend-dot state-${k}`} aria-hidden /> {STATE_LABELS[k]}
                        </li>
                    ))}
                </ul>
            </div>

            <div className="map-side">
                <TextField
                    label="Search stations"
                    value={search}
                    onChange={setSearch}
                    placeholder="Station, district or network"
                    icon={<Search size={16} className="lead" aria-hidden />}
                />
                <SelectField label="District" value={district} onChange={setDistrict} options={DISTRICT_OPTIONS} placeholder="All districts" />
                <h3 className="map-count">
                    {shown.length === stations.length
                        ? `${stations.length} ${stations.length === 1 ? 'station' : 'stations'}`
                        : `${shown.length} of ${stations.length} ${stations.length === 1 ? 'station' : 'stations'}`}
                </h3>
                <ul className="map-stations" aria-label="Stations">
                    {shown.map((s) => (
                        <li key={s.id} className={hovered === s.id ? 'is-hovered' : undefined} onMouseEnter={() => setHovered(s.id)} onMouseLeave={() => setHovered(null)}>
                            <span className={`legend-dot state-${s.state}`} aria-hidden />
                            <span>
                                <Link to={`/stations/${s.id}`} className="cell-link">
                                    {s.name}
                                </Link>
                                <span className="muted small">
                                    {' · '}
                                    {STATE_LABELS[s.state]}
                                </span>
                                <span className="map-station-meta">
                                    {s.district ?? (s.located ? 'Outside Sri Lanka' : 'No location set')} · {s.network}
                                </span>
                                {s.chargers > 0 && <span className="map-station-meta">{connectorSummary(s.connectors)}</span>}
                            </span>
                        </li>
                    ))}
                    {shown.length === 0 && <li className="muted">{stations.length ? 'No stations match.' : 'No stations yet.'}</li>}
                </ul>
                {notOnMap > 0 && (
                    <p className="muted small">
                        <MapPin size={14} aria-hidden /> {notOnMap} {notOnMap === 1 ? 'station is' : 'stations are'} not on the map: add the location on the
                        station's page.
                    </p>
                )}
            </div>
        </div>
    );
}
