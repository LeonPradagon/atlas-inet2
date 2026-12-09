import { cableAssetLabel } from "./assetDetailTitle";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LngLatBounds, Map as MapLibre, Marker, NavigationControl, type GeoJSONSource } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, postJson } from "../../lib/api";
import { coreReference, readableAssetName } from "../../lib/core-reference";
import type { CableInventory } from "./cableInventoryTypes";
import { Numbers, Tubes } from "./CoreNumberPicker";
import { OdcSplitterEditor } from "./OdcSplitterEditor";
import { OdpSplitterEditor } from "./OdpSplitterEditor";
import { OltUplinkEditor } from "./OltUplinkEditor";
import { clipLineByDistance } from "./traceGeometry";
import { addAtlasMapIcons, addNetworkAssetLayers, assetFeatures, loadNetworkMapIcons } from "./networkMap";

type Point = {
  key: string; id: string; name: string; meters: number; longitude: number; latitude: number; required: boolean;
  terminationStatus: keyof typeof terminationLabels;
  attributes?: Record<string, unknown>; source?: "managed" | "kml" | "xlsx";
  portDevice?: { kind: "OTB" | "ODC" | "POP"; capacity: number | null } | null;
};
const terminationLabels = {
  termination: "Terminasi",
  "non-termination": "Non Terminasi",
  "needs-confirmation": "Terminasi perlu konfirmasi",
  unknown: "Tipe perangkat belum tercatat",
};
const junctionLabel = (point: Point, index: number) =>
  `${point.terminationStatus === "termination" ? "T" : "S"}${index}`;
type Direction = "toward_A" | "toward_B";
const closureLabels = {
  splice: "Splice",
  "pass-through": "Pass-through",
  cut: "Cut",
  divert: "Cut + alihkan",
  repair: "Perbaikan FO Cut",
  tap: "Tap FTTH tanpa closure",
  "tap-cut": "Tap FTTH + cut hilir",
  jumper: "Jumper FO Cut Wholesale",
};
type ClosureAction = keyof typeof closureLabels;
const isClosurePoint = (point: Point) => [point.attributes?.Perangkat, point.attributes?.assetKind]
  .some(value => typeof value === "string" && value.trim().toLowerCase() === "closure");
type PortChoice = { kind: "terminate" | "spare" | "wholesale" | "dedicated"; port: string; outputPort?: string; circuitId?: string; capacity?: number; outputCapacity?: number };
function portReference(value = "") {
  const match = value.trim().match(/^(?:(.+?)\s*:\s*)?(\d+)$/u);
  return match ? `${match[1] ? match[1].trim().toUpperCase().replace(/[ _]+/gu, "-") + ":" : ""}${Number(match[2])}` : value.trim();
}

function PortFields({ point, choice, onChange }: { point: Point; choice: PortChoice; onChange: (choice: PortChoice) => void }) {
  const shared = choice.kind === "dedicated";
  const patch = choice.kind === "wholesale";
  const knownCapacity = point.portDevice?.capacity;
  return <div className="d-flex flex-wrap gap-2 my-2">
    <label className="form-label mb-0">{shared ? "Port ODC" : patch ? "Port masuk" : "Port terminasi"}
      <input className="form-control form-control-sm" value={choice.port}
        placeholder={point.portDevice?.kind === "POP" ? "OTB-1:5" : "Nomor port"}
        onChange={event => onChange({ ...choice, port: event.target.value })} />
    </label>
    {!knownCapacity && <label className="form-label mb-0">{patch ? "Kapasitas port masuk" : "Kapasitas port perangkat"}
      <input className="form-control form-control-sm" type="number" min={1} max={4096} value={choice.capacity ?? ""}
        onChange={event => onChange({ ...choice, capacity: event.target.valueAsNumber || undefined })} />
    </label>}
    {patch && <>
      <label className="form-label mb-0">Port keluar
        <input className="form-control form-control-sm" value={choice.outputPort ?? ""}
          placeholder={point.portDevice?.kind === "POP" ? "OTB-2:5" : "Nomor port"}
          onChange={event => onChange({ ...choice, outputPort: event.target.value })} />
      </label>
      {!knownCapacity && <label className="form-label mb-0">Kapasitas port keluar
        <input className="form-control form-control-sm" type="number" min={1} max={4096} value={choice.outputCapacity ?? ""}
          onChange={event => onChange({ ...choice, outputCapacity: event.target.valueAsNumber || undefined })} />
      </label>}
      <label className="form-label mb-0">Circuit ID yang diteruskan
        <input className="form-control form-control-sm" maxLength={100} value={choice.circuitId ?? ""}
          onChange={event => onChange({ ...choice, circuitId: event.target.value })} />
      </label>
    </>}
    {knownCapacity && <small className="w-100 text-body-secondary">Kapasitas perangkat {knownCapacity} port</small>}
  </div>;
}
type Connection = {
  coreNumber: number; side: string; pointId: string; direction: Direction | null; groupId: string;
  type: string; peerName: string | null; peerNumber: number | null; peerId: string | null;
  confirmed: boolean; meters: number | null; peerSide: string | null; peerMeters: number | null; peerDirection: Direction | null;
  closureAction?: ClosureAction | null;
  portReference?: string | null;
  portPatch?: PortChoice | null;
};
type Corridor = {
  revision: number; points: Point[]; cores: { number: number; available: boolean }[];
  allocations: { number: number; start: number; end: number }[]; records: Connection[];
};
type RouteCable = Corridor & {
  id: string; name: string; geometry: GeoJSON.LineString; config: CableInventory["config"];
  mancoreKind?: string;
  portReferences?: { coreNumber: number; olt?: string; ratio?: string; pon?: string; otbType?: string; otbPort?: string }[];
};
type RouteSpan = { cableId: string; from: Point; to: Point };
type RoutePlan = { id: string; cables: RouteCable[]; spans: RouteSpan[] };
type NearbyCable = { id: string; name: string; attributes?: CableInventory["attributes"]; geometry: GeoJSON.LineString | null };
const emptyPoints: Point[] = [];
const emptyNearby: NearbyCable[] = [];

function SpanCorePicker({ cores, config, value, available, onChange }: {
  cores: Corridor["cores"]; config: CableInventory["config"]; value: number[];
  available: (number: number) => boolean; onChange: (value: number[]) => void;
}) {
  const [lane, setLane] = useState<number>();
  const [tube, setTube] = useState<number>();
  const activeLane = lane ?? Math.max(0, value.indexOf(0));
  const selected = value[activeLane];
  const options = cores.map(core => ({ number: core.number, ...coreReference(core.number, config) }));
  const tubes = new Map(options.map(option => [option.tube, option.tubeName]));
  const activeTube = tube ?? options.find(option => option.number === selected)?.tube ?? tubes.keys().next().value;
  if (!options.length) return <p className="small mb-0">Core belum tersedia untuk kabel ini.</p>;
  return <div className="core-corridor-picker">
    {value.length > 1 && (
      <div className="map-core-options mb-2" role="group" aria-label="Jalur pada ruas ini">
        {value.map((number, index) => (
          <button key={index} type="button" aria-pressed={activeLane === index}
            className={`btn btn-sm ${activeLane === index ? "btn-primary" : "btn-outline-secondary"}`}
            onClick={() => { setLane(index); setTube(undefined); }}>
            Jalur {index + 1}{number ? ` · ${coreReference(number, config).label}` : ""}
          </button>
        ))}
      </div>
    )}
    <Tubes names={tubes} value={activeTube} onSelect={setTube} />
    <Numbers value={selected} items={options.filter(option => option.tube === activeTube).map(option => {
      const taken = value.some((number, index) => index !== activeLane && number === option.number);
      const blocked = !available(option.number);
      return { number: option.number, label: option.label, disabled: taken || blocked,
        description: taken ? "Dipakai jalur lain di ruas ini" : blocked ? "Tidak tersedia" : undefined };
    })} onSelect={number => {
      const next = [...value];
      next[activeLane] = selected === number ? 0 : number;
      onChange(next);
      if (!selected && next.includes(0)) setLane(undefined);
    }} />
    <p className="small text-body-secondary mb-0 mt-2">
      {value.length === 1
        ? selected ? coreReference(selected, config).label : "Pilih nomor core"
        : `${value.filter(Boolean).length} dari ${value.length} jalur dipilih`}
    </p>
  </div>;
}

function CorridorMap({ inventory, points, route, plan, nearby, onPoint, onCable, onViewport, anchors, pending, hoveredCable, onHoverCable }: {
  inventory: CableInventory; points: Point[]; route: Point[]; plan?: RoutePlan; nearby: NearbyCable[];
  onPoint: (key: string, side?: "A" | "B") => void; onCable: (ids: string[]) => void; onViewport: (value: string) => void;
  anchors: { A: string; B: string; origin: string; destination: string }; pending: boolean;
  hoveredCable?: string; onHoverCable: (id?: string) => void;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<MapLibre>(null);
  const pick = useRef(onPoint);
  pick.current = onPoint;
  const chooseCable = useRef(onCable);
  chooseCable.current = onCable;
  const highlightCable = useRef(onHoverCable);
  highlightCable.current = onHoverCable;
  const [hoverLabel, setHoverLabel] = useState<{ id: string; count: number; x: number; y: number }>();
  const [ready, setReady] = useState(false);
  const [placing, setPlacing] = useState<"A" | "B">();
  const [drag, setDrag] = useState<{ side: "A" | "B"; x: number; y: number }>();
  const [hint, setHint] = useState("");
  const removePointerListeners = useRef<(() => void) | undefined>(undefined);
  const pointActions = useRef({ anchors, points, pending, placing });
  pointActions.current = { anchors, points, pending, placing };
  const snap = (side: "A" | "B", x: number, y: number) => {
    const map = instance.current;
    if (!map || pointActions.current.pending) return;
    const { anchors, points } = pointActions.current;
    const cable = side === "A" ? anchors.origin : anchors.destination;
    const other = side === "A" ? anchors.B : anchors.A;
    let best: Point | undefined;
    let distance = 30;
    for (const point of points) {
      if (!point.key.startsWith(`${cable}|`) || point.key === other) continue;
      const projected = map.project([point.longitude, point.latitude]);
      const gap = Math.hypot(projected.x - x, projected.y - y);
      if (gap < distance) { distance = gap; best = point; }
    }
    if (best) { pick.current(best.key, side); setHint(""); setPlacing(undefined); }
    else setHint(`Lepas ${side} lebih dekat ke ikon perangkat pada kabel yang dipilih.`);
  };
  const [visibleIcons, setVisibleIcons] = useState<Set<string>>(() => new Set());
  const [loadedFeatures, setLoadedFeatures] = useState<typeof deviceFeatures>();
  const deviceFeatures = useMemo<ReturnType<typeof assetFeatures>>(() => assetFeatures(points.map(point => ({
    id: point.key, name: point.name, area: "", assetType: "asset", source: point.source ?? "managed",
    cableType: "", totalCores: 0, usedCores: 0, bookedCores: 0, idleCores: 0, attributes: point.attributes ?? {},
    geometry: { type: "Point", coordinates: [point.longitude, point.latitude] },
  }))).map(feature => ({
    ...feature, properties: { ...feature.properties, legendLabelSize: 0 },
  })), [points]);
  useEffect(() => {
    if (!canvas.current) return;
    const map = new MapLibre({ container: canvas.current, style: "https://tiles.openfreemap.org/styles/liberty",
      attributionControl: { compact: true } });
    instance.current = map;
    map.addControl(new NavigationControl(), "top-right");
    const bounds = new LngLatBounds();
    inventory.geometry.coordinates.forEach(([lng, lat]) => bounds.extend([lng, lat]));
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 45, maxZoom: 17, duration: 0 });
    map.on("load", () => {
      map.addSource("corridor", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("corridor-hover", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "corridor-lines", source: "corridor", type: "line",
        paint: { "line-width": ["case", ["==", ["get", "route"], true], 8, ["get", "selected"], 4, 3],
          "line-color": ["coalesce", ["get", "color"], "#727e8d"], "line-opacity": 0.88 } });
      map.addLayer({ id: "corridor-hover-line", source: "corridor-hover", type: "line",
        paint: { "line-color": "#df7900", "line-width": 8, "line-opacity": 1, "line-blur": 0.35 } });
      map.addLayer({ id: "corridor-hit", source: "corridor", type: "line",
        filter: ["has", "cableId"], paint: { "line-width": 18, "line-opacity": 0.01 } });
      map.on("click", "corridor-hit", event => {
        const ids = event.features?.map(feature => String(feature.properties.cableId)) ?? [];
        setHoverLabel(undefined);
        highlightCable.current(undefined);
        chooseCable.current([...new Set(ids)]);
      });
      const container = map.getContainer();
      const onPointerMove = (event: PointerEvent) => {
        const bounds = container.getBoundingClientRect();
        const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
        const tolerance = 10;
        const candidates = map.queryRenderedFeatures([
          [point.x - tolerance, point.y - tolerance], [point.x + tolerance, point.y + tolerance],
        ], { layers: ["corridor-lines"] });
        const distanceTo = (feature: typeof candidates[number]) => {
          const geometry = feature.geometry;
          const lines = geometry.type === "LineString" ? [geometry.coordinates]
            : geometry.type === "MultiLineString" ? geometry.coordinates : [];
          let closest = Number.POSITIVE_INFINITY;
          for (const line of lines) for (let index = 1; index < line.length; index++) {
            const a = map.project(line[index - 1] as [number, number]);
            const b = map.project(line[index] as [number, number]);
            const dx = b.x - a.x, dy = b.y - a.y;
            const length = dx * dx + dy * dy;
            const ratio = length ? Math.max(0, Math.min(1,
              ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
            closest = Math.min(closest, Math.hypot(point.x - a.x - ratio * dx, point.y - a.y - ratio * dy));
          }
          return closest;
        };
        const hits = candidates
          .filter(feature => typeof feature.properties?.cableId === "string")
          .map(feature => ({ id: String(feature.properties!.cableId), distance: distanceTo(feature) }))
          .filter(feature => feature.distance <= tolerance)
          .sort((a, b) => a.distance - b.distance);
        const cable = hits[0];
        container.style.cursor = cable ? "pointer" : "";
        highlightCable.current(cable?.id);
        setHoverLabel(cable ? {
          id: cable.id, count: new Set(hits.map(hit => hit.id)).size,
          x: Math.max(8, Math.min(point.x + 12, bounds.width - 268)),
          y: point.y,
        } : undefined);
      };
      const onPointerLeave = () => {
        container.style.cursor = "";
        highlightCable.current(undefined);
        setHoverLabel(undefined);
      };
      // Capture pointer movement even when a draggable device marker sits over the cable.
      container.addEventListener("pointermove", onPointerMove, true);
      container.addEventListener("pointerleave", onPointerLeave);
      removePointerListeners.current = () => {
        container.removeEventListener("pointermove", onPointerMove, true);
        container.removeEventListener("pointerleave", onPointerLeave);
      };
      addAtlasMapIcons(map);
      map.addSource("corridor-devices", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      addNetworkAssetLayers(map, "corridor-devices", { idPrefix: "corridor-device" });
      const viewport = () => {
        const box = map.getBounds();
        if (map.getZoom() >= 13) onViewport([box.getWest(), box.getSouth(), box.getEast(), box.getNorth()]
          .map(value => value.toFixed(5)).join(","));
      };
      map.on("moveend", viewport);
      viewport();
      setReady(true);
    });
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(canvas.current);
    return () => { resize.disconnect(); removePointerListeners.current?.(); removePointerListeners.current = undefined; map.remove(); instance.current = null; };
  }, [inventory.geometry, onViewport]);
  useEffect(() => {
    const map = instance.current;
    if (!ready || !map) return;
    const source = map.getSource("corridor-devices") as GeoJSONSource | undefined;
    if (!source) return;
    let active = true;
    // Publish the points and their final icons together, after KMZ loading settles.
    const cancel = loadNetworkMapIcons(map, deviceFeatures, () => {
      if (!active) return;
      source.setData({ type: "FeatureCollection", features: deviceFeatures });
      setVisibleIcons(new Set(deviceFeatures.flatMap(feature => {
        const { id, iconImageId, fallbackIconImageId, atlasIconId } = feature.properties;
        return [iconImageId, fallbackIconImageId, atlasIconId].some(key =>
          typeof key === "string" && key && map.hasImage(key)) ? [String(id)] : [];
      })));
      setLoadedFeatures(deviceFeatures);
    });
    return () => { active = false; cancel(); };
  }, [deviceFeatures, ready]);
  useEffect(() => {
    if (!ready || !instance.current) return;
    const cableColor = (id: string) => id === anchors.origin ? "#00814f"
      : id === anchors.destination ? "#df7900" : undefined;
    const cableProperties = (id: string) => ({ cableId: id, selected: Boolean(cableColor(id)), color: cableColor(id) });
    const features: GeoJSON.Feature[] = [{ type: "Feature", id: inventory.id, geometry: inventory.geometry, properties: cableProperties(inventory.id) }];
    nearby.forEach(cable => {
      if (cable.geometry && cable.id !== inventory.id) features.push({
        type: "Feature", id: cable.id, geometry: cable.geometry, properties: cableProperties(cable.id),
      });
    });
    plan?.spans.forEach(span => {
      const cable = plan.cables.find(item => item.id === span.cableId);
      if (!cable) return;
      const [low, high] = [span.from.meters, span.to.meters].sort((a, b) => a - b);
      const coordinates = clipLineByDistance(cable.geometry.coordinates, low, high);
      if (coordinates) features.push({ type: "Feature", geometry: { type: "LineString", coordinates },
        properties: { route: true, selected: true, color: "#683ab7" } });
    });
    (instance.current.getSource("corridor") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
    const markers = points.map(point => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "core-corridor-marker";
      if (loadedFeatures === deviceFeatures && !visibleIcons.has(point.key)) button.classList.add("is-fallback");
      const index = route.findIndex(item => item.key === point.key);
      const anchor = point.key === anchors.A ? "A" : point.key === anchors.B ? "B" : undefined;
      const label = anchor ?? (index > 0 && index < route.length - 1 ? junctionLabel(point, index) : "");
      const mandatoryTermination = point.required && point.terminationStatus === "termination";
      if (anchor) button.dataset.kind = anchor;
      else if (mandatoryTermination || label.startsWith("T")) button.dataset.kind = "termination";
      else if (label) button.dataset.kind = "junction";
      if (label || mandatoryTermination) {
        const badge = document.createElement("span");
        badge.className = "core-corridor-marker-badge";
        badge.setAttribute("aria-hidden", "true");
        badge.textContent = label || "T";
        button.append(badge);
      }
      button.title = `${label ? `${label} · ` : ""}${readableAssetName(point.name)} · ${terminationLabels[point.terminationStatus]}`;
      button.setAttribute("aria-label", button.title);
      button.addEventListener("click", () => {
        const mode = pointActions.current.placing;
        if (mode || !anchor) pick.current(point.key, mode);
        setPlacing(undefined);
      });
      const map = instance.current!;
      const original: [number, number] = [point.longitude, point.latitude];
      const marker = new Marker({ element: button }).setLngLat(original).addTo(map);
      if (anchor && !pending) {
        let gesture: { id: number; x: number; y: number; offsetX: number; offsetY: number; moved: boolean } | undefined;
        const localPoint = (event: PointerEvent) => {
          const box = map.getContainer().getBoundingClientRect();
          return { x: event.clientX - box.left, y: event.clientY - box.top };
        };
        button.addEventListener("pointerdown", event => {
          if (event.button !== 0 || !event.isPrimary) return;
          const position = map.project(original);
          const { x, y } = localPoint(event);
          gesture = { id: event.pointerId, x, y, offsetX: position.x - x, offsetY: position.y - y, moved: false };
          event.stopPropagation();
          button.setPointerCapture(event.pointerId);
        });
        button.addEventListener("pointermove", event => {
          if (!gesture || gesture.id !== event.pointerId) return;
          const { x, y } = localPoint(event);
          if (!gesture.moved && Math.hypot(x - gesture.x, y - gesture.y) < 4) return;
          gesture.moved = true;
          event.stopPropagation();
          marker.setLngLat(map.unproject([x + gesture.offsetX, y + gesture.offsetY]));
        });
        button.addEventListener("pointerup", event => {
          if (!gesture || gesture.id !== event.pointerId) return;
          const { moved } = gesture;
          gesture = undefined;
          if (!moved) return;
          event.stopPropagation();
          marker.setLngLat(original);
          const { x, y } = localPoint(event);
          snap(anchor, x, y);
        });
        const cancel = () => {
          if (!gesture) return;
          gesture = undefined;
          marker.setLngLat(original);
        };
        button.addEventListener("pointercancel", cancel);
        button.addEventListener("lostpointercapture", cancel);
      }
      return marker;
    });
    return () => markers.forEach(marker => marker.remove());
  }, [inventory, points, route, plan, nearby, ready, visibleIcons, deviceFeatures, loadedFeatures, anchors.A, anchors.B, anchors.origin, anchors.destination, pending]);
  useEffect(() => {
    const map = instance.current;
    if (!ready || !map) return;
    const cable = hoveredCable === inventory.id ? inventory : nearby.find(item => item.id === hoveredCable);
    const source = map.getSource("corridor-hover") as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: cable?.geometry ? [{
      type: "Feature", geometry: cable.geometry, properties: {},
    }] : [] });
  }, [ready, hoveredCable, nearby, inventory]);
  const hoverName = hoverLabel?.id === inventory.id
    ? cableAssetLabel(inventory) : nearby.find(cable => cable.id === hoverLabel?.id)?.name;
  return <div className="core-corridor-map-wrap">
    <div className="map-core-canvas" ref={canvas} role="region" aria-label="Peta pemilihan ruas core" />
    {hoverLabel && hoverName && <div className="core-corridor-hover-label"
      style={{ left: hoverLabel.x, top: hoverLabel.y, transform: hoverLabel.y > 110 ? "translateY(calc(-100% - 8px))" : "translateY(12px)" }}>
      {hoverLabel.count > 1 ? `${hoverLabel.count} kabel di sini · Klik untuk memilih` : readableAssetName(hoverName)}
    </div>}
    <div className="core-corridor-floating" role="group" aria-label="Pindahkan titik pada peta">
      {(["A", "B"] as const).map(side => <button key={side} type="button" className="btn btn-sm btn-light"
        aria-pressed={placing === side} disabled={!ready || pending}
        onClick={() => { setPlacing(side); setHint(`Klik ikon perangkat untuk menempatkan ${side}.`); }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ side, x: event.clientX, y: event.clientY });
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setDrag({ side, x: event.clientX, y: event.clientY });
        }}
        onPointerCancel={() => setDrag(undefined)}
        onPointerUp={event => {
          setDrag(undefined);
          const box = canvas.current?.getBoundingClientRect();
          const button = event.currentTarget.getBoundingClientRect();
          if (!box || (event.clientX >= button.left && event.clientX <= button.right &&
            event.clientY >= button.top && event.clientY <= button.bottom)) return;
          event.preventDefault();
          snap(side, event.clientX - box.left, event.clientY - box.top);
        }}>
        <strong>{side}</strong> {side === "A" ? "Titik awal" : "Titik akhir"}
      </button>)}
    </div>
    {drag && <span aria-hidden="true" className="core-corridor-drag-label"
      style={{ left: drag.x, top: drag.y }}>{drag.side}</span>}
    {hint && <p className="small mb-0 mt-2" role="status">{hint}</p>}
  </div>;
}

export function CoreCorridorEditor({ inventory, coreNumber, admin, onCancel, onDirty, onSaved, onOriginNameChange }: {
  coreNumber: number;
  inventory: CableInventory; admin: boolean; onCancel: () => void; onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onOriginNameChange: (name?: string) => void;
}) {
  const [from, setFrom] = useState("");
  const [originId, setOriginId] = useState(inventory.id);
  const [originName, setOriginName] = useState(cableAssetLabel(inventory));
  useEffect(() => {
    onOriginNameChange(originName);
    return () => onOriginNameChange(undefined);
  }, [originName, onOriginNameChange]);
  const [to, setTo] = useState("");
  const [lanes, setLanes] = useState(1);
  const [choices, setChoices] = useState<Record<number, number[]>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [closureMode, setClosureMode] = useState(false);
  const [splitterMode, setSplitterMode] = useState(false);
  const [splitterDirty, setSplitterDirty] = useState(false);
  const [portMode, setPortMode] = useState(false);
  const [portChoices, setPortChoices] = useState<Record<string, PortChoice | null>>({});
  const [closureChoices, setClosureChoices] = useState<Record<string, ClosureAction>>({});
  const [downstreamId, setDownstreamId] = useState("");
  const downstream = useQuery({
    queryKey: ["core-corridor", downstreamId],
    queryFn: () => api<Corridor>(`/assets/${encodeURIComponent(downstreamId)}/cores/corridor`),
    enabled: Boolean(downstreamId),
  });
  const spanControls = useRef(new Map<number, HTMLElement>());
  const [reviewRevision, setReviewRevision] = useState<string>();
  const query = useQuery({
    queryKey: ["core-corridor", originId], queryFn: () => api<Corridor>(`/assets/${originId}/cores/corridor`),
  });
  const [destinationId, setDestinationId] = useState(inventory.id);
  const [destinationName, setDestinationName] = useState(cableAssetLabel(inventory));
  const [viewport, setViewport] = useState("");
  const [overlap, setOverlap] = useState<string[]>([]);
  const [hoveredCable, setHoveredCable] = useState<string>();
  const [routeId, setRouteId] = useState("");
  const originPoints = query.data?.points ?? emptyPoints;
  const destination = useQuery({
    queryKey: ["core-corridor", destinationId],
    queryFn: () => api<Corridor>(`/assets/${destinationId}/cores/corridor`),
    enabled: destinationId !== originId,
  });
  const destinationPoints = destinationId === originId ? originPoints : destination.data?.points ?? emptyPoints;
  const cableQuery = useQuery({
    queryKey: ["core-corridor-nearby", viewport],
    queryFn: ({ signal }) => api<NearbyCable[]>(`/assets/map?view=geometry&segmentsOnly=true&zoom=16&bbox=${viewport}`, { signal }).then(cables => cables.map(cable => ({ ...cable, name: cableAssetLabel(cable) }))),
    enabled: Boolean(viewport), placeholderData: previous => previous,
  });
  const near = cableQuery.data ?? emptyNearby;
  const start = originPoints.find(point => point.key === from);
  const end = destinationPoints.find(point => point.key === to);
  const pathQuery = useQuery({
    queryKey: ["core-corridor-plan", originId, from, destinationId, to],
    queryFn: ({ signal }) => api<RoutePlan[]>(`/assets/${originId}/cores/corridor?${new URLSearchParams({ from, destinationId, to })}`, { signal }),
    enabled: Boolean(start && end && start.id !== end.id),
  });
  const plan = pathQuery.data?.find(item => item.id === routeId) ?? pathQuery.data?.[0];
  const cableById = new Map(plan?.cables.map(cable => [cable.id, cable]));
  const spans = (plan?.spans ?? []).map((span, index) => ({ ...span, index }));
  const route = useMemo(() => {
    const mark = (point: Point, cableId: string) => ({ ...point, key: `${cableId}|${point.key}` });
    const first = plan?.spans[0];
    return first ? [mark(first.from, first.cableId), ...plan.spans.map(span => mark(span.to, span.cableId))]
      : [...(start ? [mark(start, originId)] : []), ...(end ? [mark(end, destinationId)] : [])];
  }, [plan, start, end, originId, destinationId]);
  const points = useMemo(() => [
    ...originPoints.map(point => ({ ...point, key: `${originId}|${point.key}` })),
    ...(destinationId === originId ? [] : destinationPoints.map(point => ({ ...point, key: `${destinationId}|${point.key}` }))),
  ], [originPoints, originId, destinationId, destinationPoints]);
  const mapPoints = useMemo(() => [...new Map([...points, ...route].map(point => [point.key, point])).values()], [points, route]);
  const numbers = Array.from({ length: lanes }, (_, index) => index);
  const spanChoices = spans.map(({ index }) => numbers.map(lane => choices[index]?.[lane] ??
    (index === 0 && lane === 0 && originId === inventory.id ? coreNumber : 0)));
  const actionOptions = spans.slice(0, -1).map((span, index): ClosureAction[] => {
    const next = spans[index + 1];
    const different = span.cableId !== next.cableId;
    const both = (kind: string) => cableById.get(span.cableId)?.mancoreKind === kind && cableById.get(next.cableId)?.mancoreKind === kind;
    if (isClosurePoint(span.to)) {
      return different
        ? ["splice", "divert", ...(both("wholesale") && !span.to.key.startsWith("R:") && !next.from.key.startsWith("R:") ? ["jumper" as const] : [])]
        : ["splice", "pass-through", "cut", "repair"];
    }
    return different && both("ftth") && span.to.key.startsWith("R:") && !next.from.key.startsWith("R:") ? ["tap", "tap-cut"] : [];
  });
  const canRecordClosure = actionOptions.some(options => options.length > 0);
  const editingClosure = closureMode && canRecordClosure;
  const canRecordPorts = Boolean(spans.at(-1)?.to.portDevice || spans.slice(0, -1).some(span => span.to.portDevice));
  const editingPorts = portMode && canRecordPorts;
  const choosePort = (key: string, choice: PortChoice | null) => {
    setPortChoices(previous => ({ ...previous, [key]: choice }));
    setConfirmed(false);
  };
  const portComplete = (point: Point, choice: PortChoice) => Boolean(choice.port.trim() &&
    (point.portDevice?.capacity || choice.capacity) && (choice.kind !== "wholesale" ||
      (choice.outputPort?.trim() && choice.circuitId?.trim() && (point.portDevice?.capacity || choice.outputCapacity))));
  const validCore = (index: number, number: number) => {
    const { from, to, cableId } = spans[index];
    const data = cableById.get(cableId);
    if (!data?.cores.some(core => core.number === number && (editingClosure || editingPorts || core.available))) return false;
    const low = Math.min(from.meters, to.meters);
    const high = Math.max(from.meters, to.meters);
    return (editingClosure || editingPorts || !data.allocations.some(item => item.number === number && item.start < high && low < item.end)) &&
      !data.records.some(item => item.coreNumber === number && item.side === "R" &&
        item.meters !== null && item.meters > low + 0.1 && item.meters < high - 0.1);
  };
  const junctions = spans.slice(0, -1).map((span, index) => {
    const next = spans[index + 1];
    const side = (point: Point) => point.key.split(":")[0];
    const left = side(span.to) === "R" ? (span.from.meters < span.to.meters ? "toward_A" : "toward_B") : null;
    const right = side(next.from) === "R" ? (next.from.meters < next.to.meters ? "toward_B" : "toward_A") : null;
    const at = (part: RouteSpan, point: Point, number: number, direction: Direction | null) =>
      (cableById.get(part.cableId)?.records ?? []).filter(record => record.coreNumber === number &&
        record.side === side(point) && record.pointId === point.id && (!record.direction || record.direction === direction));
    const represents = (record: Connection, own: Point, peer: Point, cableId: string, number: number, direction: Direction | null, peerDirection: Direction | null) =>
      record.peerId === cableId && record.peerNumber === number && record.peerSide === side(peer) &&
      record.direction === direction && record.peerDirection === peerDirection &&
      record.meters === (side(own) === "R" ? own.meters : null) &&
      record.peerMeters === (side(peer) === "R" ? peer.meters : null);
    return { point: span.to, pairs: numbers.map(lane => {
      const incoming = spanChoices[index][lane];
      const outgoing = spanChoices[index + 1][lane];
      const a = at(span, span.to, incoming, left);
      const b = at(next, next.from, outgoing, right);
      const selected = closureChoices[`${index}:${lane}`];
      const options = actionOptions[index];
      const action = editingClosure ? (options.includes(selected) ? selected : options[0]) : undefined;
      const cutsDownstream = action === "divert" || action === "tap-cut";
      const portKey = `${index}:${lane}`;
      const port = editingPorts && span.to.portDevice ? portChoices[portKey] === null ? undefined : portChoices[portKey] ?? {
        kind: span.to.portDevice.kind === "ODC" ? "dedicated" : "wholesale", port: "",
      } as PortChoice : undefined;
      const skippedPort = Boolean(editingPorts && span.to.portDevice && !port);
      const downstreamPoint = downstream.data?.points.find(point => point.id === span.to.id && /^[AB](?::|$)/u.test(point.key));
      const downstreamRecords = !cutsDownstream ? [] : downstreamId
        ? (downstream.data?.records ?? []).filter(record => record.pointId === span.to.id &&
            record.side === downstreamPoint?.key[0] && record.coreNumber === incoming)
        : left ? at(span, span.to, incoming, left === "toward_A" ? "toward_B" : "toward_A") : [];
      const existing = action !== "cut" && a.length === 1 && b.length === 1 && a[0].groupId === b[0].groupId &&
        (!port || (a[0].portPatch?.kind === port.kind && a[0].portPatch.port === portReference(port.port) &&
          a[0].portPatch.outputPort === portReference(port.kind === "dedicated" ? port.port : port.outputPort) &&
          a[0].portPatch.circuitId === (port.kind === "wholesale" ? port.circuitId?.trim() : undefined))) &&
        represents(a[0], span.to, next.from, next.cableId, outgoing, left, right) &&
        represents(b[0], next.from, span.to, span.cableId, incoming, right, left);
      const sameCore = span.cableId === next.cableId && incoming === outgoing && left && right && left !== right;
      const valid = cutsDownstream ? span.cableId !== next.cableId && Boolean(downstreamId
        ? downstreamPoint && downstream.data?.cores.some(core => core.number === incoming) : left)
        : action === "jumper" ? incoming === outgoing
        : !action || action === "splice" || action === "tap" || Boolean(sameCore);
      const oldDownstream = downstreamRecords.length === 1 && downstreamRecords[0].closureAction === "cut" ? [] : downstreamRecords;
      return { incoming, outgoing, existing, action, port, skippedPort, valid: valid &&
        (!port || Boolean(!left && !right && span.cableId !== next.cableId && portComplete(span.to, port))),
        old: [...(existing || skippedPort ? [] : [...a, ...b]), ...oldDownstream] };
    }) };
  });
  const lastSpan = spans.at(-1);
  const endPorts = editingPorts && lastSpan?.to.portDevice ? numbers.map(lane => {
    const point = lastSpan.to;
    const portKey = `end:${lane}`;
    const choice = portChoices[portKey] === null ? undefined : portChoices[portKey] ?? {
      kind: point.portDevice?.kind === "ODC" ? "spare" : "terminate", port: "",
    } as PortChoice;
    const core = spanChoices.at(-1)?.[lane];
    const old = (cableById.get(lastSpan.cableId)?.records ?? []).filter(record => record.coreNumber === core &&
      record.pointId === point.id && record.side === point.key[0]);
    const reference = cableById.get(lastSpan.cableId)?.portReferences?.find(item => item.coreNumber === core);
    return { choice, reference, old: !choice || (old.length === 1 && old[0].type === "device_port" &&
      old[0].portReference === portReference(choice.port) && old[0].portPatch?.kind === choice.kind) ? [] : old };
  }) : [];
  const replaceGroups = [...new Set([
    ...junctions.flatMap(junction => junction.pairs.flatMap(pair => pair.old.map(item => item.groupId))),
    ...endPorts.flatMap(endPort => endPort.old.map(item => item.groupId)),
  ])];
  const revisions = Object.fromEntries(plan?.cables.map(cable => [cable.id, cable.revision]) ?? []);
  const hasDivert = junctions.some(junction => junction.pairs.some(pair => pair.action === "divert" || pair.action === "tap-cut"));
  const fingerprint = JSON.stringify([plan?.id, revisions]);
  const conflict = reviewRevision !== undefined && reviewRevision !== fingerprint;
  const collision = spans.some(span => Math.abs(span.from.meters - span.to.meters) < 0.1);
  const tooLarge = spans.length > 128 || spans.length * lanes > 4096;
  const incompleteSpans = spanChoices.flatMap((span, index) =>
    new Set(span).size === span.length && span.every(number => validCore(index, number)) ? [] : [index]);
  const complete = spanChoices.length > 0 && !collision && !tooLarge && incompleteSpans.length === 0 &&
    junctions.every(junction => junction.pairs.every(pair => pair.valid)) &&
    endPorts.every(({ choice }) => !choice || Boolean(lastSpan && lastSpan.to.key[0] !== "R" && portComplete(lastSpan.to, choice))) &&
    (!editingPorts || endPorts.some(entry => entry.choice) || junctions.some(junction => junction.pairs.some(pair => pair.port)));
  const awaitingReplacement = replaceGroups.length > 0 && !confirmed;
  const save = useMutation({
    mutationFn: () => api(`/assets/${originId}/cores/corridor`, postJson({
      from, to, destinationId, routeId: plan?.id, revisions, cores: spanChoices, replaceGroups,
      ...(editingClosure ? { closureActions: junctions.map(junction => junction.pairs.map(pair => pair.action)) } : {}),
      ...(editingPorts ? { portActions: {
        junctions: junctions.map(junction => junction.pairs.map(pair => pair.port ?? null)),
        end: numbers.map(lane => endPorts[lane]?.choice ?? null),
      } } : {}),
      ...(hasDivert && downstreamId && downstream.data ? {
        downstreamId, revisions: { ...revisions, [downstreamId]: downstream.data.revision },
      } : {}),
    })),
    onSuccess: onSaved,
    onError: () => setConfirmed(false),
  });
  const stale = conflict || (save.error instanceof ApiError && save.error.status === 409);
  const dirty = splitterDirty || Object.values(choices).some(row => row.some(Boolean));
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const reset = () => { setChoices({}); setClosureChoices({}); setPortChoices({}); setDownstreamId(""); setSplitterMode(false); setConfirmed(false); setReviewRevision(undefined); save.reset(); };
  const setPoint = (side: "from" | "to", value: string) => {
    if (side === "from") setFrom(value); else setTo(value);
    reset();
  };
  const pickPoint = (id: string, side?: "A" | "B") => {
    if (save.isPending || splitterDirty) return;
    const [cable, key] = id.split("|");
    if (side === "A") {
      if (cable === originId && !(cable === destinationId && key === to) && key !== from) setPoint("from", key);
      return;
    }
    if (side === "B") {
      if (cable === destinationId && !(cable === originId && key === from) && key !== to) setPoint("to", key);
      return;
    }
    if (!from && cable === originId) { setPoint("from", key); return; }
    if (cable === destinationId && from) setPoint("to", key);
  };
  const selectCable = (id: string) => {
    if (splitterDirty) return;
    const name = near.find(cable => cable.id === id)?.name ?? (id === originId ? originName : cableAssetLabel(inventory));
    if (id === destinationId) return;
    setDestinationId(id);
    setDestinationName(name);
    setTo(""); setRouteId(""); setOverlap([]); reset();
  };
  const label = (number: number, cableId = inventory.id) => number
    ? coreReference(number, cableById.get(cableId)?.config ?? inventory.config).label : "Belum dipilih";
  const pointLabel = (point: Point) => `${readableAssetName(point.name)} · ${point.meters.toFixed(1)} m · ${terminationLabels[point.terminationStatus]}`;
  return <section className="map-core-editor core-corridor">
    <div>
      <CorridorMap inventory={inventory} points={mapPoints} route={route} plan={plan} nearby={near} onPoint={pickPoint}
        anchors={{ A: from ? `${originId}|${from}` : "", B: to ? `${destinationId}|${to}` : "", origin: originId, destination: destinationId }}
        pending={save.isPending} hoveredCable={hoveredCable} onHoverCable={setHoveredCable}
        onViewport={setViewport} onCable={ids => { if (!save.isPending) { if (ids.length === 1) selectCable(ids[0]); else setOverlap(ids); } }} />
      <div className="core-trace-legend" role="group" aria-label="Legenda peta">
        <span><i className="core-trace-swatch is-selected" aria-hidden="true" />Kabel asal</span>
        <span><i className="core-trace-swatch is-destination" aria-hidden="true" />Kabel tujuan</span>
        <span><i className="core-trace-swatch is-route" aria-hidden="true" />Rute A–B</span>
        <span><i className="core-corridor-legend-termination" aria-hidden="true">T</i>Terminasi wajib</span>
        <span><i className="core-corridor-legend-termination is-junction" aria-hidden="true">S</i>Titik sambung</span>
      </div>
    </div>
    <aside className="map-core-controls" aria-label="Pengaturan ruas">
      <h4 className="h6">Pilih ruas core</h4>
      <p className="small">Pilih A dan B pada kabel yang ingin dihubungkan.</p>
      {query.isPending && <p role="status">Memuat titik kabel…</p>}
      {query.isError && <p role="alert">Titik kabel gagal dimuat. <button type="button" className="btn btn-sm btn-link" onClick={() => void query.refetch()}>Coba lagi</button></p>}
      <fieldset disabled={save.isPending || splitterDirty}>
        <label className="form-label d-block">Kabel asal
          <select className="form-select" value={originId} onChange={event => {
            const id = event.target.value;
            const name = near.find(cable => cable.id === id)?.name ?? cableAssetLabel(inventory);
            setOriginId(id); setOriginName(name); setFrom(""); setTo(""); setRouteId(""); reset();
            setDestinationId(id); setDestinationName(name);
            setOverlap([]); setHoveredCable(undefined);
          }}>
            <option value={inventory.id}>{readableAssetName(cableAssetLabel(inventory))}</option>
            {originId !== inventory.id && !near.some(cable => cable.id === originId) &&
              <option value={originId}>{readableAssetName(originName)}</option>}
            {near.filter(cable => cable.id !== inventory.id).map(cable => <option key={cable.id} value={cable.id}>
              {readableAssetName(cable.name)}
            </option>)}
          </select>
        </label>
        <label className="form-label d-block">Titik awal
          <select className="form-select" value={from} onChange={event => setPoint("from", event.target.value)}>
            <option value="">Pilih titik awal di peta</option>
            {originPoints.map(point => <option key={point.key} value={point.key} disabled={destinationId === originId && point.key === to}>{pointLabel(point)}</option>)}
          </select>
        </label>
        <label className="form-label d-block">Kabel tujuan
          <select className="form-select" value={destinationId} onChange={event => selectCable(event.target.value)}>
            <option value={inventory.id}>{readableAssetName(cableAssetLabel(inventory))}{originId === inventory.id ? " · Kabel asal" : ""}</option>
            {destinationId !== inventory.id && !near.some(cable => cable.id === destinationId) &&
              <option value={destinationId}>{readableAssetName(destinationName)}</option>}
            {near.filter(cable => cable.id !== inventory.id).map(cable => <option key={cable.id} value={cable.id}>
              {readableAssetName(cable.name)}
            </option>)}
          </select>
        </label>
        {overlap.length > 1 && <div className="d-grid gap-1 mb-2">
          <strong className="small">Pilih kabel yang bertumpuk ({overlap.length})</strong>
          {overlap.map(id => <button key={id} type="button" className="btn btn-sm btn-outline-secondary"
            onMouseEnter={() => setHoveredCable(id)} onMouseLeave={() => setHoveredCable(undefined)}
            onFocus={() => setHoveredCable(id)} onBlur={() => setHoveredCable(undefined)}
            onClick={() => { selectCable(id); setOverlap([]); setHoveredCable(undefined); }}>
            {readableAssetName(near.find(cable => cable.id === id)?.name ?? cableAssetLabel(inventory))}
          </button>)}
        </div>}
        <label className="form-label d-block">Titik akhir
          <select className="form-select" value={to} onChange={event => setPoint("to", event.target.value)}>
            <option value="">Pilih titik akhir di peta</option>
            {destinationPoints.map(point => <option key={point.key} value={point.key} disabled={destinationId === originId && point.key === from}>{pointLabel(point)}</option>)}
          </select>
        </label>
        <label className="form-label d-block">Kebutuhan jalur core
          <input className="form-control" type="number" min={1} max={Math.max(1, inventory.totalCores)} value={lanes}
            onChange={event => { setLanes(Math.max(1, Math.min(inventory.totalCores, Math.floor(Number(event.target.value)) || 1))); reset(); }} />
        </label>
      </fieldset>
      {destinationId !== originId && destination.isError && <p role="alert">Gagal memuat titik tujuan. <button type="button" className="btn btn-link btn-sm" onClick={() => void destination.refetch()}>Coba lagi</button></p>}
      {pathQuery.isFetching && start && end && <p role="status">Mencari rute…</p>}
      {pathQuery.isError && <p role="alert">{pathQuery.error.message} <button type="button" className="btn btn-link btn-sm" onClick={() => void pathQuery.refetch()}>Coba lagi</button></p>}
      {pathQuery.isSuccess && !plan && <div className="alert alert-warning py-2 small" role="status">
        <strong>Tidak ditemukan rute yang bisa ditelusuri.</strong>
        {originId === destinationId
          ? <p className="mb-0">Pilih dua posisi berbeda pada kabel ini.</p>
          : <p className="mb-0">ATLAS belum menemukan rangkaian perangkat yang bisa menjadi titik temu dari {readableAssetName(originName)} ke {readableAssetName(destinationName)}. Garis yang berdekatan atau bersilangan saja belum cukup.</p>}
      </div>}
      {start && end && start.id === end.id && <p className="small">Titik A dan B berada di lokasi yang sama. Geser salah satu titik untuk membentuk ruas.</p>}
      {(pathQuery.data?.length ?? 0) > 1 && <label className="d-block mb-3">Rute
        <select className="form-select" value={plan?.id ?? ""} onChange={event => { setRouteId(event.target.value); reset(); }}>
          {pathQuery.data?.map(option => <option key={option.id} value={option.id}>
            {option.spans.flatMap((span, index) => option.spans[index + 1] &&
              option.spans[index + 1].cableId !== span.cableId ? [readableAssetName(span.to.name)] : []).join(" → ") ||
              readableAssetName(option.cables[0]?.name)} · {option.spans.reduce((sum, span) => sum + Math.abs(span.to.meters - span.from.meters), 0).toFixed(0)} m
          </option>)}
        </select>
      </label>}
      {spans.length > 0 && <p className="fw-semibold">{spans.length} ruas · {junctions.length} titik sambung</p>}
      {admin && end && (end.portDevice?.kind === "OTB" || end.portDevice?.kind === "POP" || end.portDevice?.kind === "ODC" ||
        [end.attributes?.Perangkat,end.attributes?.assetKind].some(value =>
          typeof value === "string" && ["ODP","FAT"].includes(value.trim().toUpperCase()))) && destinationId === originId && (
        <button type="button" className="btn btn-outline-primary d-block mb-2" disabled={splitterDirty}
          onClick={() => setSplitterMode(value => !value)}>
          {splitterMode ? "Kembali ke pratinjau ruas" : end.portDevice?.kind === "POP" || end.portDevice?.kind === "OTB"
            ? "Catat jalur hulu FTTH" : `Sambung lewat splitter ${end.portDevice?.kind === "ODC" ? "ODC" : "ODP"}`}
        </button>
      )}
      <button type="button" className="btn btn-outline-secondary" disabled={save.isPending} onClick={onCancel}>Kembali ke penelusuran</button>
    </aside>
    {splitterMode && end ? end.portDevice?.kind === "POP" || end.portDevice?.kind === "OTB"
      ? <OltUplinkEditor key={`${originId}:${end.key}:${coreNumber}`} cableId={originId} coreNumber={coreNumber}
        point={{ ...end, portDevice: end.portDevice }} onDirty={setSplitterDirty} />
      : end.portDevice?.kind === "ODC"
      ? <OdcSplitterEditor key={`${originId}:${end.id}`} feederId={originId}
        odcId={end.id} odcName={readableAssetName(end.name)} onDirty={setSplitterDirty} />
      : <OdpSplitterEditor key={`${originId}:${end.id}`} cableId={originId}
        odpId={end.id} odpName={readableAssetName(end.name)} onDirty={setSplitterDirty} /> :
    <section className="map-core-review" aria-label="Pratinjau sambungan ruas">
      <h5 className="h6">Pratinjau sambungan</h5>
      {!spans.length ? <p className="small mb-0">Pilih titik awal dan akhir untuk melihat rute.</p> : <>
        <p className="small text-body-secondary" role="status">{complete ? "Pilihan core lengkap" : "Rute belum lengkap"} · Belum disimpan</p>
        {collision && <p className="small text-danger">Ada titik wajib yang bertumpuk. Periksa posisi aset sebelum melanjutkan.</p>}
        {tooLarge && <p className="small text-danger">Pilih rute yang lebih pendek atau kurangi jumlah jalur core.</p>}
        <fieldset disabled={save.isPending}>
          {canRecordClosure && <label className="form-check-label mb-2">
            <input type="checkbox" className="form-check-input me-2" checked={editingClosure}
              onChange={event => { setClosureMode(event.target.checked); setPortMode(false); setConfirmed(false); }} />
            Catat tindakan sambungan
          </label>}
          {canRecordPorts && <label className="form-check-label d-block mb-2">
            <input type="checkbox" className="form-check-input me-2" checked={editingPorts}
              onChange={event => { setPortMode(event.target.checked); setClosureMode(false); setConfirmed(false); }} />
            Catat port OTB atau ODC
          </label>}
          {hasDivert && <label className="form-label d-block">Kabel hilir yang diputus
            <select className="form-select form-select-sm" value={downstreamId} onChange={event => {
              setDownstreamId(event.target.value);
              setConfirmed(false);
            }}>
              <option value="">Sisi lanjutan dari kabel asal</option>
              {near.filter(cable => !cableById.has(cable.id)).map(cable => (
                <option key={cable.id} value={cable.id}>{readableAssetName(cable.name)}</option>
              ))}
            </select>
          </label>}
          <ol className="map-core-timeline">
            {spans.map(({ index, from, to, cableId }) => <li key={`${from.key}:${to.key}`}>
              <strong>Ruas {index + 1} · {readableAssetName(cableById.get(cableId)?.name)}<br />{readableAssetName(from.name)} → {readableAssetName(to.name)}</strong>
              <span>{Math.abs(to.meters - from.meters).toFixed(1)} m</span>
              <div ref={element => {
                if (element) spanControls.current.set(index, element);
                else spanControls.current.delete(index);
              }}>
              <SpanCorePicker key={`${from.key}:${to.key}:${lanes}`} cores={cableById.get(cableId)?.cores ?? []}
                config={cableById.get(cableId)?.config ?? inventory.config} value={spanChoices[index]} available={number => validCore(index, number)}
                onChange={next => {
                    setChoices(current => ({ ...current, [index]: next }));
                    setReviewRevision(current => current ?? fingerprint);
                    setConfirmed(false);
                }} />
              </div>
              {junctions[index] && <section className="core-corridor-junction">
                <h6 className="mb-1">{junctionLabel(junctions[index].point, index + 1)} · {readableAssetName(junctions[index].point.name)}</h6>
                <p className="small text-body-secondary mb-1">{terminationLabels[junctions[index].point.terminationStatus]}</p>
                {junctions[index].pairs.some(pair => !pair.existing) &&
                  <span className="badge text-bg-warning mb-1">Sambungan baru</span>}
                {junctions[index].pairs.map(({ incoming, outgoing, existing, old, action, port, skippedPort, valid }, lane) => <div key={lane} className="small">
                  Jalur {lane + 1} · {label(incoming, cableId)} → {label(outgoing, spans[index + 1].cableId)} · {skippedPort ? "Port dilewati" : existing ? "Sudah tercatat" : incoming && outgoing ? "Siap dicatat" : "Pilih core masuk dan keluar"}
                  {action && <label className="form-label d-block my-1">Tindakan jalur {lane + 1}
                    <select className="form-select form-select-sm" value={action} onChange={event => {
                      const value = event.target.value as ClosureAction;
                      setClosureChoices(current => ({ ...current, [`${index}:${lane}`]: value }));
                      setConfirmed(false);
                    }}>
                      {actionOptions[index].map(value => <option key={value} value={value}>{closureLabels[value]}</option>)}
                    </select>
                  </label>}
                  {(action === "divert" || action === "tap-cut") && <div>Sisi hilir yang dipilih akan tercatat Idle + Disconnected.</div>}
                  {(action === "tap" || action === "tap-cut") && <div>Remark tap dicatat pada kabel asal dan kabel cabang.</div>}
                  {editingPorts && to.portDevice && <label className="form-check-label d-block mt-1">
                    <input type="checkbox" className="form-check-input me-2" checked={Boolean(port)}
                      onChange={event => choosePort(`${index}:${lane}`, event.target.checked
                        ? { kind: to.portDevice?.kind === "ODC" ? "dedicated" : "wholesale", port: "" } : null)} />
                    Catat patch untuk jalur {lane + 1}
                  </label>}
                  {port && <>
                    <strong>{port.kind === "dedicated" ? "Patch dedicated tanpa splitter" : "Patch antar-port OTB"}</strong>
                    <PortFields point={to} choice={port} onChange={choice => choosePort(`${index}:${lane}`, choice)} />
                    {!valid && incoming && outgoing && <div className="text-danger">Lengkapi port dan pastikan kedua kabel berakhir di perangkat ini.</div>}
                  </>}
                  {!valid && action && <div className="text-danger">{action === "jumper" ? "Pilih nomor core yang sama di kedua kabel."
                    : action === "divert" || action === "tap-cut"
                    ? "Pilih kabel tujuan berbeda dan pastikan core hilir berada di titik sambung yang sama."
                    : "Pilih core yang sama pada dua sisi kabel di closure."}</div>}
                  {old.map((item, oldIndex) => <p className="mb-1" key={oldIndex}>
                    {item.type === "termination" ? "Terminasi" : "Sambungan lama"} Core {item.coreNumber}
                    {item.peerName ? ` ke ${readableAssetName(item.peerName)} · Core ${item.peerNumber}` : ""} akan dilepas.
                  </p>)}
                </div>)}
                {junctions[index].pairs.some(pair => !pair.incoming || !pair.outgoing) &&
                  <button type="button" className="btn btn-sm btn-outline-secondary mt-1" onClick={() => {
                    const missing = junctions[index].pairs.find(pair => !pair.incoming || !pair.outgoing);
                    const panel = spanControls.current.get(missing?.incoming ? index + 1 : index);
                    panel?.scrollIntoView({ block: "nearest" });
                    panel?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
                  }}>Atur {junctionLabel(junctions[index].point, index + 1)}</button>}
              </section>}
            </li>)}
          </ol>
          {lastSpan && endPorts.length > 0 && <section className="core-corridor-junction mb-2">
            <h6>Port akhir · {readableAssetName(lastSpan.to.name)}</h6>
            {endPorts.map(({ choice, old, reference }, lane) => <div className="small" key={lane}>
              <label className="form-check-label d-block mt-1">
                <input type="checkbox" className="form-check-input me-2" checked={Boolean(choice)}
                  onChange={event => choosePort(`end:${lane}`, event.target.checked
                    ? { kind: lastSpan.to.portDevice?.kind === "ODC" ? "spare" : "terminate", port: "" } : null)} />
                Jalur {lane + 1} · {label(spanChoices.at(-1)?.[lane] ?? 0, lastSpan.cableId)} · {lastSpan.to.portDevice?.kind === "ODC" ? "Spare ODC · Idle + Terminated" : "Terminasi OTB"}
              </label>
              {choice?.kind === "terminate" && reference && (
                <div className="text-body-secondary">
                  {[reference.olt && `OLT ${reference.olt}`, reference.pon && `Port OLT/PON ${reference.pon}`,
                    reference.ratio && `Rasio OLT ${reference.ratio}`, reference.otbType,
                    reference.otbPort && `Port OTB KMZ ${reference.otbPort}`].filter(Boolean).join(" · ")}
                </div>
              )}
              {choice && <PortFields point={lastSpan.to} choice={choice} onChange={value => choosePort(`end:${lane}`, value)} />}
              {old.map(item => <p className="mb-1" key={item.groupId}>
                Catatan lama{item.portReference ? ` pada port ${item.portReference}` : ""} akan dilepas.
              </p>)}
            </div>)}
          </section>}
          {replaceGroups.length > 0 && <label className="form-check-label small">
            <input type="checkbox" className="form-check-input me-2" checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)} />Saya setuju mengganti catatan lama yang ditampilkan.
          </label>}
        </fieldset>
        {admin && !save.isPending && <div className="small mt-2" role="status">
          {stale ? "Data rute berubah. Muat ulang dan tinjau pilihan core."
            : query.isFetching || pathQuery.isFetching ? "Sedang memperbarui data rute…"
            : collision ? "Ada titik wajib pada posisi yang sama. Pilih rute atau titik lain."
            : tooLarge ? "Pilih rute yang lebih pendek atau kurangi jumlah jalur core."
            : incompleteSpans.length ? <>
              Lengkapi pilihan core di ruas {incompleteSpans.map(index => index + 1).join(", ")}.{" "}
              <button type="button" className="btn btn-link btn-sm p-0"
                onClick={() => {
                  const controls = spanControls.current.get(incompleteSpans[0]);
                  controls?.scrollIntoView({ block: "center" });
                  controls?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
                }}>Ke ruas {incompleteSpans[0] + 1}</button>
            </> : awaitingReplacement ? "Centang persetujuan penggantian catatan lama di atas."
            : reviewRevision === undefined ? "Tinjau dan pilih core untuk setiap ruas." : null}
        </div>}
        {admin && <button type="button" className="btn btn-primary d-block mt-2" disabled={!complete ||
          reviewRevision === undefined || awaitingReplacement || save.isPending || stale || query.isFetching || pathQuery.isFetching}
          onClick={() => save.mutate()}>{save.isPending ? "Menyimpan…" : editingClosure ? "Simpan tindakan closure" : editingPorts ? "Simpan sambungan port" : "Simpan rute core"}</button>}
        {!admin && <p className="small text-body-secondary mb-0">Hanya admin yang dapat menyimpan sambungan beberapa ruas.</p>}
      </>}
      {(save.isError || conflict) && <p className="small text-danger mt-2 mb-0" role="alert">
        {conflict ? "Data kabel berubah. Tinjau ulang pilihan." : save.error?.message}
        {stale && <button type="button" className="btn btn-sm btn-link" onClick={() => { reset(); void Promise.all([query.refetch(), pathQuery.refetch()]); }}>Muat ulang</button>}
      </p>}
    </section>}
  </section>;
}
