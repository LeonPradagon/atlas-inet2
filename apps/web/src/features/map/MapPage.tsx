import { notify } from "../../components/Snackbar";
import { CableInventoryPanel } from "./CableInventoryPanel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  Feature,
  FeatureCollection,
  Geometry,
  LineString,
  Point,
  Polygon,
  Position,
} from "geojson";
import {
  type FilterSpecification,
  type GeoJSONSource,
  FullscreenControl,
  type MapLayerMouseEvent,
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useMemo, useRef, useState } from "react";
import { TablePagination } from "../../components/TablePagination";
import { DetailTable } from "../../components/DetailTable";
import { MancoreDialog, type MancoreFilter, type MancoreUsage } from "./MancoreDialog";
import { CoreSegmentMap } from "./CoreSegmentMap";
import { WholesaleCircuitList, type CircuitTrack } from "./WholesaleCircuitList";
import { PageHeader } from "../../components/PageHeader";
import {
  api,
  type Booking,
  type NetworkAsset,
  type NetworkAssetPage,
  networkQueryKeys,
} from "../../lib/api";
import {
  describeCableEndpoints,
  type TerminationPlan,
} from "../analysis/terminationPlan";
import {
  addAtlasMapIcons,
  assetFeatures,
  assetIconCategory,
  cableLengthMeters,
  legendStyle,
  loadNetworkMapIcons,
  networkDeviceIconSize,
} from "./networkMap";
import { registerSatelliteTiles } from "./satelliteTiles";
import { assetDetailTitle } from "./assetDetailTitle";

type Coordinate = [number, number];
const indonesiaBounds: [[number, number], [number, number]] = [
  [94, -12],
  [142, 7],
];
type MapProvinceOption = {
  code: string;
  name: string;
  assetCount: number;
  folderCount: number;
  bounds: [number, number, number, number] | null;
};
type CoreSide = "A" | "B";
type CorePosition = CoreSide | "R";
type CoreEndRecord = {
  nodeAssetId: string | null;
  nodeAssetName: string | null;
  nodeAssetType: string | null;
  longitude: number | string | null;
  latitude: number | string | null;
  verificationStatus: "confirmed" | "needs_review" | null;
  endpointSource: string | null;
  endpointNote: string | null;
  connectionType: "splice" | "termination" | "device_port" | null;
  peerSegmentId: string | null;
  peerSegmentName: string | null;
  peerCoreNumber: number | null;
  peerSide: CorePosition | null;
  peerRouteMeasureM: number | string | null;
  peerRoutePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionGroupId: string | null;
  portReference: string | null;
  connectionVerificationStatus: "confirmed" | "needs_review" | null;
  connectionSource: string | null;
  connectionNote: string | null;
};
type MidspanConnectionRecord = {
  id: string;
  nodeAssetId: string;
  nodeAssetName: string;
  nodeAssetType: string | null;
  routeMeasureM: number | string;
  routePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionType: "splice" | "termination" | "device_port";
  peerSegmentId: string | null;
  peerSegmentName: string | null;
  peerCoreNumber: number | null;
  peerSide: CorePosition | null;
  peerRouteMeasureM: number | string | null;
  peerRoutePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionGroupId: string;
  portReference: string | null;
  verificationStatus: "confirmed" | "needs_review";
  source: string;
  note: string;
};
type CoreItem = {
  coreNumber: number;
  status: "Available" | "Booked" | "Used";
  endA: CoreEndRecord | null;
  endB: CoreEndRecord | null;
  midspanConnections: MidspanConnectionRecord[];
  legacyConnectedAssetId: string | null;
  legacyConnectedAssetName: string | null;
  legacyConnectedSide: CoreSide | "R" | null;
  customer?: string;
  picCustomer?: string;
  picPresales?: string;
  expiresAt?: string;
};
type MapProvinceResponse = {
  items: MapProvinceOption[];
};
type MapImportPackage = {
  id: string;
  name: string;
  importedCount: number;
  segmentCount: number;
  ftthFolderCount: number;
  folderPaths: string[];
  companies: string[];
  provinceCodes: string[];
  bounds?: [number, number, number, number] | null;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
};
type RouteLine = Feature<
  LineString,
  {
    id: string;
    name: string;
    status: "preview" | "saved";
  }
>;
type SelectMode = "idle" | "start" | "waypoint" | "end";
const networkXlsxHeaders = [
  "Nama",
  "Tipe Aset",
  "Area",
  "Tipe Kabel",
  "Jumlah Core",
  "Metode Instalasi",
  "Sisi Jalan",
  "Tinggi Tiang",
  "Nomor Tiang",
  "ODC",
  "ODP",
  "Geometry GeoJSON",
];
async function buildNetworkWorkbook(assets: NetworkAsset[] = []) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const data = workbook.addWorksheet("Data Jaringan");
  data.addRow(networkXlsxHeaders);
  data.columns = [
    { width: 32 },
    { width: 16 },
    { width: 22 },
    { width: 20 },
    { width: 14 },
    { width: 20 },
    { width: 14 },
    { width: 14 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 68 },
  ];
  data.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  data.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF3454D1" },
  };
  for (const asset of assets) {
    if (!asset.geometry) {
      continue;
    }
    data.addRow([
      asset.name,
      asset.assetType === "segment" ? "Segmen" : "Aset",
      asset.area,
      asset.cableType,
      asset.totalCores,
      asset.installation,
      asset.side,
      asset.poleHeight,
      asset.pole,
      asset.odc,
      asset.odp,
      JSON.stringify(asset.geometry),
    ]);
  }
  const guide = workbook.addWorksheet("Petunjuk");
  guide.addRows([
    ["Impor Jaringan ATLAS"],
    [
      "Isi satu baris untuk setiap aset. Kolom Nama dan Geometry GeoJSON wajib.",
    ],
    [
      "Tipe Aset: Segmen untuk kabel, Aset untuk tiang/ODC/ODP. Jika kosong, tipe geometri menentukan jenis.",
    ],
    [
      "Geometry GeoJSON wajib berupa geometri GeoJSON; semua koordinat memakai urutan longitude, latitude.",
    ],
    ['Contoh titik: {"type":"Point","coordinates":[106.8,-6.2]}'],
    [
      'Contoh kabel: {"type":"LineString","coordinates":[[106.8,-6.2],[106.81,-6.21]]}',
    ],
    [
      "Jumlah Core berupa bilangan 0–4096. Metode Instalasi: Aerial atau Burial. Sisi Jalan: Kiri atau Kanan.",
    ],
    ["Tinggi Tiang: 7 m atau 9 m. Ukuran file maksimal 10 MB dan 10.000 aset."],
  ]);
  guide.getColumn(1).width = 112;
  return workbook;
}
function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function xmlEscape(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/gu,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[char]!
  );
}
function kmlCoordinate(position: Position) {
  return position.join(",");
}
function kmlCoordinates(positions: Position[]) {
  return positions.map(kmlCoordinate).join(" ");
}
function kmlPolygon(rings: Position[][]) {
  const [outer, ...inner] = rings;
  if (!outer) {
    return "";
  }
  const ring = (points: Position[]) =>
    `<LinearRing><coordinates>${kmlCoordinates(points)}</coordinates></LinearRing>`;
  return `<Polygon><outerBoundaryIs>${ring(outer)}</outerBoundaryIs>${inner.map((points) => `<innerBoundaryIs>${ring(points)}</innerBoundaryIs>`).join("")}</Polygon>`;
}
function kmlGeometry(geometry: Geometry): string {
  switch (geometry.type) {
    case "Point":
      return `<Point><coordinates>${kmlCoordinate(geometry.coordinates)}</coordinates></Point>`;
    case "MultiPoint":
      return `<MultiGeometry>${geometry.coordinates.map((coordinates) => kmlGeometry({ type: "Point", coordinates })).join("")}</MultiGeometry>`;
    case "LineString":
      return `<LineString><coordinates>${kmlCoordinates(geometry.coordinates)}</coordinates></LineString>`;
    case "MultiLineString":
      return `<MultiGeometry>${geometry.coordinates.map((coordinates) => kmlGeometry({ type: "LineString", coordinates })).join("")}</MultiGeometry>`;
    case "Polygon":
      return kmlPolygon(geometry.coordinates);
    case "MultiPolygon":
      return `<MultiGeometry>${geometry.coordinates.map(kmlPolygon).join("")}</MultiGeometry>`;
    case "GeometryCollection":
      return `<MultiGeometry>${geometry.geometries.map(kmlGeometry).join("")}</MultiGeometry>`;
  }
}
function networkKml(assets: NetworkAsset[]) {
  const placemarks = assets
    .flatMap((asset) => {
      if (!asset.geometry) {
        return [];
      }
      const fields: Array<[string, unknown]> = [
        ["asset_type", asset.assetType],
        ["area", asset.area],
        ["source", asset.source],
        ["cable_type", asset.cableType],
        ["total_cores", asset.totalCores],
        ["installation", asset.installation],
        ["side", asset.side],
        ["pole", asset.pole],
        ["pole_height", asset.poleHeight],
        ["odc", asset.odc],
        ["odp", asset.odp],
      ];
      const data = fields
        .filter(
          ([, value]) => value !== null && value !== undefined && value !== ""
        )
        .map(
          ([name, value]) =>
            `<Data name="${name}"><value>${xmlEscape(value)}</value></Data>`
        )
        .join("");
      return [
        `<Placemark><name>${xmlEscape(asset.name)}</name><ExtendedData>${data}</ExtendedData>${kmlGeometry(asset.geometry)}</Placemark>`,
      ];
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>ATLAS - Data Jaringan</name>${placemarks}</Document></kml>`;
}
function ftthDesignGroupId(asset: NetworkAsset) {
  if (typeof asset.attributes?.ftthDesignId === "string") {
    return asset.attributes.ftthDesignId;
  }
  return asset.attributes?.source === "ftth-design" && asset.createdAt
    ? `legacy:${asset.createdAt}`
    : undefined;
}
function iconPreview(category: string) {
  const shapes: Record<string, string> = {
    POLE: "shaded_dot.png",
    POP: "arrow.png",
    OLT: "arrow.png",
    OTB: "arrow.png",
    ODC: "square.png",
    ODP: "triangle.png",
    JC: "forbidden.png",
    SLACK: "target.png",
    HANDHOLE: "square.png",
    MANHOLE: "square.png",
  };
  if (shapes[category]) {
    return (
      <img
        alt=""
        className="map-icon-preview"
        height={18}
        src={`https://maps.google.com/mapfiles/kml/shapes/${shapes[category]}`}
        width={18}
      />
    );
  }
  const icons: Record<string, [string, string]> = {
    OLT: ["bi-hdd-network-fill", "#2864d7"],
    OTB: ["bi-box-fill", "#00aabb"],
    ODC: ["bi-square-fill", "#f28c28"],
    ODP: ["bi-triangle-fill", "#8b4513"],
    POLE: ["bi-signpost-2-fill", "#c5a900"],
    JC: ["bi-record-circle-fill", "#f28c28"],
    HANDHOLE: ["bi-square-fill", "#8993a3"],
    MANHOLE: ["bi-square-fill", "#202124"],
    POP: ["bi-arrow-up-right-circle-fill", "#e8b500"],
    ODF: ["bi-grid-3x3-gap-fill", "#684fc7"],
    SLACK: ["bi-bullseye", "#e53935"],
    FDT: ["bi-diagram-3-fill", "#e75b3c"],
    OFP: ["bi-box-fill", "#178c80"],
    "TERMINAL BOX": ["bi-box-fill", "#3280c8"],
    LAINNYA: ["bi-geo-alt-fill", "#3454d1"],
  };
  const [icon, color] = icons[category] ?? ["bi-geo-alt-fill", "#3454d1"];
  return (
    <i
      aria-hidden="true"
      className={`bi ${icon} map-icon-preview`}
      style={{ color }}
    />
  );
}
const lineCollection = (
  features: Feature<Geometry, Record<string, unknown>>[]
): FeatureCollection<Geometry, Record<string, unknown>> => ({ type: "FeatureCollection", features });
const routeCollection = (
  features: RouteLine[]
): FeatureCollection<LineString> => ({ type: "FeatureCollection", features });
const pointCollection = (points: Coordinate[]): FeatureCollection<Point> => ({
  type: "FeatureCollection",
  features: points.map((coordinates, index) => ({
    type: "Feature",
    properties: { index },
    geometry: { type: "Point", coordinates },
  })),
});
function addBoundsCoordinates(bounds: LngLatBounds, coordinates: unknown) {
  if (!Array.isArray(coordinates)) {
    return;
  }
  if (
    typeof coordinates[0] === "number" &&
    typeof coordinates[1] === "number"
  ) {
    bounds.extend([coordinates[0], coordinates[1]]);
  } else {
    for (const entry of coordinates) {
      addBoundsCoordinates(bounds, entry);
    }
  }
}
function geometryBounds(geometry: Geometry, bounds: LngLatBounds) {
  if (geometry.type === "GeometryCollection") {
    for (const child of geometry.geometries) {
      geometryBounds(child, bounds);
    }
  } else {
    addBoundsCoordinates(bounds, geometry.coordinates);
  }
}
function pointCandidatesAtCursor(
  map: MapLibreMap,
  point: { x: number; y: number }
) {
  const features = map.queryRenderedFeatures([point.x, point.y], {
    layers: ["network-icons"],
  });
  const points = features.filter(
    (
      feature
    ): feature is (typeof features)[number] & {
      geometry: Point;
    } => feature.geometry.type === "Point"
  );
  const uniquePoints = new Map<string, (typeof points)[number]>();
  for (const feature of points) {
    const id = String(feature.properties?.id ?? feature.id ?? "");
    if (id && !uniquePoints.has(id)) {
      uniquePoints.set(id, feature);
    }
  }
  const sorted = [...uniquePoints.values()].sort((a, b) => {
    const distance = (feature: (typeof points)[number]) => {
      const projected = map.project(feature.geometry.coordinates as Coordinate);
      return (projected.x - point.x) ** 2 + (projected.y - point.y) ** 2;
    };
    return distance(a) - distance(b);
  });
  const closest = sorted[0];
  if (!closest) {
    return [];
  }
  const closestPoint = map.project(closest.geometry.coordinates as Coordinate);
  const closestDistance = Math.hypot(
    closestPoint.x - point.x,
    closestPoint.y - point.y
  );
  // Keep the chooser focused on icons that actually overlap the click. The
  // invisible 18px hit circles included many nearby assets at this map scale.
  const overlapDistance = closestDistance + 6;
  return sorted.filter((feature) => {
    const projected = map.project(feature.geometry.coordinates as Coordinate);
    return (
      Math.hypot(projected.x - point.x, projected.y - point.y) <=
      overlapDistance
    );
  });
}
function pointFeatureAtCursor(
  map: MapLibreMap,
  point: {
    x: number;
    y: number;
  }
) {
  const features = map
    .queryRenderedFeatures([point.x, point.y], { layers: ["network-icons"] })
    .filter(
      (
        feature
      ): feature is typeof feature & {
        geometry: Point;
      } => feature.geometry.type === "Point"
    );
  return features.sort((a, b) => {
    const distance = (feature: typeof a) => {
      const projected = map.project(feature.geometry.coordinates as Coordinate);
      return (projected.x - point.x) ** 2 + (projected.y - point.y) ** 2;
    };
    return distance(a) - distance(b);
  })[0];
}
function firstCoordinate(geometry: NetworkAsset["geometry"]): Coordinate {
  if (!geometry) {
    return [106.79, -6.26];
  }
  if (geometry.type === "Point") {
    return geometry.coordinates as Coordinate;
  }
  if (geometry.type === "LineString") {
    return geometry.coordinates[0] as Coordinate;
  }
  if (geometry.type === "MultiLineString") {
    return (geometry.coordinates[0]?.[0] as Coordinate) ?? [106.79, -6.26];
  }
  if (geometry.type === "Polygon") {
    return (geometry.coordinates[0]?.[0] as Coordinate) ?? [106.79, -6.26];
  }
  if (geometry.type === "MultiPoint") {
    return (geometry.coordinates[0] as Coordinate) ?? [106.79, -6.26];
  }
  if (geometry.type === "MultiPolygon") {
    return (geometry.coordinates[0]?.[0]?.[0] as Coordinate) ?? [106.79, -6.26];
  }
  const child = geometry.geometries.find(
    (item) => item.type !== "GeometryCollection"
  );
  return child ? firstCoordinate(child) : [106.79, -6.26];
}
function cableCoordinates(
  geometry: LineString | { type: "MultiLineString"; coordinates: Position[][] }
) {
  return geometry.type === "LineString"
    ? [geometry.coordinates]
    : geometry.coordinates;
}
function coordinateDistanceMeters(a: Position, b: Position) {
  const radians = Math.PI / 180;
  const latitudeA = a[1] * radians;
  const latitudeB = b[1] * radians;
  const latitudeDelta = (b[1] - a[1]) * radians;
  const longitudeDelta = (b[0] - a[0]) * radians;
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitudeA) *
      Math.cos(latitudeB) *
      Math.sin(longitudeDelta / 2) ** 2;
  return (
    6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
  );
}
function coordinateAlongCable(
  lines: Position[][],
  fraction: number
): Coordinate | null {
  const segments = lines.flatMap((line) =>
    line.slice(1).map((end, index) => ({ start: line[index], end }))
  );
  const lengths = segments.map(({ start, end }) =>
    coordinateDistanceMeters(start, end)
  );
  const totalLength = lengths.reduce((total, length) => total + length, 0);
  if (!totalLength) {
    return null;
  }
  let remaining = totalLength * fraction;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const length = lengths[index];
    if (!(segment && length)) {
      continue;
    }
    if (remaining <= length) {
      const ratio = remaining / length;
      return [
        segment.start[0] + (segment.end[0] - segment.start[0]) * ratio,
        segment.start[1] + (segment.end[1] - segment.start[1]) * ratio,
      ];
    }
    remaining -= length;
  }
  const last = segments.at(-1)?.end;
  return last ? [last[0], last[1]] : null;
}
function bearingDegrees(from: Coordinate, to: Coordinate) {
  const radians = Math.PI / 180;
  const latitudeFrom = from[1] * radians;
  const latitudeTo = to[1] * radians;
  const longitudeDelta = (to[0] - from[0]) * radians;
  const y = Math.sin(longitudeDelta) * Math.cos(latitudeTo);
  const x =
    Math.cos(latitudeFrom) * Math.sin(latitudeTo) -
    Math.sin(latitudeFrom) * Math.cos(latitudeTo) * Math.cos(longitudeDelta);
  return (Math.atan2(y, x) / radians + 360) % 360;
}
function matchesAssetSearch(asset: NetworkAsset, query: string) {
  if (!query) {
    return true;
  }
  const searchable = [
    asset.id,
    asset.name,
    asset.area,
    asset.cableType,
    asset.assetType,
    asset.pole,
    asset.odc,
    asset.odp,
    ...Object.entries(asset.attributes ?? {})
      .flatMap(([key, value]) => [key, value])
      .filter(
        (value) => typeof value === "string" || typeof value === "number"
      ),
  ]
    .map((value) => String(value ?? "").toLocaleLowerCase("id-ID"))
    .join(" ");
  return query.split(/[\s_-]+/u).filter(Boolean).every((term) => searchable.includes(term));
}
type AssetListTab = "cables" | "network";
function cableFamily(asset: NetworkAsset) {
  const value =
    `${asset.cableType ?? ""} ${asset.name} ${asset.attributes?.routeType ?? ""}`.toLocaleUpperCase(
      "id-ID"
    );
  if (value.includes("FEEDER") || value.includes("FDR")) {
    return "feeder";
  }
  if (value.includes("BACKBONE") || value.includes("BB_")) {
    return "backbone";
  }
  if (
    value.includes("SUB-DISTRIBUSI") ||
    value.includes("SUB DISTRIBUSI") ||
    value.includes("BRENCH")
  ) {
    return "sub-distribusi";
  }
  if (
    value.includes("DISTRIBUSI") ||
    value.includes("DST_") ||
    value.includes("DTB_")
  ) {
    return "distribusi";
  }
  return "lainnya";
}
function networkAssetKind(asset: NetworkAsset) {
  const value =
    `${asset.attributes?.assetKind ?? ""} ${asset.name}`.toLocaleUpperCase(
      "id-ID"
    );
  if (value.includes("ODC")) {
    return "odc";
  }
  if (value.includes("ODP")) {
    return "odp";
  }
  if (value.includes("CLOSURE") || value.includes("JC")) {
    return "closure";
  }
  if (value.includes("TIANG") || value.includes("POLE")) {
    return "tiang";
  }
  return "lainnya";
}
function sortCables(a: NetworkAsset, b: NetworkAsset) {
  const priority = (asset: NetworkAsset) =>
    asset.idleCores > 0 ? 0 : 1;
  return priority(a) - priority(b) || a.name.localeCompare(b.name, "id-ID");
}
function SegmentCoreSummary({
  asset,
  inline = false,
}: {
  asset: NetworkAsset;
  inline?: boolean;
}) {
  if (asset.assetType !== "segment") {
    return null;
  }
  if (!asset.totalCores) {
    return <small className="segment-core-empty">Core belum diisi</small>;
  }
  return (
    <span
      className={`segment-core-summary${inline ? " segment-core-summary-inline" : ""}`}
    >
      <span>{asset.totalCores.toLocaleString("id-ID")} total</span>
      <span className="core-used">
        {asset.usedCores.toLocaleString("id-ID")} terpakai
      </span>
      <span className="core-booked">
        {asset.bookedCores.toLocaleString("id-ID")} dibooking
      </span>
      <span className="core-available">
          {asset.idleCores.toLocaleString("id-ID")} tersedia
        </span>
    </span>
  );
}
type SurveyMapRecord = {
  id: string;
  address: string;
  status: string;
  findings?: Record<string, string> | null;
  analysis: {
    latitude?: number;
    longitude?: number;
    distanceMeters?: number | null;
    network?: { name?: string } | null;
    proposal?: {
      kind: string;
      cores: number | null;
      latitude: number;
      longitude: number;
    };
    routeGeometry?: Geometry | null;
    terminationPlan?: TerminationPlan;
  };
};
const surveyStatusLabels: Record<string, string> = {
  WAITING: "Menunggu survei",
  IN_PROGRESS: "Dalam survei",
  REVIEW: "Menunggu verifikasi",
  VERIFIED: "Terverifikasi",
  REVISION: "Perlu revisi",
};
function formatMapCoordinate(latitude: number, longitude: number) {
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}
function getSurveyPhotoLocation(survey: SurveyMapRecord) {
  const latitude = Number(survey.findings?.imageLatitude);
  const longitude = Number(survey.findings?.imageLongitude);
  return survey.findings?.imageLatitude &&
    survey.findings.imageLongitude &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
}
function createSurveyMapPopup(
  title: string,
  facts: Array<[string, string | number | null | undefined]>
) {
  const content = document.createElement("div");
  content.className = "survey-map-popup";
  const heading = document.createElement("header");
  heading.className = "map-asset-popup-header";
  const titleElement = document.createElement("h3");
  titleElement.textContent = title;
  heading.append(titleElement);
  content.append(heading);

  const table = document.createElement("table");
  table.className = "table atlas-detail-table map-asset-popup-table";
  table.setAttribute("aria-label", `Detail ${title}`);
  const body = document.createElement("tbody");
  for (const [label, value] of facts) {
    if (value == null || String(value).trim() === "") {
      continue;
    }
    const row = document.createElement("tr");
    const term = document.createElement("th");
    term.scope = "row";
    term.textContent = label;
    const description = document.createElement("td");
    description.textContent = String(value);
    row.append(term, description);
    body.append(row);
  }
  table.append(body);
  content.append(table);
  return content;
}
function isMapMarkerClickTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest(".maplibregl-marker") !== null;
}
function CableMancoreSummary({ id, total, booked }: { id: string; total: number; booked: number }) {
  const query = useQuery({
    queryKey: ["mancore-usage", id],
    queryFn: ({ signal }) => api<MancoreUsage[]>(`/assets/${encodeURIComponent(id)}/mancore-usage`, { signal }),
  });
  const cores = new Map<string, Set<string>>();
  for (const row of query.data ?? []) {
    if (!row.atlasStatus) continue;
    const key = JSON.stringify([row.tube,row.core]);
    const status = cores.get(key) ?? new Set<string>();
    status.add(row.atlasStatus);
    cores.set(key,status);
  }
  const statuses = [...cores.values()];
  const idle = statuses.filter(status => status.size === 1 && status.has("Idle")).length;
  const used = statuses.filter(status => status.size === 1 && status.has("Used")).length;
  const mixed = statuses.filter(status => status.size > 1).length;
  return <>
    <section aria-label="Ringkasan pemakaian Mancore" className="segment-capacity-summary">
      <div className="capacity-stat"><span>Total kabel</span><b>{total}<small>core</small></b></div>
      <div className="capacity-stat is-used"><span>Terpakai</span><b>{query.data ? used : "—"}<small>core</small></b></div>
      <div className="capacity-stat has-bookings"><span>Dibooking</span><b>{booked}<small>core</small></b></div>
      <div className="capacity-stat is-available"><span>Idle</span><b>{query.data ? idle : "—"}<small>core</small></b></div>
    </section>
    {mixed > 0 && <p className="small mb-1">{mixed} core dengan status berbeda per ruas.</p>}
    {query.isError && <p className="small" role="alert">Pemakaian Mancore gagal dimuat.</p>}
  </>;
}

export function MapPage() {
  const [wholesaleList, setWholesaleList] = useState(false);
  const [wholesaleTrace, setWholesaleTrace] = useState<{ circuit: string; track: CircuitTrack }>();
  const proposalSurveys = useQuery({
    queryKey: ["surveys"],
    queryFn: () =>
      api<SurveyMapRecord[]>("/surveys"),
  });
  const mapProvincesQuery = useQuery({
    queryKey: ["network-map-provinces"],
    queryFn: () =>
      api<MapProvinceResponse>("/assets/provinces", { timeout: 30_000 }),
    retry: 0,
    staleTime: 30_000,
  });
  const mapImportsQuery = useQuery({
    queryKey: ["network-map-imports"],
    queryFn: () => api<MapImportPackage[]>("/assets/imports"),
    staleTime: 30_000,
  });
  const [provinceCode, setProvinceCode] = useState("");
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [pendingImportIds, setPendingImportIds] = useState<string[] | null>(null);
  const [selectedCompanyValue, setSelectedCompanyValue] = useState("");
  const [activeImportId, setActiveImportId] = useState("");
  const [globeEnabled, setGlobeEnabled] = useState(true);
  const [satelliteEnabled, setSatelliteEnabled] = useState(false);
  const previousMapView = useRef<{
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
  } | null>({ center: [118, -2.5], zoom: 5.3, bearing: 0, pitch: 0 });
  const packageMenuRef = useRef<HTMLDetailsElement>(null);
  const [packageMenuOpen, setPackageMenuOpen] = useState(false);
  const [expandedPackageFolders, setExpandedPackageFolders] = useState<ReadonlySet<string>>(new Set());
  const packageBoundsRequest = useRef(0);
  const [fittingPackages, setFittingPackages] = useState(false);
  useEffect(() => {
    const closePackageMenuOnOutsidePointer = (event: PointerEvent) => {
      const menu = packageMenuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", closePackageMenuOnOutsidePointer);
    return () =>
      document.removeEventListener("pointerdown", closePackageMenuOnOutsidePointer);
  }, []);
  const importPackages = mapImportsQuery.data ?? [];
  const companyOptions = [
    ...new Set(importPackages.flatMap((item) => item.companies ?? [])),
  ].sort((a, b) => a.localeCompare(b, "id-ID"));
  const selectedImportPackages = importPackages.filter((item) =>
    selectedImportIds.includes(item.id)
  );
  const checklistImportIds = pendingImportIds ?? selectedImportIds;
  const companyPackages = importPackages.filter((item) =>
    !selectedCompanyValue
      ? true
      : selectedCompanyValue === "__unassigned__"
      ? !item.companies?.length
      : selectedCompanyValue === "__multiple__"
        ? checklistImportIds.includes(item.id)
        : Boolean(
            selectedCompanyValue &&
              item.companies?.includes(selectedCompanyValue)
          )
  );
  const canSelectCompanyPackages =
    Boolean(selectedCompanyValue) &&
    selectedCompanyValue !== "__multiple__" &&
    companyPackages.length > 0;
  const visiblePackageIds = companyPackages.map((item) => item.id);
  const allVisiblePackagesSelected =
    visiblePackageIds.length > 0 &&
    visiblePackageIds.every((id) => checklistImportIds.includes(id));
  const noVisiblePackagesSelected = visiblePackageIds.every(
    (id) => !checklistImportIds.includes(id)
  );
  const hasUnassignedCompanyPackages = importPackages.some(
    (item) => !item.companies?.length
  );
  const activeImportPackage =
    selectedImportPackages.find((item) => item.id === activeImportId) ??
    selectedImportPackages[selectedImportPackages.length - 1];
  const provinces = mapProvincesQuery.data?.items ?? [];
  const selectedProvince = provinces.find(
    (province) => province.code === provinceCode
  );
  useEffect(() => {
    if (!mapProvincesQuery.isSuccess || !provinceCode) {
      return;
    }
    if (!provinces.some((item) => item.code === provinceCode)) {
      setProvinceCode("");
      setSelectedImportIds([]);
      setPendingImportIds(null);
      setSelectedCompanyValue("");
      setActiveImportId("");
    }
  }, [mapProvincesQuery.isSuccess, provinceCode, provinces]);
  useEffect(() => {
    if (!mapImportsQuery.isSuccess) {
      return;
    }
    const availableIds = new Set(importPackages.map((item) => item.id));
    const validImportIds = selectedImportIds.filter((id) =>
      availableIds.has(id)
    );
    setSelectedImportIds((current) =>
      current.length === validImportIds.length ? current : validImportIds
    );
    const nextActiveId =
      activeImportId && validImportIds.includes(activeImportId)
        ? activeImportId
        : ([...validImportIds].reverse()[0] ?? "");
    if (nextActiveId !== activeImportId) {
      setActiveImportId(nextActiveId);
    }
    const hasSelectedCompany =
      selectedCompanyValue === "__unassigned__"
        ? importPackages.some((item) => !item.companies?.length)
        : selectedCompanyValue === "__multiple__"
          ? validImportIds.length > 0
          : importPackages.some((item) =>
              item.companies?.includes(selectedCompanyValue)
            );
    if (selectedCompanyValue && !hasSelectedCompany) {
      setSelectedCompanyValue("");
    }
  }, [
    mapImportsQuery.isSuccess,
    importPackages,
    selectedCompanyValue,
    selectedImportIds,
    activeImportId,
  ]);
  const [assetPage, setAssetPage] = useState(1);
  const [assetPageSize, setAssetPageSize] = useState(5);
  const [search, setSearch] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [coreFilter, setCoreFilter] = useState("all");
  const [assetListTab, setAssetListTab] = useState<AssetListTab>("cables");
  const [isSegmentPickerOpen, setIsSegmentPickerOpen] = useState(false);
  const [cableFamilyFilter, setCableFamilyFilter] = useState("all");
  const [cableStatusFilter, setCableStatusFilter] = useState("all");
  const [networkKindFilter, setNetworkKindFilter] = useState("all");
  const catalogCoreFilter =
    assetListTab === "network"
      ? "all"
      : coreFilter === "all"
        ? "segments"
        : coreFilter;
  const packageProvinceCode = selectedImportIds.length ? "" : provinceCode;
  const catalogQuery = useQuery({
    queryKey: [
      "segment-catalog",
      assetPage,
      assetPageSize,
      catalogSearch,
      catalogCoreFilter,
      assetListTab,
      assetListTab === "cables" ? cableFamilyFilter : "all",
      assetListTab === "cables" ? cableStatusFilter : "all",
      assetListTab === "network" ? networkKindFilter : "all",
      packageProvinceCode,
      selectedImportIds,
    ],
    queryFn: () =>
      api<NetworkAssetPage>(
        `/assets/catalog?page=${assetPage}&pageSize=${assetPageSize}&search=${encodeURIComponent(catalogSearch)}&coreFilter=${catalogCoreFilter}&assetType=${assetListTab}&cableFamily=${assetListTab === "cables" ? cableFamilyFilter : "all"}&cableStatus=${assetListTab === "cables" ? cableStatusFilter : "all"}&networkKind=${assetListTab === "network" ? networkKindFilter : "all"}${selectedImportIds.length ? `&importIds=${selectedImportIds.join(",")}` : ""}${packageProvinceCode ? `&provinceCode=${packageProvinceCode}` : ""}`
      ),
    enabled: Boolean(selectedImportIds.length),
    refetchInterval: 30_000,
  });
  const networkSegments =
    selectedImportIds.length
      ? (catalogQuery.data?.items ?? [])
      : [];
  const [mapBounds, setMapBounds] = useState<
    [number, number, number, number] | null
  >(null);
  const mapQueryBounds = useRef<typeof mapBounds>(null);
  const refreshMapBounds = useRef<(() => void) | null>(null);
  const mapZoomRef = useRef(4);
  const setMapQueryBounds = (next: typeof mapBounds) => {
    const previous = mapQueryBounds.current;
    if (
      (!previous && !next) ||
      (previous && next && previous.every((value, index) => value === next[index]))
    ) {
      return;
    }
    mapQueryBounds.current = next;
    setMapBounds(next);
  };
  const [mapZoom, setMapZoom] = useState(4);
  const [selectedIconCategories, setSelectedIconCategories] = useState<
    string[] | null
  >(() => {
    try {
      const saved = localStorage.getItem("atlas-map-icon-categories-v2");
      if (saved === null) {
        return null;
      }
      const parsed: unknown = JSON.parse(saved);
      return Array.isArray(parsed) &&
        parsed.every((category) => typeof category === "string")
        ? parsed
        : null;
    } catch {
      return null;
    }
  });
  const [iconFilterOpen, setIconFilterOpen] = useState(false);
  const includePoints = iconFilterOpen || Boolean(selectedIconCategories?.length) || assetListTab === "network";
  const segmentsOnly = mapZoom <= 10 && !includePoints;
  const mapAssetsQuery = useQuery({
    queryKey: [
      "map-assets",
      mapBounds,
      mapZoom,
      packageProvinceCode,
      selectedImportIds,
      segmentsOnly,
      includePoints,
    ],
    queryFn: ({ signal }) =>
      api<NetworkAsset[]>(
        `/assets/map?view=geometry&bbox=${mapBounds!.join(",")}&zoom=${mapZoom}${selectedImportIds.length ? `&importIds=${selectedImportIds.join(",")}` : ""}${packageProvinceCode ? `&provinceCode=${packageProvinceCode}` : ""}&segmentsOnly=${segmentsOnly}&includePoints=${includePoints}`,
        { signal, timeout: 30_000 }
      ),
    retry: 0,
    enabled: Boolean(mapBounds && selectedImportIds.length && !fittingPackages),
    staleTime: 20_000,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[3] === packageProvinceCode &&
      JSON.stringify(previousQuery?.queryKey[4]) ===
        JSON.stringify(selectedImportIds)
        ? previousData
        : undefined,
  });
  const {
    data: bookings = [],
    isPending: bookingsPending,
    isError: bookingsError,
  } = useQuery({
    queryKey: ["bookings"],
    queryFn: () => api<Booking[]>("/bookings"),
    refetchInterval: 30_000,
  });
  const queryClient = useQueryClient();
  const invalidateNetwork = () =>
    Promise.all(
      networkQueryKeys.map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] })
      )
    );
  const mapElement = useRef<HTMLElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const skipProvinceFitRef = useRef(false);
  const hoverPopup = useRef<Popup | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const iconFilter = useRef<HTMLDetailsElement>(null);
  const modeRef = useRef<SelectMode>("idle");
  const pointsRef = useRef<Coordinate[]>([]);
  const [linkedParams] = useState(() => new URLSearchParams(window.location.search));
  const linkedCableId = linkedParams.get("kabel");
  const returnBookingId = linkedParams.get("bookingId");
  const linkedCore = Number(linkedParams.get("core"));
  const [selectedId, setSelectedId] = useState(linkedCableId ?? "");
  const [listSelection, setListSelection] = useState<NetworkAsset>();
  const geometryFocusRequest = useRef(0);
  const [cableTab, setCableTab] = useState<{ id: string; tab: "tube" | "details" }>();
  const coreDetailsRef = useRef<HTMLDivElement>(null);
  const openedLinkedCable = useRef(false);
  const [confirmedRoutes, setConfirmedRoutes] = useState<RouteLine[]>([]);
  const [routePreview, setRoutePreview] = useState<RouteLine | null>(null);
  const [routePoints, setRoutePoints] = useState<Coordinate[]>([]);
  const [mode, setMode] = useState<SelectMode>("idle");
  const [mapError, setMapError] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [iconCategorySearch, setIconCategorySearch] = useState("");
  const [fileError, setFileError] = useState("");
  const [importing, setImporting] = useState(false);
  const [importAttemptName, setImportAttemptName] = useState("");
  const [showImportHistory, setShowImportHistory] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [routeError, setRouteError] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileImportCount, setFileImportCount] = useState<number | null>(null);
  const [fileImportSegmentCount, setFileImportSegmentCount] = useState<
    number | null
  >(null);
  const [fileImportFolderCount, setFileImportFolderCount] = useState<
    number | null
  >(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeDistance, setRouteDistance] = useState<number | null>(null);
  const [assetPopup, setAssetPopup] = useState<NetworkAsset | null>(null);
  const [mancoreView, setMancoreView] = useState<{ id: string; filter: MancoreFilter }>();
  const [assetChoices, setAssetChoices] = useState<NetworkAsset[] | null>(null);
  const [assetChoiceSearch, setAssetChoiceSearch] = useState("");
  const visibleAssetChoices = assetChoices?.filter((asset) => {
    const query = assetChoiceSearch.trim().toLocaleLowerCase("id-ID");
    return (
      !query ||
      [asset.name, asset.area, assetIconCategory(asset)]
        .join(" ")
        .toLocaleLowerCase("id-ID")
        .includes(query)
    );
  });
  const [popupAnchor, setPopupAnchor] = useState<Coordinate | null>(null);
  const [popupPosition, setPopupPosition] = useState({ left: 12, top: 54, maxWidth: 440, maxHeight: 300 });
  const popupElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!assetPopup && !assetChoices?.length) {
      return;
    }
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        popupElement.current?.contains(event.target)
      ) {
        return;
      }
      setAssetPopup(null);
      setAssetChoices(null);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
    };
  }, [assetChoices, assetPopup]);
  useEffect(() => {
    const instance = map.current;
    const element = popupElement.current;
    if (
      !(instance && element && (assetPopup || assetChoices?.length) && popupAnchor)
    ) {
      return;
    }
    const position = () => {
      const point = instance.project(popupAnchor);
      const container = instance.getContainer();
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      const left =
        point.x + width + 20 < container.clientWidth
          ? point.x + 18
          : point.x - width - 18;
      setPopupPosition({
        left: container.offsetLeft + Math.max(12, Math.min(left, container.clientWidth - width - 12)),
        top: container.offsetTop + Math.max(
          12,
          Math.min(point.y - height / 2, container.clientHeight - height - 12)
        ),
        maxWidth: Math.max(0, container.clientWidth - 24),
        maxHeight: Math.max(0, container.clientHeight - 24),
      });
    };
    position();
    instance.on("move", position);
    instance.on("resize", position);
    const observer = new ResizeObserver(position);
    observer.observe(element);
    return () => {
      instance.off("move", position);
      instance.off("resize", position);
      observer.disconnect();
    };
  }, [assetChoices, assetPopup, popupAnchor]);
  const [fileModal, setFileModal] = useState<"import" | "download" | null>(
    null
  );
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: () =>
      api<{
        role: string;
      }>("/me"),
  });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAssetPage(1);
      setCatalogSearch(search.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const knownAssets = useMemo(
    () => [
      ...new Map(
        [...networkSegments, ...(mapAssetsQuery.data ?? [])].map((asset) => [
          asset.id,
          asset,
        ])
      ).values(),
    ],
    [networkSegments, mapAssetsQuery.data]
  );
  const knownAssetsRef = useRef(knownAssets);
  knownAssetsRef.current = knownAssets;
  const allNetworkFeatures = useMemo(
    () =>
      assetFeatures(
        selectedImportIds.length
          ? (mapAssetsQuery.data ?? []).filter((asset) => asset.geometry?.type !== "Point")
          : []
      ),
    [mapAssetsQuery.data, selectedImportIds.length]
  );
  const iconCategoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const asset of mapAssetsQuery.data ?? []) {
      if (asset.geometry?.type === "Point") {
          const category = legendStyle(asset).category;
        counts.set(category, (counts.get(category) ?? 0) + 1);
      }
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b, "id"));
  }, [mapAssetsQuery.data]);
  const activeIconCategories = useMemo(
    () => selectedIconCategories ?? [],
    [selectedIconCategories]
  );
  useEffect(() => {
    if (selectedIconCategories === null) {
      localStorage.removeItem("atlas-map-icon-categories-v2");
    } else {
      localStorage.setItem(
        "atlas-map-icon-categories-v2",
        JSON.stringify(selectedIconCategories)
      );
    }
  }, [selectedIconCategories]);
  const shapeFeatures = useMemo(
    () =>
      lineCollection(
        allNetworkFeatures.filter(
          (feature) => feature.geometry.type !== "Point"
        )
      ),
    [allNetworkFeatures]
  );
  const pointFeatures = useMemo(
    () =>
      lineCollection(
        assetFeatures((mapAssetsQuery.data ?? []).filter(
          (asset) => activeIconCategories.length > 0 &&
            (asset.geometry?.type === "Point" || asset.geometry?.type === "GeometryCollection") &&
            activeIconCategories.includes(legendStyle(asset).category)
        )).filter(
          (feature) =>
            feature.geometry.type === "Point" &&
            activeIconCategories.includes(
              String(feature.properties.iconCategory)
            )
        )
      ),
    [mapAssetsQuery.data, activeIconCategories]
  );
  const routeFeatures = useMemo(
    () =>
      routeCollection([
        ...confirmedRoutes,
        ...(routePreview ? [routePreview] : []),
      ]),
    [confirmedRoutes, routePreview]
  );
  const routePointFeatures = useMemo(
    () => pointCollection(routePoints),
    [routePoints]
  );
  const pinnedSelection = listSelection?.id === selectedId ? listSelection : undefined;
  const knownSelection = knownAssets.find((item) => item.id === selectedId) ?? pinnedSelection;
  const loadCableDetail = Boolean(selectedId && (knownSelection?.assetType === "segment" || selectedId === linkedCableId));
  const cableDetailQuery = useQuery({
    queryKey: ["segments", "cable-detail", selectedId],
    queryFn: ({ signal }) => api<NetworkAsset[]>(`/assets?${new URLSearchParams({ id: selectedId })}`, { signal }),
    enabled: loadCableDetail,
  });
  const cableDetail = cableDetailQuery.data?.find((item) => item.id === selectedId && item.assetType === "segment");
  const selectedAsset = cableDetail ? { ...knownSelection, ...cableDetail, geometry: knownSelection?.geometry ?? cableDetail.geometry } : knownSelection;
  const selectedDraftId = selectedAsset
    ? ftthDesignGroupId(selectedAsset)
    : undefined;
  const selectedDraftDesignAnchor = selectedDraftId
    ? knownAssets.find(
        (asset) =>
          ftthDesignGroupId(asset) === selectedDraftId &&
          asset.attributes?.designAnchor === true
      )
    : undefined;
  const selectedDraftOlt = selectedDraftId
    ? knownAssets.find(
        (asset) =>
          ftthDesignGroupId(asset) === selectedDraftId &&
          (String(asset.attributes?.assetKind ?? "").toUpperCase() === "OLT" ||
            /^OLT(?:\b|\s|·)/iu.test(asset.name))
      )
    : undefined;
  const selectedDraftAnchor =
    selectedDraftDesignAnchor ??
    selectedDraftOlt ??
    (selectedDraftId ? selectedAsset : undefined);
  const selectedDraftOltGeometry = useQuery({
    queryKey: ["asset-geometry", selectedDraftAnchor?.id],
    queryFn: () =>
      api<{
        geometry: Geometry | null;
      }>(`/assets/${selectedDraftAnchor!.id}/geometry`),
    enabled: Boolean(selectedDraftAnchor),
    staleTime: 60_000,
  });
  const draftRadiusMeters =
    Number(
      selectedDraftDesignAnchor?.attributes?.coverageRadiusMeters ??
        selectedDraftOlt?.attributes?.coverageRadiusMeters
    ) || 500;
  const draftBoundary = useMemo<Feature<
    Polygon,
    Record<string, unknown>
  > | null>(() => {
    const geometry =
      selectedDraftAnchor?.geometry ?? selectedDraftOltGeometry.data?.geometry;
    if (!geometry) {
      return null;
    }
    const [longitude, latitude] = firstCoordinate(geometry);
    const coordinates = Array.from({ length: 65 }, (_, index) => {
      const bearing = (index / 64) * 2 * Math.PI,
        distance = draftRadiusMeters / 6_371_008.8;
      const lat1 = (latitude * Math.PI) / 180,
        lon1 = (longitude * Math.PI) / 180;
      const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(distance) +
          Math.cos(lat1) * Math.sin(distance) * Math.cos(bearing)
      );
      const lon2 =
        lon1 +
        Math.atan2(
          Math.sin(bearing) * Math.sin(distance) * Math.cos(lat1),
          Math.cos(distance) - Math.sin(lat1) * Math.sin(lat2)
        );
      return [(lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI] as Coordinate;
    });
    coordinates[64] = coordinates[0];
    return {
      type: "Feature",
      properties: { radiusMeters: draftRadiusMeters },
      geometry: { type: "Polygon", coordinates: [coordinates] },
    };
  }, [
    selectedDraftAnchor,
    selectedDraftOltGeometry.data?.geometry,
    draftRadiusMeters,
  ]);
  const selectedSegment =
    cableDetail && selectedAsset?.assetType === "segment" ? selectedAsset : undefined;
  const hasCableMancore = selectedSegment?.source === "kml" &&
    ["ftth","wholesale"].includes(String((selectedSegment.attributes?.__mancore as { kind?: string } | undefined)?.kind));
  const activeCableTab = cableTab && cableTab.id === selectedSegment?.id
    ? cableTab.tab
    : linkedCableId && linkedCableId === selectedSegment?.id && !returnBookingId ? "details" : "tube";
  useEffect(() => {
    if (!linkedCableId || selectedSegment?.id !== linkedCableId || openedLinkedCable.current) return;
    const details = coreDetailsRef.current;
    if (!details) return;
    openedLinkedCable.current = true;
    details.scrollIntoView({ block: "start" });
  }, [linkedCableId, selectedSegment?.id]);
  const selectedLegend = selectedAsset ? legendStyle(selectedAsset) : undefined;
  const selectedSegmentGeometry = useQuery({
    queryKey: ["asset-geometry", selectedSegment?.id],
    queryFn: () =>
      api<{
        geometry: Geometry | null;
      }>(`/assets/${selectedSegment!.id}/geometry`),
    enabled: Boolean(selectedSegment),
    staleTime: 60_000,
  });
  const selectedCableGeometry =
    selectedSegmentGeometry.data?.geometry ?? selectedSegment?.geometry ?? null;
  const selectedCableLineColor =
    (allNetworkFeatures.find(
      (feature) => feature.properties.id === selectedSegment?.id
    )?.properties.lineColor as string | undefined) ??
    selectedLegend?.color ??
    "#3454d1";
  const selectedImported =
    selectedAsset && selectedAsset.assetType !== "segment"
      ? selectedAsset
      : undefined;
  const imported = networkSegments.filter((item) => item.source !== "managed");
  const selectedName = selectedAsset ? assetDetailTitle(selectedAsset) : "Pilih aset jaringan";
  const coresQuery = useQuery({
    queryKey: ["cores", selectedSegment?.id],
    queryFn: () =>
      api<CoreItem[]>(`/assets/${selectedSegment?.id}/cores`),
    enabled: Boolean(selectedSegment),
    refetchInterval: 30_000,
  });
  const coreConnectionSummary = useMemo(() => {
    const counts = new Map<string, {
      side: CorePosition;
      nodeAssetName: string;
      count: number;
      routeMeasureM: number | null;
    }>();
    for (const core of coresQuery.data ?? []) {
      for (const side of ["A", "B"] as const) {
        const end = side === "A" ? core.endA : core.endB;
        if (
          !end?.nodeAssetName ||
          !end.connectionType ||
          end.connectionVerificationStatus !== "confirmed"
        ) continue;
        const key = `${side}:${end.nodeAssetName}`;
        const previous = counts.get(key);
        counts.set(key, {
          side,
          nodeAssetName: end.nodeAssetName,
          count: (previous?.count ?? 0) + 1,
          routeMeasureM: null,
        });
      }
      for (const connection of core.midspanConnections ?? []) {
        if (
          connection.verificationStatus !== "confirmed" ||
          !connection.connectionType
        ) continue;
        const routeMeasureM = Number(connection.routeMeasureM);
        const key = `R:${connection.nodeAssetId}:${routeMeasureM.toFixed(2)}`;
        const previous = counts.get(key);
        counts.set(key, {
          side: "R",
          nodeAssetName: connection.nodeAssetName,
          count: (previous?.count ?? 0) + 1,
          routeMeasureM,
        });
      }
    }
    return [...counts.entries()].map(([key, value]) => ({ key, ...value }));
  }, [coresQuery.data]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mapReady is required to populate the source created during map initialization
  useEffect(() => {
    const source = map.current?.getSource("selected-cable-highlight") as
      | GeoJSONSource
      | undefined;
    if (!source) {
      return;
    }

    const features: Feature<Geometry, Record<string, unknown>>[] = [];
    const geometry = selectedCableGeometry;
    if (
      geometry?.type === "LineString" ||
      geometry?.type === "MultiLineString"
    ) {
      const lines = cableCoordinates(geometry);
      const first = lines[0]?.[0];
      const last = lines.at(-1)?.at(-1);
      features.push({
        type: "Feature",
        properties: {
          featureType: "route",
          lineColor: selectedCableLineColor,
        },
        geometry,
      });

      const destinationsBySide = (["A", "B"] as const).map((side) => ({
        side,
        count: coreConnectionSummary
          .filter((item) => item.side === side)
          .reduce((sum, item) => sum + item.count, 0),
      }));

      for (const destination of destinationsBySide) {
        if (!destination.count) {
          continue;
        }
        const endpoint = destination.side === "A" ? first : last;
        // Anchor the marker to the route part that actually reaches this end.
        // For split KMZ lines, a percentage across every component can land on
        // an unrelated part of the imported geometry.
        const endpointLine = destination.side === "A" ? lines[0] : lines.at(-1);
        const arrowCoordinate = endpointLine
          ? coordinateAlongCable(
              [endpointLine],
              destination.side === "A" ? 0.18 : 0.82
            )
          : null;
        if (!endpoint) {
          continue;
        }

        if (arrowCoordinate) {
          const bearing = bearingDegrees(arrowCoordinate, [
            endpoint[0],
            endpoint[1],
          ]);
          features.push({
            type: "Feature",
            properties: {
              featureType: "core-direction-count",
              label: `${destination.count} core, ${destination.side}`,
              lineColor: selectedCableLineColor,
            },
            geometry: { type: "Point", coordinates: arrowCoordinate },
          });
          features.push({
            type: "Feature",
            properties: {
              featureType: "core-direction-arrow",
              lineColor: selectedCableLineColor,
              rotation: (bearing - 90 + 360) % 360,
            },
            geometry: { type: "Point", coordinates: arrowCoordinate },
          });
        }
      }

      const routeLengthM = cableLengthMeters(geometry);
      if (routeLengthM) {
        for (const destination of coreConnectionSummary.filter(
          (item) => item.side === "R" && item.routeMeasureM !== null
        )) {
          const fraction = Math.max(
            0,
            Math.min(1, Number(destination.routeMeasureM) / routeLengthM)
          );
          const arrowCoordinate = coordinateAlongCable(lines, fraction);
          const nextCoordinate = coordinateAlongCable(
            lines,
            Math.min(1, fraction + Math.min(0.02, 20 / routeLengthM))
          );
          if (!arrowCoordinate || !nextCoordinate) continue;
          features.push({
            type: "Feature",
            properties: {
              featureType: "core-direction-count",
              label: `${destination.count} core, jalur`,
              lineColor: selectedCableLineColor,
            },
            geometry: { type: "Point", coordinates: arrowCoordinate },
          });
          features.push({
            type: "Feature",
            properties: {
              featureType: "core-direction-arrow",
              lineColor: selectedCableLineColor,
              rotation: (bearingDegrees(arrowCoordinate, nextCoordinate) - 90 + 360) % 360,
            },
            geometry: { type: "Point", coordinates: arrowCoordinate },
          });
        }
      }

    }

    source.setData({ type: "FeatureCollection", features });
  }, [
    mapReady,
    selectedCableGeometry,
    selectedCableLineColor,
    selectedSegment?.id,
    coreConnectionSummary,
  ]);
  const updateAsset = useMutation({
    meta: { successNotice: "Detail aset berhasil diperbarui.", errorNotice: "Tindakan gagal diproses." },

    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api(`/assets/${id}`, { method: "PATCH", data }),
    onSuccess: () => invalidateNetwork(),
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedSegment?.id is the trigger: clear mutation state when the selection changes
  useEffect(() => {
    updateAsset.reset();
  }, [selectedSegment?.id, updateAsset.reset]);
  const normalizedSearch = search.trim().toLocaleLowerCase("id-ID");
  const matchesCableFilters = (item: NetworkAsset) =>
    item.assetType === "segment" &&
    (cableFamilyFilter === "all" || cableFamily(item) === cableFamilyFilter) &&
    (cableStatusFilter === "all" ||
      (cableStatusFilter === "available" &&
        item.idleCores > 0) ||
      (cableStatusFilter === "unavailable" &&
        item.idleCores <= 0));
  const filteredSegments = networkSegments
    .filter(
      (item) =>
        item.source !== "kml" &&
        matchesCableFilters(item) &&
        matchesAssetSearch(item, normalizedSearch)
    )
    .sort(sortCables);
  const ftthDraftGroups = new Map<string, typeof filteredSegments>();
  const standaloneSegments = filteredSegments.filter((segment) => {
    const groupId = ftthDesignGroupId(segment);
    if (!groupId) {
      return true;
    }
    const group = ftthDraftGroups.get(groupId) ?? [];
    group.push(segment);
    ftthDraftGroups.set(groupId, group);
    return false;
  });
  const getDraftFeatureCount = (groupId: string) =>
    knownAssets.filter((asset) => ftthDesignGroupId(asset) === groupId).length;
  const matchedImported = imported.filter(
    (item) =>
      (item.source === "kml" || item.assetType !== "segment") &&
      matchesAssetSearch(item, normalizedSearch)
  );
  const filteredImported = matchedImported
    .filter((item) =>
      assetListTab === "cables"
        ? matchesCableFilters(item)
        : item.assetType !== "segment" &&
          (networkKindFilter === "all" ||
            networkAssetKind(item) === networkKindFilter)
    )
    .sort(
      assetListTab === "cables"
        ? sortCables
        : (a, b) => a.name.localeCompare(b.name, "id-ID")
    )
    .slice(0, 100);
  const visibleAssets =
    assetListTab === "cables"
      ? [...filteredSegments, ...filteredImported]
      : filteredImported;
  useEffect(() => {
    if (!catalogQuery.isPending && visibleAssets.length === 0 && selectedId && selectedId !== linkedCableId && !pinnedSelection) {
      setSelectedId("");
    }
  }, [catalogQuery.isPending, linkedCableId, visibleAssets.length, selectedId, pinnedSelection]);
  const catalogPageCount = Math.max(
    1,
    Math.ceil(
      (catalogQuery.data?.total ?? 0) / (catalogQuery.data?.pageSize ?? 50)
    )
  );
  useEffect(() => {
    if (
      !catalogQuery.isPending &&
      !catalogQuery.isPlaceholderData &&
      assetPage > catalogPageCount
    ) {
      setAssetPage(catalogPageCount);
    }
  }, [
    assetPage,
    catalogPageCount,
    catalogQuery.isPending,
    catalogQuery.isPlaceholderData,
  ]);
  useEffect(() => {
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !iconFilter.current?.contains(event.target)
      ) {
        iconFilter.current?.removeAttribute("open");
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    return () =>
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
  }, []);
  function setSelectionMode(value: SelectMode) {
    modeRef.current = value;
    setMode(value);
  }
  function setPoints(value: Coordinate[]) {
    pointsRef.current = value;
    setRoutePoints(value);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: create the map once; data reaches its sources through the setData effects below
  useEffect(() => {
    if (!mapElement.current || map.current) {
      return;
    }
    setWorkerUrl(workerUrl);
    registerSatelliteTiles();
    localStorage.removeItem("atlas-map-focus");
    localStorage.removeItem("atlas-map-focus-design");
    const instance = new MapLibreMap({
      container: mapElement.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [118, -2.5],
      zoom: 1.5,
    });
    map.current = instance;
    let boundsTimer: ReturnType<typeof setTimeout> | undefined;
    const resizeObserver = new ResizeObserver(() => instance.resize());
    resizeObserver.observe(mapElement.current);
    const navigation = new NavigationControl();
    const fullscreen = new FullscreenControl({
      container: mapElement.current.parentElement ?? undefined,
    });
    instance.addControl({
      onAdd(mapInstance) {
        const group = navigation.onAdd(mapInstance);
        group.append(...fullscreen.onAdd(mapInstance).children);
        return group;
      },
      onRemove() {
        fullscreen.onRemove();
        navigation.onRemove();
      },
    }, "top-right");
    instance.on("error", (event) => {
      if (!("sourceId" in event && event.sourceId === "satellite-imagery")) {
        setMapError(true);
      }
    });
    instance.on("load", () => {
      instance.setProjection({ type: "globe" });
      addAtlasMapIcons(instance);
      const updateBounds = () => {
        const bounds = instance.getBounds();
        const visibleBounds = [
          bounds.getWest(),
          bounds.getSouth(),
          bounds.getEast(),
          bounds.getNorth(),
        ].map((value) => Number(value.toFixed(4))) as [
          number,
          number,
          number,
          number,
        ];
        const nextZoom = Math.max(0, Math.min(16, Math.floor((instance.getZoom() - 1) / 2) * 2 + 1));
        const loadedBounds = mapQueryBounds.current;
        const isInsideLoadedBounds = Boolean(
          loadedBounds &&
            visibleBounds[0] >= loadedBounds[0] &&
            visibleBounds[1] >= loadedBounds[1] &&
            visibleBounds[2] <= loadedBounds[2] &&
            visibleBounds[3] <= loadedBounds[3]
        );
        if (!isInsideLoadedBounds || mapZoomRef.current !== nextZoom) {
          const longitudeBuffer = (visibleBounds[2] - visibleBounds[0]) * 0.25;
          const latitudeBuffer = (visibleBounds[3] - visibleBounds[1]) * 0.25;
          setMapQueryBounds([
            Math.max(-180, visibleBounds[0] - longitudeBuffer),
            Math.max(-90, visibleBounds[1] - latitudeBuffer),
            Math.min(180, visibleBounds[2] + longitudeBuffer),
            Math.min(90, visibleBounds[3] + latitudeBuffer),
          ].map((value) => Number(value.toFixed(4))) as [
            number,
            number,
            number,
            number,
          ]);
        }
        mapZoomRef.current = nextZoom;
        setMapZoom((previous) => (previous === nextZoom ? previous : nextZoom));
      };
      instance.on("moveend", () => {
        clearTimeout(boundsTimer);
        boundsTimer = setTimeout(updateBounds, 450);
      });
      refreshMapBounds.current = updateBounds;
      updateBounds();
      instance.addSource("network-shapes", {
        type: "geojson",
        data: shapeFeatures,
      });
      instance.addSource("network-points-data", {
        type: "geojson",
        data: pointFeatures,
        cluster: true,
        clusterMaxZoom: 10,
        clusterRadius: 48,
      });
      instance.addSource("selected-ftth-boundary", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: "selected-ftth-boundary-fill",
        type: "fill",
        source: "selected-ftth-boundary",
        paint: { "fill-color": "#3454d8", "fill-opacity": 0.12 },
      });
      instance.addSource("satellite-imagery", {
        type: "raster",
        tiles: ["atlas-satellite://{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: 23,
        attribution:
          "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      });
      const firstLabelLayer = instance
        .getStyle()
        .layers?.find((layer) => layer.type === "symbol")?.id;
      instance.addLayer(
        {
          id: "satellite-imagery",
          type: "raster",
          source: "satellite-imagery",
          layout: { visibility: "none" },
        },
        firstLabelLayer ?? "selected-ftth-boundary-fill"
      );
      instance.addLayer({
        id: "selected-ftth-boundary-line",
        type: "line",
        source: "selected-ftth-boundary",
        paint: {
          "line-color": "#3454d8",
          "line-width": 2,
          "line-dasharray": [2, 2],
        },
      });
      instance.addLayer({
        id: "network-polygons",
        type: "fill",
        source: "network-shapes",
        filter: [
          "all",
          ["==", ["geometry-type"], "Polygon"],
          ["!=", ["get", "fillEnabled"], false],
        ],
        paint: {
          "fill-color": ["coalesce", ["get", "fillColor"], "#3454d1"],
          "fill-opacity": ["coalesce", ["get", "fillOpacity"], 0.25],
        },
      });
      const visibleLineFilter: FilterSpecification = [
        "any",
        ["==", ["get", "geometryType"], "LineString"],
        [
          "all",
          [
            "in",
            ["get", "geometryType"],
            ["literal", ["Polygon", "MultiPolygon"]],
          ],
          ["!=", ["get", "outlineEnabled"], false],
        ],
      ];
      instance.addLayer({
        id: "network-lines",
        type: "line",
        source: "network-shapes",
        filter: visibleLineFilter,
        paint: {
          "line-color": ["coalesce", ["get", "lineColor"], "#3454d1"],
          "line-width": ["coalesce", ["get", "lineWidth"], 4],
          "line-opacity": ["coalesce", ["get", "lineOpacity"], 0.9],
        },
      });
      instance.addLayer({
        id: "network-cable-labels",
        type: "symbol",
        source: "network-shapes",
        minzoom: 12,
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "assetType"], "segment"]],
        layout: {
          "symbol-placement": "line-center",
          "text-rotation-alignment": "viewport",
          "text-field": ["to-string", ["coalesce", ["get", "sourceLabel"], ["get", "name"], ""]],
          "text-font": ["Open Sans Semibold"],
          "text-size": 12,
          "text-allow-overlap": false,
          "text-ignore-placement": false,
          "text-padding": 3,
        },
        paint: {
          "text-color": "#ffffff",
          "text-halo-color": "#17233b",
          "text-halo-width": 2,
        },
      });
      instance.addSource("selected-cable-highlight", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: "selected-cable-casing",
        type: "line",
        source: "selected-cable-highlight",
        filter: ["==", ["get", "featureType"], "route"],
        paint: {
          "line-color": "#ffffff",
          "line-width": 9,
          "line-opacity": 0.96,
        },
      });
      instance.addLayer({
        id: "selected-cable-route",
        type: "line",
        source: "selected-cable-highlight",
        filter: ["==", ["get", "featureType"], "route"],
        paint: {
          "line-color": ["get", "lineColor"],
          "line-width": 5,
          "line-opacity": 1,
        },
      });
      instance.addLayer({
        id: "network-hit",
        type: "line",
        source: "network-shapes",
        filter: visibleLineFilter,
        paint: { "line-color": "#3454d1", "line-width": 18, "line-opacity": 0 },
      });
      instance.addLayer({
        id: "network-clusters",
        type: "circle",
        source: "network-points-data",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": ["step", ["get", "point_count"], "#3b82f6", 100, "#2563eb", 750, "#1d4ed8"],
          "circle-radius": ["step", ["get", "point_count"], 16, 25, 20, 100, 26],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
          "circle-opacity": 0.9,
        },
      });
      instance.addLayer({
        id: "network-cluster-count",
        type: "symbol",
        source: "network-points-data",
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["get", "point_count_abbreviated"],
          "text-font": ["Open Sans Semibold"],
          "text-size": 11,
        },
        paint: { "text-color": "#ffffff" },
      });
      instance.addLayer({
        id: "network-icons",
        type: "symbol",
        source: "network-points-data",
        filter: [
          "all",
          ["!", ["has", "point_count"]],
          [
            "any",
            ["all", ["has", "atlasIconId"], ["!=", ["get", "atlasIconId"], ""]],
            ["all", ["has", "iconImageId"], ["!=", ["get", "iconImageId"], ""]],
          ],
        ],
        layout: {
          "icon-image": [
            "coalesce",
            ["image", ["get", "iconImageId"]],
            ["image", ["get", "fallbackIconImageId"]],
            ["image", ["get", "atlasIconId"]],
          ],
          "icon-size": networkDeviceIconSize,
          "icon-anchor": ["get", "iconAnchor"],
          "icon-offset": ["get", "iconOffset"],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: { "icon-opacity": ["coalesce", ["get", "iconOpacity"], 1] },
      });
      instance.addLayer({
        id: "network-labels",
        type: "symbol",
        source: "network-points-data",
        filter: [
          "all",
          ["!", ["has", "point_count"]],
          [">", ["get", "legendLabelSize"], 0],
        ],
        layout: {
          "text-field": ["get", "sourceLabel"],
          "text-size": ["*", ["get", "legendLabelSize"], 10],
          "text-font": ["Open Sans Semibold"],
          "text-offset": [0, 1.2],
          "text-anchor": "top",
          "text-allow-overlap": false,
          "text-ignore-placement": false,
        },
        paint: {
          "text-color": ["get", "labelColor"],
          "text-opacity": ["get", "labelOpacity"],
          "text-halo-color": "#333",
          "text-halo-width": 1.5,
        },
      });
      instance.addLayer({
        id: "network-point-hit",
        type: "circle",
        source: "network-points-data",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": 18,
          "circle-color": "#000",
          "circle-opacity": 0,
        },
      });
      instance.addSource("route-lines", {
        type: "geojson",
        data: routeFeatures,
      });
      instance.addLayer({
        id: "saved-routes",
        type: "line",
        source: "route-lines",
        filter: ["==", ["get", "status"], "saved"],
        paint: { "line-color": "#f29b38", "line-width": 5 },
      });
      instance.addLayer({
        id: "preview-route",
        type: "line",
        source: "route-lines",
        filter: ["==", ["get", "status"], "preview"],
        paint: {
          "line-color": "#f29b38",
          "line-width": 5,
          "line-dasharray": [2, 1],
        },
      });
      instance.moveLayer("network-cable-labels");
      instance.addSource("route-points", {
        type: "geojson",
        data: routePointFeatures,
      });
      instance.addLayer({
        id: "route-markers",
        type: "circle",
        source: "route-points",
        paint: {
          "circle-radius": 7,
          "circle-color": "#fff",
          "circle-stroke-width": 3,
          "circle-stroke-color": "#f29b38",
        },
      });
      instance.addLayer({
        id: "selected-cable-core-direction-count",
        type: "symbol",
        source: "selected-cable-highlight",
        filter: ["==", ["get", "featureType"], "core-direction-count"],
        layout: {
          visibility: "none",
          "text-field": ["get", "label"],
          "text-font": ["Open Sans Semibold"],
          "text-size": 12,
          "text-offset": [0, -1.5],
          "text-anchor": "bottom",
          "text-padding": 4,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": ["get", "lineColor"],
          "text-halo-color": "#ffffff",
          "text-halo-width": 2,
        },
      });
      instance.addLayer({
        id: "selected-cable-core-direction-arrows",
        type: "symbol",
        source: "selected-cable-highlight",
        filter: ["==", ["get", "featureType"], "core-direction-arrow"],
        layout: {
          visibility: "none",
          "text-field": "➤",
          "text-font": ["Open Sans Semibold"],
          "text-size": 18,
          "text-rotate": ["get", "rotation"],
          "text-rotation-alignment": "map",
          "text-keep-upright": false,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": ["get", "lineColor"],
          "text-halo-color": "#ffffff",
          "text-halo-width": 2,
        },
      });
      if (instance.isStyleLoaded()) {
        instance.moveLayer("selected-ftth-boundary-fill");
        instance.moveLayer("selected-ftth-boundary-line");
      }
      instance.on("click", (event) => {
        if (isMapMarkerClickTarget(event.originalEvent.target)) {
          return;
        }
        if (modeRef.current !== "idle") {
          return;
        }
        const cluster = instance.queryRenderedFeatures(event.point, {
          layers: ["network-clusters"],
        })[0];
        const clusterId = Number(cluster?.properties?.cluster_id);
        const clusterSource = instance.getSource(
          "network-points-data"
        ) as GeoJSONSource;
        if (cluster && Number.isFinite(clusterId)) {
          const center = (cluster.geometry as Point).coordinates as Coordinate;
          void clusterSource.getClusterExpansionZoom(clusterId).then((zoom) => {
            if (map.current === instance) {
              instance.easeTo({ center, zoom, duration: 450 });
            }
          });
          return;
        }
        const pointAssets = pointCandidatesAtCursor(instance, event.point)
          .map((feature) =>
            knownAssetsRef.current.find(
              (asset) => asset.id === String(feature.properties?.id ?? feature.id)
            )
          )
          .filter(
            (asset): asset is NetworkAsset => asset !== undefined
          );
        const uniquePointAssets = [
          ...new Map(pointAssets.map((asset) => [asset.id, asset])).values(),
        ];
        if (uniquePointAssets.length) {
          const anchor: Coordinate = [event.lngLat.lng, event.lngLat.lat];
          // A rendered point is the intended target even when its KMZ record
          // is classified as a cable. Keep the coincident line from taking
          // over the cable-detail panel for this click.
          setSelectedId("");
          setAssetPage(1);
          setSearch("");
          setIsSegmentPickerOpen(false);
          setAssetListTab("network");
          setPopupAnchor(anchor);
          if (uniquePointAssets.length > 1) {
            setAssetPopup(null);
            setAssetChoices(uniquePointAssets);
            setAssetChoiceSearch("");
          } else {
            setAssetChoices(null);
            setAssetPopup(uniquePointAssets[0]);
          }
          return;
        }
        const features = instance.queryRenderedFeatures(event.point, {
          layers: [
            "network-icons",
            "network-polygons",
            "network-lines",
            "network-hit",
          ],
        });
        const cable = features.find(
          (item) =>
            ["network-lines", "network-hit"].includes(item.layer.id) &&
            ["LineString", "MultiLineString"].includes(
              String(item.properties?.geometryType)
            )
        );
        const boundary = features.find(
          (item) => item.layer.id === "network-polygons"
        );
        const pointFeature = pointFeatureAtCursor(instance, event.point);
        const feature =
          pointFeature ??
          cable ??
          boundary ??
          features[0];
        const id = String(feature?.properties?.id ?? "");
        if (id) {
          const clickedAsset = knownAssetsRef.current.find(
            (asset) => asset.id === id
          );
          const isPointHit = feature?.geometry.type === "Point";
          setSelectedId(isPointHit ? "" : id);
          const isCable =
            !isPointHit &&
            (clickedAsset?.assetType === "segment" ||
              ["LineString", "MultiLineString"].includes(
                String(feature?.properties?.geometryType)
              ));
          if (isPointHit) {
            setAssetListTab("network");
          } else if (isCable) {
            setAssetListTab("cables");
            setCableFamilyFilter("all");
            setCableStatusFilter("all");
            setCoreFilter("all");
            setAssetPage(1);
            setSearch("");
            setIsSegmentPickerOpen(false);
          } else {
            setSearch("");
            setIsSegmentPickerOpen(false);
          }
          if (clickedAsset && !isCable && !isPointHit) {
            setAssetListTab("network");
          }
          setPopupAnchor([event.lngLat.lng, event.lngLat.lat]);
          setAssetChoices(null);
          setAssetPopup(clickedAsset ?? null);
        }
      });
      hoverPopup.current = new Popup({
        closeButton: false,
        closeOnClick: false,
        anchor: "bottom",
        offset: 12,
        maxWidth: "260px",
        className: "network-hover-popup",
      });
      let hoveredAssetId: string | undefined;
      instance.on("movestart", () => {
        hoverPopup.current?.remove();
        instance.getCanvas().style.cursor = "";
      });
      instance.on("mousemove", (event) => {
        if (instance.isMoving() || modeRef.current !== "idle") return;
        const pointFeature = pointFeatureAtCursor(instance, event.point);
        const lineFeature = pointFeature
          ? undefined
          : instance
              .queryRenderedFeatures(event.point, {
                layers: ["network-lines", "network-hit"],
              })
              .find((item) =>
                ["LineString", "MultiLineString"].includes(
                  String(item.properties?.geometryType)
                )
              );
        const feature = pointFeature ?? lineFeature;
        if (!feature) {
          instance.getCanvas().style.cursor = "";
          hoverPopup.current?.remove();
          return;
        }
        instance.getCanvas().style.cursor = "pointer";
        const assetId = String(feature.properties?.id ?? "");
        const coordinates: Coordinate = pointFeature
          ? ((pointFeature.geometry as Point).coordinates as Coordinate)
          : [event.lngLat.lng, event.lngLat.lat];
        if (assetId && assetId === hoveredAssetId && hoverPopup.current?.isOpen()) {
          if (!pointFeature) hoverPopup.current.setLngLat(coordinates);
          return;
        }
        hoveredAssetId = assetId;
        const content = document.createElement("div");
        const title = document.createElement("strong");
        const detail = document.createElement("small");
        title.textContent = String((feature.properties?.assetType === "segment" ? feature.properties.sourceLabel : feature.properties?.name) ?? "Aset jaringan");
        const sourceLabel =
          feature.properties?.source === "kml"
            ? "KML/KMZ"
            : feature.properties?.source === "xlsx"
              ? "Excel"
              : String(feature.properties?.area ?? "Jaringan");
        detail.textContent = `${sourceLabel}, ${String(feature.properties?.geometryType ?? "Segmen")}, Klik untuk detail`;
        const properties = feature.properties;
        if (properties?.assetType === "segment") {
          content.className = "segment-hover";
          detail.textContent = `Segmen kabel, ${sourceLabel}`;
          content.append(title, detail);
          const total = Number(properties.totalCores ?? 0);
          if (total > 0) {
            const cores = document.createElement("dl");
            cores.className = "segment-hover-cores";
            const capacity = [
              ["Total core", total, ""],
            ] as const;
            for (const [label, count, tone] of capacity) {
              const item = document.createElement("div");
              const term = document.createElement("dt");
              const value = document.createElement("dd");
              term.textContent = label;
              value.textContent = Number(count ?? 0).toLocaleString("id-ID");
              value.className = tone;
              item.append(term, value);
              cores.append(item);
            }
            content.append(cores);
          } else {
            const empty = document.createElement("small");
            empty.textContent = "Kapasitas core belum tercatat";
            content.append(empty);
          }
          const hint = document.createElement("small");
          hint.textContent = "Klik segmen untuk lihat detail";
          content.append(hint);
        } else {
          content.append(title, document.createElement("br"), detail);
        }
        hoverPopup.current
          ?.setLngLat(coordinates)
          .setDOMContent(content)
          .addTo(instance);
      });
      setMapReady(true);
    });
    instance.on("click", (event) => {
      if (modeRef.current === "idle") {
        return;
      }
      const nextPoint: Coordinate = [event.lngLat.lng, event.lngLat.lat];
      if (modeRef.current === "start") {
        setPoints([nextPoint]);
        setSelectionMode("end");
        setRouteError("");
      } else if (modeRef.current === "waypoint") {
        setPoints([...pointsRef.current, nextPoint]);
        setSelectionMode("end");
      } else if (modeRef.current === "end") {
        setPoints([...pointsRef.current, nextPoint]);
        setSelectionMode("idle");
      }
    });
    return () => {
      clearTimeout(boundsTimer);
      refreshMapBounds.current = null;
      resizeObserver.disconnect();
      hoverPopup.current?.remove();
      hoverPopup.current = null;
      map.current?.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    const instance = map.current;
    if (!instance || !mapReady) {
      return;
    }
    const completedSurveys = (proposalSurveys.data ?? []).filter(
      (survey) => survey.status === "VERIFIED"
    );
    const features: Feature[] = completedSurveys.flatMap((survey) => {
      const plan = survey.analysis.terminationPlan;
      const findings = survey.findings ?? {};
      const photoLocation = getSurveyPhotoLocation(survey);
      if (plan) {
        const endpoints = describeCableEndpoints(
          plan,
          survey.analysis.network?.name
        );
        return plan.cables.map((cable, index) => ({
          type: "Feature" as const,
          geometry: cable.geometry,
          properties: {
            surveyAddress: survey.address,
            surveyStatus: surveyStatusLabels[survey.status] ?? survey.status,
            networkName: survey.analysis.network?.name ?? "",
            cableName: `Kabel ${String(index + 1).padStart(2, "0")}`,
            cableType: cable.type,
            capacity: cable.cores == null ? "Belum ditentukan" : `${cable.cores} core`,
            requiredCores: plan.requirement?.requiredCores == null
              ? "Belum ditentukan"
              : `${plan.requirement.requiredCores} core`,
            estimatedLength: `${Math.round(cable.distanceMeters)} m`,
            sourceCable: plan.sourceCable?.name ?? "Belum ditentukan",
            endpointFrom: endpoints.from,
            endpointTo: endpoints.to,
            photoLocation: photoLocation
              ? formatMapCoordinate(photoLocation.latitude, photoLocation.longitude)
              : "",
            photoLocationSource: findings.imageLocationSource ?? "",
            actualRoute: findings.route ?? "",
            actualLength: findings.length ? `${findings.length} m` : "",
            actualCapacity: findings.capacity ?? "",
            evidence: findings.evidence ?? "",
          },
        }));
      }
      if (survey.analysis.routeGeometry) {
        return [
          {
            type: "Feature" as const,
            geometry: survey.analysis.routeGeometry,
            properties: {
              surveyAddress: survey.address,
              surveyStatus: surveyStatusLabels[survey.status] ?? survey.status,
              networkName: survey.analysis.network?.name ?? "",
              cableName: "Rute hasil analisis",
              cableType: survey.analysis.proposal?.kind ?? "Belum ditentukan",
              capacity:
                survey.analysis.proposal?.cores == null
                  ? "Belum ditentukan"
                  : `${survey.analysis.proposal.cores} core`,
              requiredCores: "Belum ditentukan",
              estimatedLength:
                survey.analysis.distanceMeters == null
                  ? "Belum ditentukan"
                  : `${Math.round(survey.analysis.distanceMeters)} m`,
              sourceCable: survey.analysis.network?.name ?? "Belum ditentukan",
              endpointFrom: survey.analysis.network?.name ?? "Belum ditentukan",
              endpointTo: "Lokasi survei",
              photoLocation: photoLocation
                ? formatMapCoordinate(photoLocation.latitude, photoLocation.longitude)
                : "",
              photoLocationSource: findings.imageLocationSource ?? "",
              actualRoute: findings.route ?? "",
              actualLength: findings.length ? `${findings.length} m` : "",
              actualCapacity: findings.capacity ?? "",
              evidence: findings.evidence ?? "",
            },
          },
        ];
      }
      return [];
    });
    if (instance.getSource("survey-proposal-routes")) {
      (instance.getSource("survey-proposal-routes") as GeoJSONSource).setData({
        type: "FeatureCollection",
        features,
      });
    } else {
      instance.addSource("survey-proposal-routes", {
        type: "geojson",
        data: { type: "FeatureCollection", features },
      });
      instance.addLayer(
        {
          id: "survey-proposal-routes",
          type: "line",
          source: "survey-proposal-routes",
          paint: {
            "line-color": "#e77a12",
            "line-width": 3,
            "line-dasharray": [2, 2],
          },
        },
        "network-cable-labels"
      );
    }
    const onPlannedRouteClick = (event: MapLayerMouseEvent) => {
      if (isMapMarkerClickTarget(event.originalEvent.target)) {
        return;
      }
      const properties = event.features?.[0]?.properties;
      if (!properties) {
        return;
      }
      new Popup({ closeButton: true, maxWidth: "460px" })
        .setLngLat(event.lngLat)
        .setDOMContent(
          createSurveyMapPopup("Jalur usulan survei", [
            ["Status survei", properties.surveyStatus],
            ["Alamat survei", properties.surveyAddress],
            ["Jaringan sumber", properties.networkName],
            ["Nama ruas", properties.cableName],
            ["Jenis kabel", properties.cableType],
            ["Kapasitas", properties.capacity],
            ["Core dibutuhkan", properties.requiredCores],
            ["Perkiraan panjang", properties.estimatedLength],
            ["Kabel sumber", properties.sourceCable],
            ["Dari", properties.endpointFrom],
            ["Ke", properties.endpointTo],
            ["Koordinat foto", properties.photoLocation],
            [
              "Sumber koordinat foto",
              properties.photoLocationSource === "OCR"
                ? "Teks foto (OCR, dikonfirmasi pengguna)"
                : properties.photoLocation
                  ? "Metadata GPS"
                  : undefined,
            ],
            ["Jalur aktual hasil survei", properties.actualRoute],
            ["Panjang aktual", properties.actualLength],
            ["Kapasitas / core aktual", properties.actualCapacity],
            ["Bukti survei", properties.evidence],
            [
              "Lokasi pada jalur",
              formatMapCoordinate(event.lngLat.lat, event.lngLat.lng),
            ],
            ["Status aset", "Masih berupa rencana, belum menjadi aset aktif."],
          ])
        )
        .addTo(instance);
    };
    const onPlannedRouteEnter = () => {
      instance.getCanvas().style.cursor = "pointer";
    };
    const onPlannedRouteLeave = () => {
      instance.getCanvas().style.cursor = "";
    };
    instance.on("click", "survey-proposal-routes", onPlannedRouteClick);
    instance.on("mouseenter", "survey-proposal-routes", onPlannedRouteEnter);
    instance.on("mouseleave", "survey-proposal-routes", onPlannedRouteLeave);
    return () => {
      instance.off("click", "survey-proposal-routes", onPlannedRouteClick);
      instance.off("mouseenter", "survey-proposal-routes", onPlannedRouteEnter);
      instance.off("mouseleave", "survey-proposal-routes", onPlannedRouteLeave);
      instance.getCanvas().style.cursor = "";
    };
  }, [mapReady, proposalSurveys.data]);
  useEffect(() => {
    const province = provinces.find((item) => item.code === provinceCode);
    if (!(mapReady && province?.bounds)) {
      return;
    }
    if (skipProvinceFitRef.current) {
      skipProvinceFitRef.current = false;
      setAssetPage(1);
      return;
    }
    map.current?.fitBounds(province.bounds, {
      padding: 48,
      maxZoom: 10,
      duration: 1200,
    });
    setAssetPage(1);
    setSelectedId((current) => current === linkedCableId ? current : "");
    setAssetPopup(null);
    setAssetChoices(null);
  }, [linkedCableId, mapReady, provinceCode, provinces]);
  useEffect(() => {
    (
      map.current?.getSource("network-shapes") as GeoJSONSource | undefined
    )?.setData(shapeFeatures);
  }, [shapeFeatures]);
  useEffect(() => {
    (
      map.current?.getSource("network-points-data") as GeoJSONSource | undefined
    )?.setData(pointFeatures);
  }, [pointFeatures]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mapReady is the trigger: push a boundary set before the map finished loading
  useEffect(() => {
    (
      map.current?.getSource("selected-ftth-boundary") as
        | GeoJSONSource
        | undefined
    )?.setData({
      type: "FeatureCollection",
      features: draftBoundary ? [draftBoundary] : [],
    });
  }, [draftBoundary, mapReady]);
  useEffect(() => {
    const instance = map.current;
    if (!(instance && mapReady)) {
      return;
    }
    const categoryFilter: FilterSpecification = activeIconCategories.length
      ? ["in", ["get", "iconCategory"], ["literal", activeIconCategories]]
      : ["==", ["get", "iconCategory"], "__NO_ICON_CATEGORY_SELECTED__"];
    const applyFilters = () => {
      if (!instance.isStyleLoaded()) {
        return;
      }
      if (instance.getLayer("network-icons")) {
        instance.setFilter("network-icons", [
          "all",
          [
            "any",
            ["all", ["has", "atlasIconId"], ["!=", ["get", "atlasIconId"], ""]],
            ["all", ["has", "iconImageId"], ["!=", ["get", "iconImageId"], ""]],
          ],
          categoryFilter,
        ]);
      }
      if (instance.getLayer("network-point-hit")) {
        instance.setFilter("network-point-hit", categoryFilter);
      }
      if (instance.getLayer("network-labels")) {
        instance.setFilter("network-labels", [
          "all",
          [">", ["get", "legendLabelSize"], 0],
          categoryFilter,
        ]);
      }
    };
    if (instance.isStyleLoaded()) {
      applyFilters();
    } else {
      instance.once("idle", applyFilters);
    }
    return () => {
      instance.off("idle", applyFilters);
    };
  }, [mapReady, activeIconCategories]);
  useEffect(() => {
    if (!activeIconCategories.length) {
      const instance = map.current;
      if (!instance) {
        return;
      }
      instance.getCanvas().style.cursor = "";
      hoverPopup.current?.remove();
    }
  }, [activeIconCategories]);
  useEffect(() => {
    (
      map.current?.getSource("route-lines") as GeoJSONSource | undefined
    )?.setData(routeFeatures);
  }, [routeFeatures]);
  useEffect(() => {
    (
      map.current?.getSource("route-points") as GeoJSONSource | undefined
    )?.setData(routePointFeatures);
  }, [routePointFeatures]);
  useEffect(() => {
    const instance = map.current;
    if (!(instance && mapReady)) {
      return;
    }
    return loadNetworkMapIcons(instance, pointFeatures.features);
  }, [pointFeatures, mapReady]);
  async function importFiles(selection?: FileList | File[]) {
    const files = Array.from(selection ?? []);
    if (!files.length) {
      return;
    }
    setImporting(true);
    setFileError("");
    let packageIds = [...selectedImportIds];
    const imported: {
      file: File;
      response: {
        importedCount: number;
        segmentCount: number;
        folderPaths: string[];
        firstId?: string;
        importId: string;
        mancore?: { matched: number; issues: { assetId: string; code: string }[] };
      };
    }[] = [];
    const errors: string[] = [];
    try {
      for (const file of files) {
        setImportAttemptName(file.name);
        try {
          const form = new FormData();
          form.append("file", file);
          const response = await api<{
            importedCount: number;
            segmentCount: number;
            folderPaths: string[];
            firstId?: string;
            importId: string;
            mancore?: { matched: number; issues: { assetId: string; code: string }[] };
          }>("/assets/import", { method: "POST", data: form });
          imported.push({ file, response });
          packageIds = [...new Set([...packageIds, response.importId])];
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "File tidak dapat dibaca.";
          errors.push(`${file.name}: ${message}`);
        }
      }

      if (!imported.length) {
        const message = errors.join(", ");
        setFileError(message);
        notify(message, "error");
        return;
      }

      setFileName(imported.map(({ file }) => file.name).join(", "));
      setFileImportCount(
        imported.reduce((total, item) => total + item.response.importedCount, 0)
      );
      setFileImportSegmentCount(
        imported.reduce((total, item) => total + item.response.segmentCount, 0)
      );
      setFileImportFolderCount(
        imported.reduce(
          (total, item) => total + item.response.folderPaths.length,
          0
        )
      );
      await queryClient.invalidateQueries({
        queryKey: ["network-map-provinces"],
      });
      await queryClient.invalidateQueries({
        queryKey: ["network-map-imports"],
      });
      const updatedPackages =
        queryClient.getQueryData<MapImportPackage[]>(["network-map-imports"]) ??
        [];
      const selectedPackages = updatedPackages.filter(
        (item) => packageIds.includes(item.id)
      );
      const selectedPackageIds = selectedPackages.map((item) => item.id);
      if (selectedPackageIds.length) {
        setProvinceCode("");
      }
      setSelectedImportIds(selectedPackageIds);
      setPendingImportIds(null);
      const lastImport = imported[imported.length - 1].response;
      setActiveImportId(lastImport.importId);
      const importedCompanies = [
        ...new Set(selectedPackages.flatMap((item) => item.companies ?? [])),
      ];
      setSelectedCompanyValue(
        importedCompanies.length === 0
          ? "__unassigned__"
          : importedCompanies.length === 1 &&
              selectedPackages.every((item) => item.companies?.length)
            ? importedCompanies[0]
            : "__multiple__"
      );
      await invalidateNetwork();
      setSelectedId(lastImport.firstId ?? "");
      if (lastImport.firstId && selectedPackageIds.length) {
        const { bounds } = await api<{
          bounds: [number, number, number, number] | null;
        }>(
          `/assets/bounds?importIds=${selectedPackageIds.join(",")}`
        );
        if (bounds && map.current) {
          setMapQueryBounds(bounds);
          map.current.fitBounds(bounds, {
            padding: 64,
            maxZoom: 12,
            duration: 500,
          });
        } else {
          await focusGeometry(lastImport.firstId);
        }
      }
      if (errors.length) {
        const message = `${imported.length} dari ${files.length} file berhasil; ${errors.length} gagal.`;
        setFileError(`${message} ${errors.join(", ")}`);
        notify(message, "error");
      } else {
        const summaries = imported.flatMap(({ response }) => response.mancore ? [response.mancore] : []);
        const matched = summaries.reduce((count, item) => count + item.matched, 0);
        const issues = summaries.flatMap(item => item.issues);
        notify(`${imported.length} file jaringan berhasil diimpor.${matched ? ` Mancore terbaca untuk ${matched} aset.` : ""}`);
        if (issues.length) {
          const labels: Record<string, string> = {
            duplicate_asset_id: "ID Aset duplikat",
            broken_all_link: "tautan Semua Core putus",
            broken_idle_link: "tautan Idle Core putus",
            invalid_all_table: "tabel Semua Core tidak valid",
            idle_count_mismatch: "angka Idle berbeda dari tabel",
          };
          const examples = issues.slice(0, 3).map(issue => `${issue.assetId}: ${labels[issue.code] ?? issue.code}`);
          setFileError(`${issues.length} catatan impor Mancore. ${examples.join(" · ")}`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "File tidak dapat dibaca.";
      setFileError(message);
      notify(message, "error");
    } finally {
      setImporting(false);
    }
  }
  function toggleMapPackage(id: string) {
    const next = checklistImportIds.includes(id)
      ? checklistImportIds.filter((item) => item !== id)
      : [...checklistImportIds, id];
    setPendingImportIds(
      next.length === selectedImportIds.length &&
        next.every((item) => selectedImportIds.includes(item))
        ? null
        : next
    );
  }
  function setVisibleMapPackagesChecked(checked: boolean) {
    const visibleIds = new Set(visiblePackageIds);
    const next = checked
      ? [...new Set([...checklistImportIds, ...visiblePackageIds])]
      : checklistImportIds.filter((id) => !visibleIds.has(id));
    setPendingImportIds(
      next.length === selectedImportIds.length &&
        next.every((item) => selectedImportIds.includes(item))
        ? null
        : next
    );
  }
  function applyPendingMapPackages() {
    if (!pendingImportIds) {
      return;
    }
    const next = pendingImportIds;
    setSelectedImportIds(next);
    setPendingImportIds(null);
    setSelectedId("");
    setAssetPopup(null);
    setAssetChoices(null);
    setSelectedIconCategories(null);
    setAssetPage(1);
    setFileError("");
    const nextActiveId = next.includes(activeImportId)
      ? activeImportId
      : (next[next.length - 1] ?? "");
    setActiveImportId(nextActiveId);
    if (!next.length) {
      packageBoundsRequest.current += 1;
      setFittingPackages(false);
      setMapQueryBounds(null);
      return;
    }
    setProvinceCode("");
    void fitMapToPackages(next);
  }
  async function fitMapToPackages(ids: string[]) {
    const request = ++packageBoundsRequest.current;
    setFittingPackages(true);
    try {
      const selectedIds = new Set(ids);
      const packages = importPackages.filter((item) => selectedIds.has(item.id));
      let bounds: MapImportPackage["bounds"] = null;
      if (packages.length === selectedIds.size && packages.every((item) => item.bounds !== undefined)) {
        const extent = new LngLatBounds();
        for (const item of packages) {
          if (item.bounds) extent.extend(item.bounds);
        }
        if (!extent.isEmpty()) bounds = extent.toArray().flat() as NonNullable<MapImportPackage["bounds"]>;
      } else {
        ({ bounds } = await api<{
          bounds: [number, number, number, number] | null;
        }>(`/assets/bounds?importIds=${ids.join(",")}`));
      }
      if (request !== packageBoundsRequest.current || !map.current) return;
      if (!bounds) {
        setFileError("Paket terpilih belum memiliki aset yang bisa ditampilkan.");
        return;
      }
      map.current.fitBounds(bounds, { padding: 64, maxZoom: 12, duration: 0 });
      refreshMapBounds.current?.();
    } catch {
      if (request === packageBoundsRequest.current) {
        setFileError("Batas paket peta gagal dimuat.");
      }
    } finally {
      if (request === packageBoundsRequest.current) setFittingPackages(false);
    }
  }
  function selectCompanyPackages(company: string) {
    setSelectedCompanyValue(company);
    setPendingImportIds(null);
    const matchingPackages = company
      ? company === "__unassigned__"
        ? importPackages.filter((item) => !item.companies?.length)
        : importPackages.filter((item) => item.companies?.includes(company))
      : [];
    const packageIds = matchingPackages.map((item) => item.id);
    const nextActiveId = packageIds.includes(activeImportId)
      ? activeImportId
      : (packageIds[packageIds.length - 1] ?? "");
    setSelectedImportIds(packageIds);
    setActiveImportId(nextActiveId);
    setSelectedId("");
    setAssetPopup(null);
    setAssetChoices(null);
    setSelectedIconCategories(null);
    setAssetPage(1);
    setFileError("");
    if (!packageIds.length) {
      packageBoundsRequest.current += 1;
      setFittingPackages(false);
      setMapQueryBounds(selectedProvince?.bounds ?? null);
      return;
    }
    setProvinceCode("");
    void fitMapToPackages(packageIds);
  }
  async function downloadNetworkFile(format: "kml" | "kmz" | "xlsx") {
    setExporting(true);
    setFileError("");
    try {
      const boundsQuery = activeImportId
        ? `?importId=${encodeURIComponent(activeImportId)}`
        : provinceCode
          ? `?provinceCode=${encodeURIComponent(provinceCode)}`
          : "";
      const { bounds } = await api<{
        bounds: [number, number, number, number] | null;
      }>(`/assets/bounds${boundsQuery}`);
      if (!bounds) {
        throw new Error("Belum ada aset jaringan untuk diunduh.");
      }
      const padding = 0.000_001;
      const bbox = [
        Math.max(-180, bounds[0] - padding),
        Math.max(-90, bounds[1] - padding),
        Math.min(180, bounds[2] + padding),
        Math.min(90, bounds[3] + padding),
      ].join(",");
      const assets = await api<NetworkAsset[]>(
        `/assets/map?bbox=${bbox}&zoom=24${activeImportId ? `&importId=${encodeURIComponent(activeImportId)}` : provinceCode ? `&provinceCode=${encodeURIComponent(provinceCode)}` : ""}`
      );
      if (!assets.some((asset) => asset.geometry)) {
        throw new Error("Belum ada geometri aset jaringan untuk diunduh.");
      }
      const baseName = `atlas-data-jaringan${
        selectedProvince
          ? `-${selectedProvince.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/gu, "-")
              .replace(/^-|-$/gu, "")}`
          : ""
      }`;
      if (format === "xlsx") {
        const workbook = await buildNetworkWorkbook(assets);
        const buffer = await workbook.xlsx.writeBuffer();
        downloadBlob(
          new Blob([buffer], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
          `${baseName}.xlsx`
        );
      } else {
        const kml = networkKml(assets);
        if (format === "kml") {
          downloadBlob(
            new Blob([kml], {
              type: "application/vnd.google-earth.kml+xml;charset=utf-8",
            }),
            `${baseName}.kml`
          );
        } else {
          const { default: JSZip } = await import("jszip");
          const archive = new JSZip();
          archive.file("doc.kml", kml);
          downloadBlob(
            await archive.generateAsync({
              type: "blob",
              compression: "DEFLATE",
            }),
            `${baseName}.kmz`
          );
        }
      }
      setFileModal(null);
    } catch (error) {
      setFileError(
        error instanceof Error ? error.message : "File peta tidak dapat dibuat."
      );
    } finally {
      setExporting(false);
    }
  }
  function saveAssetDetails(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSegment) {
      return;
    }
    const form = new FormData(event.currentTarget);
    updateAsset.mutate({
      id: selectedSegment.id,
      data: {
        area: String(form.get("area")),
        cableType: String(form.get("cableType")),
        totalCores: Number(form.get("totalCores")),
        installation: String(form.get("installation")),
        side: String(form.get("side")),
      },
    });
  }
  async function previewRoute() {
    if (routePoints.length < 2) {
      return;
    }
    setRouteLoading(true);
    setRouteError("");
    try {
      const payload = await api<{
        geometry?: LineString;
        distanceMeters?: number;
      }>("/routes/preview", {
        method: "POST",
        data: { coordinates: routePoints },
      });
      if (!payload.geometry) {
        throw new Error("Rute jalan tidak dapat dihitung.");
      }
      setRoutePreview({
        type: "Feature",
        id: "route-preview",
        properties: {
          id: "route-preview",
          name: `Pratinjau rute ${confirmedRoutes.length + 1}`,
          status: "preview",
        },
        geometry: payload.geometry,
      });
      setRouteDistance(payload.distanceMeters ?? null);
      setRouteError("");
      const coordinates = payload.geometry.coordinates;
      const first = coordinates[0] as Coordinate;
      map.current?.fitBounds(
        coordinates.reduce(
          (bounds, point) => bounds.extend(point as Coordinate),
          new LngLatBounds(first, first)
        ),
        { padding: 50, maxZoom: 15 }
      );
    } catch (error) {
      setRouteError(
        error instanceof Error
          ? error.message
          : "Layanan routing tidak tersedia."
      );
    } finally {
      setRouteLoading(false);
    }
  }
  function confirmRoute() {
    if (!routePreview) {
      return;
    }
    const id = `route-${Date.now()}`;
    setConfirmedRoutes((current) => [
      ...current,
      {
        ...routePreview,
        id,
        properties: {
          ...routePreview.properties,
          id,
          name: `Rute ${current.length + 1}`,
          status: "saved",
        },
      },
    ]);
    setRoutePreview(null);
    setPoints([]);
    setRouteDistance(null);
  }
  const focusGeometry = async (id: string, existing?: Geometry | null, fitEntireCable = false) => {
    const instance = map.current;
    const request = ++geometryFocusRequest.current;
    if (!instance) {
      return;
    }
    try {
      const geometry =
        existing ??
        (
          await api<{
            geometry: Geometry | null;
          }>(`/assets/${id}/geometry`)
        ).geometry;
      if (!geometry || map.current !== instance || geometryFocusRequest.current !== request) {
        return;
      }
      if (geometry.type === "Point") {
        map.current.flyTo({
          center: firstCoordinate(geometry),
          zoom: Math.max(map.current.getZoom(), 16),
          essential: true,
        });
        return;
      }
      const bounds = new LngLatBounds();
      geometryBounds(geometry, bounds);
      if (!bounds.isEmpty()) {
        if (fitEntireCable) {
          instance.fitBounds(bounds, { padding: 48, maxZoom: 17, duration: 500 });
          instance.getContainer().scrollIntoView({ block: "nearest", inline: "nearest" });
          return;
        }
        const camera = map.current.cameraForBounds(bounds, { padding: 64 });
        const currentZoom = map.current.getZoom();
        if (camera) {
          map.current.easeTo({
            ...camera,
            zoom: Math.max(
              currentZoom,
              Math.min(camera.zoom ?? currentZoom, 14)
            ),
            duration: 500,
          });
        }
      }
    } catch {
      setMapError(true);
    }
  };
  const focusAsset = async (asset: NetworkAsset) => {
    setListSelection(asset);
    setSelectedId(asset.id);
    setSearch("");
    setIsSegmentPickerOpen(false);
    setAssetPopup(null);
    setAssetChoices(null);
    await focusGeometry(asset.id, asset.geometry, asset.assetType === "segment");
  };
  return (
    <>
      <PageHeader
        subtitle="Jelajahi aset, impor data jaringan, dan rencanakan jalur kabel mengikuti jalan."
        title="Peta jaringan"
      />
      <button type="button" className="btn btn-outline-primary mb-3" onClick={() => setWholesaleList(true)}>
        Circuit List Wholesale
      </button>
      {wholesaleList && !wholesaleTrace && <WholesaleCircuitList onClose={() => setWholesaleList(false)}
        onTrace={(circuit, track) => setWholesaleTrace({ circuit, track })} />}
      {wholesaleTrace && <CoreSegmentMap assetId={wholesaleTrace.track.assetId} initialCore={wholesaleTrace.track.coreNumber}
        initialCircuit={wholesaleTrace.circuit} initialSide={wholesaleTrace.track.startSide}
        admin={user?.role === "ADMIN"} onClose={() => setWholesaleTrace(undefined)} />}
      <div className="map-layout">
        <section
          aria-busy={
            !(mapReady || mapError) ||
            fittingPackages ||
            (Boolean(provinceCode || selectedImportIds.length) &&
              mapAssetsQuery.isLoading)
          }
          className="map-canvas-wrap"
        >
          <section
            aria-label="Peta jaringan ATLAS"
            className={`map-canvas ${mode === "idle" ? "" : "map-picking"}`}
            ref={mapElement}
          />
          <section
            aria-label="Pilih perusahaan dan paket KMZ"
            className="map-package-picker"
          >
            <div className="map-company-field">
              <header>
                <label
                  className="form-label fw-semibold text-uppercase mb-1"
                  htmlFor="map-company-select"
                >
                  Pilih perusahaan
                </label>
              </header>
              <select
                className="form-select form-select-sm map-package-control"
                disabled={
                  (mapImportsQuery.isPending && !mapImportsQuery.data) ||
                  (mapImportsQuery.isError && !mapImportsQuery.data) ||
                  !importPackages.length
                }
                id="map-company-select"
                onChange={(event) => selectCompanyPackages(event.target.value)}
                value={selectedCompanyValue}
              >
                <option value="">
                  {mapImportsQuery.isPending && !mapImportsQuery.data
                    ? "Memuat daftar perusahaan…"
                    : "Pilih perusahaan"}
                </option>
                {companyOptions.map((company) => (
                  <option key={company} value={company}>
                    {company},{" "}
                    {
                      importPackages.filter((item) =>
                        item.companies?.includes(company)
                      ).length
                    }{" "}
                    paket
                  </option>
                ))}
                {hasUnassignedCompanyPackages && (
                  <option value="__unassigned__">
                    Tanpa perusahaan,{" "}
                    {
                      importPackages.filter((item) => !item.companies?.length)
                        .length
                    }{" "}
                    paket
                  </option>
                )}
                {selectedCompanyValue === "__multiple__" && (
                  <option disabled value="__multiple__">
                    Beberapa perusahaan
                  </option>
                )}
              </select>
            </div>
            <div className="map-package-field">
              <header>
                <span className="form-label fw-semibold text-uppercase mb-0">
                  Paket jaringan
                </span>
                <button
                  aria-label="Riwayat proses impor"
                  className="map-package-history"
                  onClick={() => {
                    setShowImportHistory(true);
                    void mapImportsQuery.refetch();
                  }}
                  title="Riwayat proses impor"
                  type="button"
                >
                  <i aria-hidden="true" className="bi bi-clock-history" />
                </button>
              </header>
              <details
                onToggle={(event) => {
                  if (event.currentTarget.open && !canSelectCompanyPackages) {
                    event.currentTarget.open = false;
                    return;
                  }
                  setPackageMenuOpen(event.currentTarget.open);
                  if (!event.currentTarget.open) setExpandedPackageFolders(new Set());
                  if (!event.currentTarget.open && pendingImportIds !== null) {
                    applyPendingMapPackages();
                  }
                }}
                ref={packageMenuRef}
              >
                <summary
                  aria-disabled={!canSelectCompanyPackages}
                  className={`form-select form-select-sm map-package-control map-package-trigger ${canSelectCompanyPackages ? "" : "is-disabled"}`}
                  onClick={(event) => {
                    if (!canSelectCompanyPackages) event.preventDefault();
                  }}
                  tabIndex={canSelectCompanyPackages ? 0 : -1}
                >
                  <span title={activeImportPackage?.name}>
                    {activeImportPackage?.name ??
                      (selectedCompanyValue
                        ? "Tidak ada paket tersedia"
                        : "Pilih perusahaan terlebih dahulu")}
                  </span>
                </summary>
                {packageMenuOpen && <div className="map-package-menu">
                    {mapImportsQuery.isPending && <small>Memuat paket…</small>}
                    {mapImportsQuery.isError && (
                      <small className="text-danger">
                        Daftar paket gagal dimuat.
                      </small>
                    )}
                    {!(
                      mapImportsQuery.isPending ||
                      mapImportsQuery.isError ||
                      mapImportsQuery.data?.length
                    ) && (
                      <small>
                        Belum ada paket. Impor file KML/KMZ untuk memulai.
                      </small>
                    )}
                    {companyPackages.length > 0 && (
                      <div className="map-package-bulk-actions">
                        <label>
                          <input
                            checked={allVisiblePackagesSelected}
                            onChange={(event) => setVisibleMapPackagesChecked(event.currentTarget.checked)}
                            ref={(input) => {
                              if (input) input.indeterminate = !allVisiblePackagesSelected && !noVisiblePackagesSelected;
                            }}
                            type="checkbox"
                          />
                          Pilih semua
                        </label>
                        <span>{companyPackages.length} paket</span>
                      </div>
                    )}
                    {companyPackages.map((item) => {
                      const selected = checklistImportIds.includes(item.id);
                      const active = activeImportId === item.id;
                      return (
                        <div
                          className={`map-package-option ${selected ? "selected" : ""}`}
                          key={item.id}
                        >
                          <input
                            aria-label={`Tampilkan ${item.name}`}
                            checked={selected}
                            onChange={() => toggleMapPackage(item.id)}
                            type="checkbox"
                          />
                          <button
                            onClick={() => {
                              if (!selectedImportIds.includes(item.id)) {
                                if (!selected) {
                                  toggleMapPackage(item.id);
                                }
                                return;
                              }
                              setActiveImportId(item.id);
                              if (pendingImportIds === null && packageMenuRef.current) {
                                packageMenuRef.current.open = false;
                              }
                            }}
                            type="button"
                          >
                            <span>
                              <b title={item.name}>{item.name}</b>
                              <small>
                                {item.importedCount.toLocaleString("id-ID")} objek,{" "}
                                {item.folderPaths.length.toLocaleString("id-ID")}{" "}
                                folder KMZ
                              </small>
                            </span>
                            {active && <b>AKTIF</b>}
                          </button>
                          {item.folderPaths.length > 0 && (
                            <details className="map-package-folder-list" onToggle={(event) => {
                              const open = event.currentTarget.open;
                              setExpandedPackageFolders((current) => {
                                if (current.has(item.id) === open) return current;
                                const next = new Set(current);
                                if (open) next.add(item.id);
                                else next.delete(item.id);
                                return next;
                              });
                            }}>
                              <summary
                                aria-label={`Lihat ${item.folderPaths.length} folder KMZ`}
                                title="Lihat folder KMZ"
                              >
                                <i className="bi bi-folder2-open" />
                              </summary>
                              {expandedPackageFolders.has(item.id) && <div>
                                <b>
                                  Folder dalam KMZ, {item.folderPaths.length}
                                </b>
                                {item.folderPaths.map((name) => (
                                  <small key={name} title={name}>
                                    {name}
                                  </small>
                                ))}
                              </div>}
                            </details>
                          )}
                        </div>
                      );
                    })}
                </div>}
              </details>
              {selectedImportPackages.length > 0 && (
                <small className="map-package-summary">
                  {selectedImportPackages.length} paket ditampilkan, paket aktif
                  digunakan untuk edit dan ekspor
                </small>
              )}
            </div>
            <small className="map-package-guidance">
              {mapImportsQuery.isError && !mapImportsQuery.data ? (
                <>
                  Daftar perusahaan dan paket gagal dimuat.{" "}
                  <button
                    className="btn btn-sm btn-outline-primary"
                    onClick={() => void mapImportsQuery.refetch()}
                    type="button"
                  >
                    Coba lagi
                  </button>
                </>
              ) : mapImportsQuery.isPending && !mapImportsQuery.data ? (
                "Memuat daftar perusahaan dan paket jaringan…"
              ) : !importPackages.length ? (
                "Belum ada paket jaringan. Impor data KML atau KMZ untuk memulai."
              ) : !selectedCompanyValue || selectedCompanyValue === "__multiple__" ? (
                "Pilih perusahaan untuk melihat paket jaringan yang tersedia."
              ) : !companyPackages.length ? (
                "Belum ada paket jaringan untuk perusahaan ini."
              ) : (
                "Daftar paket mengikuti perusahaan yang dipilih. Perubahan diterapkan saat panel paket ditutup."
              )}
            </small>
          </section>
          {showImportHistory && (
            <div className="map-import-history-backdrop">
              <section
                aria-labelledby="map-import-history-title"
                aria-modal="true"
                className="map-import-history"
                role="dialog"
              >
                <header>
                  <div>
                    <h2 id="map-import-history-title">Riwayat proses impor</h2>
                    <p>Hasil dan akun yang mengimpor paket KML/KMZ.</p>
                  </div>
                  <button
                    aria-label="Tutup"
                    className="btn-close"
                    onClick={() => setShowImportHistory(false)}
                    type="button"
                  />
                </header>
                <div aria-live="polite" className="map-import-history-list">
                  {importing && (
                    <div className="map-import-history-item is-running">
                      <b>
                        <span className="spinner-border spinner-border-sm me-2" />
                        Sedang diproses
                      </b>
                      <small>{importAttemptName}</small>
                    </div>
                  )}
                  {fileError && (
                    <div className="map-import-history-item is-failed">
                      <b>Impor gagal</b>
                      <small>
                        {importAttemptName}, {fileError}
                      </small>
                    </div>
                  )}
                  {mapImportsQuery.isPending && (
                    <small>Memuat riwayat impor…</small>
                  )}
                  {mapImportsQuery.isError && (
                    <small className="text-danger">
                      Riwayat impor gagal dimuat.
                    </small>
                  )}
                  {mapImportsQuery.data?.map((item) => (
                    <article className="map-import-history-item" key={item.id}>
                      <b>
                        {item.name}
                        <span>Berhasil</span>
                      </b>
                      <small>
                        {item.importedCount.toLocaleString("id-ID")} objek,{" "}
                        {item.segmentCount.toLocaleString("id-ID")} kabel,{" "}
                        {item.folderPaths.length.toLocaleString("id-ID")} folder
                        KMZ
                      </small>
                      <small>
                        Diimpor oleh{" "}
                        {item.actorName ||
                          item.actorEmail ||
                          "Akun tidak diketahui"}
                        {item.actorName && item.actorEmail
                          ? `, ${item.actorEmail}`
                          : ""}
                      </small>
                      <small>
                        {new Date(item.createdAt).toLocaleString("id-ID", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </small>
                    </article>
                  ))}
                  {!importing &&
                    !fileError &&
                    !mapImportsQuery.isPending &&
                    !mapImportsQuery.isError &&
                    !mapImportsQuery.data?.length && (
                      <small>Belum ada riwayat impor.</small>
                    )}
                </div>
                <footer>
                  <button
                    className="btn btn-light"
                    onClick={() => setShowImportHistory(false)}
                    type="button"
                  >
                    Tutup
                  </button>
                </footer>
              </section>
            </div>
          )}
          {((!mapReady && !mapError) ||
            fittingPackages ||
            (Boolean(provinceCode || selectedImportIds.length) &&
              mapAssetsQuery.isLoading)) && (
            <div
              aria-live="polite"
              className="position-absolute translate-middle d-flex align-items-center bg-body rounded-3 start-50 top-50 gap-3 border px-4 py-3 shadow"
              role="status"
              style={{ zIndex: 5, pointerEvents: "none" }}
            >
              <span
                aria-hidden="true"
                className="spinner-border spinner-border-sm text-primary"
              />
              <span className="text-nowrap">Memuat data peta…</span>
            </div>
          )}
          {mapAssetsQuery.isError && (
            <div className="map-error" role="alert">
              Data aset gagal dimuat.{" "}
              <button
                className="btn btn-sm btn-outline-danger ms-2"
                onClick={() => void mapAssetsQuery.refetch()}
                type="button"
              >
                Coba lagi
              </button>
            </div>
          )}
          <div className="map-top-actions">
            <button
              aria-pressed={satelliteEnabled}
              className="btn btn-light atlas-choice"
              disabled={!mapReady}
              onClick={() => {
                const next = !satelliteEnabled;
                map.current?.setLayoutProperty(
                  "satellite-imagery",
                  "visibility",
                  next ? "visible" : "none"
                );
                setSatelliteEnabled(next);
              }}
              type="button"
            >
              <i aria-hidden="true" className="bi bi-layers me-1" />
              Satelit
            </button>
            <button
              aria-pressed={globeEnabled}
              className="btn btn-light atlas-choice"
              disabled={!mapReady}
              onClick={() => {
                const instance = map.current;
                if (!instance) {
                  return;
                }
                if (globeEnabled) {
                  instance.setProjection({ type: "mercator" });
                  instance.setMaxBounds(indonesiaBounds);
                  if (previousMapView.current && instance.getZoom() < 4) {
                    instance.flyTo(previousMapView.current);
                  }
                } else {
                  const center = instance.getCenter();
                  previousMapView.current = {
                    center: [center.lng, center.lat],
                    zoom: instance.getZoom(),
                    bearing: instance.getBearing(),
                    pitch: instance.getPitch(),
                  };
                  instance.setMaxBounds(null);
                  instance.setProjection({ type: "globe" });
                  instance.flyTo({
                    center: [118, -2.5],
                    zoom: 1.5,
                    pitch: 0,
                    bearing: 0,
                  });
                }
                setGlobeEnabled(!globeEnabled);
              }}
              type="button"
            >
              <i aria-hidden="true" className="bi bi-globe2 me-1" />
              {globeEnabled ? "Peta" : "Globe"}
            </button>
            {user?.role === "ADMIN" && (
              <div className="map-file-actions">
                <button
                  aria-busy={importing}
                  className="btn btn-light"
                  disabled={importing}
                  onClick={() => setFileModal("import")}
                  type="button"
                >
                  {importing ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="spinner-border spinner-border-sm me-1"
                        role="status"
                      />
                      Mengimpor...
                    </>
                  ) : (
                    <>
                      <i className="bi bi-upload me-1" />
                      Impor
                    </>
                  )}
                </button>
                <button
                  className="btn btn-light"
                  onClick={() => setFileModal("download")}
                  type="button"
                >
                  <i className="bi bi-download me-1" />
                  Unduh
                </button>
              </div>
            )}
            <details className="map-icon-filter" ref={iconFilter} onToggle={(event) => setIconFilterOpen(event.currentTarget.open)}>
                <summary>
                  <i className="bi bi-funnel" />
                  <span>Filter ikon</span>
                  <b>
                    {activeIconCategories.length}/{iconCategoryCounts.length}
                  </b>
                </summary>
                <div className="map-icon-filter-menu">
                  <div className="map-icon-filter-actions">
                    <button
                      onClick={() =>
                        setSelectedIconCategories(
                          iconCategoryCounts.map(([category]) => category)
                        )
                      }
                      type="button"
                    >
                      Pilih semua
                    </button>
                    <button
                      onClick={() => setSelectedIconCategories([])}
                      type="button"
                    >
                      Bersihkan
                    </button>
                  </div>
                  <input
                    aria-label="Cari kategori ikon"
                    onChange={(event) =>
                      setIconCategorySearch(event.target.value)
                    }
                    placeholder="Cari jenis ikon"
                    value={iconCategorySearch}
                  />
                  <div className="map-icon-filter-list">
                    {iconCategoryCounts
                      .filter(([category]) =>
                        category
                          .toLowerCase()
                          .includes(iconCategorySearch.toLowerCase())
                      )
                      .map(([category, count]) => (
                        <label key={category}>
                          <input
                            checked={activeIconCategories.includes(category)}
                            onChange={(event) =>
                              setSelectedIconCategories((current) =>
                                event.target.checked
                                  ? [
                                      ...(current ?? activeIconCategories),
                                      category,
                                    ]
                                  : (current ?? activeIconCategories).filter(
                                      (item) => item !== category
                                    )
                              )
                            }
                            type="checkbox"
                          />
                          {iconPreview(category)}
                          <span>{category}</span>
                          <small>{count.toLocaleString("id-ID")}</small>
                        </label>
                      ))}
                  </div>
                  {!iconCategoryCounts.length && (
                    <small className="map-icon-filter-empty">
                      Belum ada ikon titik.
                    </small>
                  )}
                </div>
            </details>
          </div>
          {(mode !== "idle" || routeError) && (
            <div className="route-map-message" role="status">
              {mode === "start"
                ? "Klik peta untuk memilih titik awal."
                : mode === "waypoint"
                  ? "Klik peta untuk menambah waypoint."
                  : mode === "end"
                    ? "Klik peta untuk memilih titik akhir."
                    : routeError}
            </div>
          )}
          {mapError && (
            <div className="map-error">
              <i className="bi bi-wifi-off me-2" />
              Peta tidak dapat dimuat. Periksa koneksi internet Anda.
            </div>
          )}
          {(assetPopup || assetChoices?.length) &&
            (() => {
              if (assetChoices?.length) {
                return (
                  <div
                    aria-label="Pilih aset pada titik ini"
                    className="map-asset-popup map-asset-chooser"
                    ref={popupElement}
                    role="dialog"
                    style={popupPosition}
                  >
                    <header className="map-asset-popup-header">
                      <div>
                        <h3>Pilih aset pada titik ini</h3>
                        <small>
                          {assetChoices.length} aset bertumpuk di area klik.
                        </small>
                      </div>
                      <button
                        aria-label="Tutup pilihan aset"
                        className="btn-close"
                        onClick={() => setAssetChoices(null)}
                        type="button"
                      />
                    </header>
                    <input
                      aria-label="Cari aset di titik ini"
                      className="form-control form-control-sm map-asset-choice-search"
                      onChange={(event) => setAssetChoiceSearch(event.target.value)}
                      placeholder="Cari nama atau jenis aset"
                      type="search"
                      value={assetChoiceSearch}
                    />
                    <div className="map-asset-choice-list">
                      {visibleAssetChoices?.map((asset) => (
                        <button
                          aria-label={`Pilih ${assetIconCategory(asset)}, ${assetDetailTitle(asset)}`}
                          className="map-asset-choice-option"
                          key={asset.id}
                          onClick={() => {
                            setAssetChoices(null);
                            setSelectedId("");
                            setAssetPage(1);
                            setSearch("");
                            setIsSegmentPickerOpen(false);
                            setAssetListTab("network");
                            setAssetPopup(asset);
                          }}
                          type="button"
                        >
                          <span className="map-asset-choice-name">
                            {asset.name}
                          </span>
                          <small>
                            {assetIconCategory(asset)}
                            {asset.area ? `, ${asset.area}` : ""}
                          </small>
                        </button>
                      ))}
                      {!visibleAssetChoices?.length && (
                        <p className="map-asset-choice-empty">
                          Tidak ada aset yang cocok dengan pencarian.
                        </p>
                      )}
                    </div>
                  </div>
                );
              }
              if (!assetPopup) {
                return null;
              }
              const coordinate = firstCoordinate(assetPopup.geometry);
              const popupLength =
                assetPopup.id === selectedSegment?.id
                  ? cableLengthMeters(selectedCableGeometry)
                  : cableLengthMeters(assetPopup.geometry);
              const attributes = assetPopup.attributes ?? {};
              const savedFields = attributes.__kmlDetailFields;
              const sourceFields: Array<[string, unknown]> = Array.isArray(
                savedFields
              )
                ? savedFields.filter(
                    (field): field is [string, unknown] =>
                      Array.isArray(field) &&
                      field.length === 2 &&
                      typeof field[0] === "string"
                  )
                : Object.entries(attributes).filter(
                    ([key]) =>
                      !(
                        key.startsWith("__") ||
                        [
                          "name",
                          "description",
                          "folderPath",
                          "styleUrl",
                        ].includes(key)
                      )
                  );
              const originalKmzFields: Array<[string, unknown]> = [
                ...sourceFields.filter(
                  ([key]) => key.trim().toLowerCase() !== "nama objek"
                ),
                ...["description", "folderPath", "styleUrl"]
                  .filter(
                    (key) =>
                      attributes[key] !== undefined &&
                      !sourceFields.some(([label]) => label === key)
                  )
                  .map((key): [string, unknown] => [
                    key === "folderPath"
                      ? "Folder KMZ"
                      : key === "description"
                        ? "Deskripsi"
                        : key,
                    attributes[key],
                  ]),
              ];
              const fields: Array<[string, unknown]> = (
                assetPopup.source === "kml"
                  ? originalKmzFields
                  : ([
                      ["Nama objek", assetPopup.name],
                      [
                        "Tipe perangkat",
                        assetPopup.attributes?.assetKind ??
                          assetPopup.assetType,
                      ],
                      ["Tipe geometri", assetPopup.geometry?.type],
                      [
                        "Tipe jaringan",
                        assetPopup.attributes?.networkType ??
                          assetPopup.attributes?.routeType,
                      ],
                      ["Area", assetPopup.area],
                      ["Tipe kabel", assetPopup.cableType],
                      ...(assetPopup.assetType === "segment"
                        ? ([
                            [
                              "Jumlah core",
                              assetPopup.totalCores > 0
                                ? `${assetPopup.totalCores.toLocaleString("id-ID")} core`
                                : "Belum tercantum di data kabel",
                            ],
                            [
                              "Panjang kabel",
                              selectedSegmentGeometry.isPending &&
                              assetPopup.id === selectedSegment?.id
                                ? "Menghitung…"
                                : popupLength === null
                                  ? "Geometri garis tidak tersedia"
                                  : popupLength >= 1000
                                    ? `${(popupLength / 1000).toFixed(2)} km`
                                    : `${Math.round(popupLength)} m`,
                            ],
                          ] as Array<[string, unknown]>)
                        : []),
                      ["Metode instalasi", assetPopup.installation],
                      ["Sisi jalan", assetPopup.side],
                      ["Nomor tiang", assetPopup.pole],
                      ["ODC", assetPopup.odc],
                      ["ODP", assetPopup.odp],
                      ...Object.entries(assetPopup.attributes ?? {})
                        .filter(([key]) => !key.startsWith("__"))
                        .map(
                          ([key, value]) => [key, value] as [string, unknown]
                        ),
                      ["Longitude", coordinate[0]],
                      ["Latitude", coordinate[1]],
                    ] as Array<[string, unknown]>)
              ).filter(
                (entry): entry is [string, unknown] =>
                  entry[1] !== undefined &&
                  entry[1] !== null &&
                  (assetPopup.source === "kml" || entry[1] !== "")
              );
              const mancore = attributes.__mancoreSummary as { total: number; idle: number } | undefined;
              const assetCode = String(attributes.ID_Aset ?? attributes["ID Aset"] ?? assetDetailTitle(assetPopup));
              const popupFields = mancore
                ? [["Jumlah Core", mancore.total], ["Idle Core", mancore.idle], ...fields.filter(([label]) =>
                    !/^(jumlah|idle)[\s_-]*core$/iu.test(label.trim()))] as Array<[string, unknown]>
                : fields;
              return (
                <div
                  aria-label="Detail aset"
                  className="map-asset-popup"
                  ref={popupElement}
                  role="dialog"
                  style={popupPosition}
                >
                  <header className="map-asset-popup-header">
                    <div>
                      <h3>
                        {assetDetailTitle(assetPopup)}
                      </h3>
                      {assetPopup.source === "kml" && (
                        <small>Atribut asli dari KMZ</small>
                      )}
                    </div>
                    <button
                      aria-label="Tutup"
                      className="btn-close"
                      onClick={() => {
                        setAssetPopup(null);
                        setAssetChoices(null);
                      }}
                      type="button"
                    />
                  </header>
                  <DetailTable
                    className="map-asset-popup-table"
                    label="Atribut detail aset"
                    rows={popupFields.map(([label, value], index) => ({
                      key: String(index),
                      label,
                      value: mancore && (label === "Jumlah Core" || label === "Idle Core") ? (
                        <span className="d-inline-flex flex-wrap align-items-center gap-2">
                          {String(value)}
                          <button type="button" className="btn btn-link btn-sm p-0"
                            aria-label={label === "Idle Core" ? "Lihat detail Idle Core" : "Lihat detail Semua Core"}
                            onClick={() => setMancoreView({ id: assetPopup.id, filter: label === "Idle Core" ? "idle" : "all" })}>
                            Lihat detail
                          </button>
                        </span>
                      ) : String(value),
                    }))}
                  />
                  {mancoreView?.id === assetPopup.id && mancore && (
                    <MancoreDialog id={assetPopup.id} assetCode={assetCode} initialFilter={mancoreView.filter}
                      cable={assetPopup.assetType === "segment"} admin={user?.role === "ADMIN"} onClose={() => setMancoreView(undefined)} />
                  )}
                  {assetPopup.source === "kml" &&
                    assetPopup.assetType === "segment" && (
                      <div className="border-top small mt-3 pt-2">
                        <strong>
                          Panjang kabel (dihitung dari geometri KMZ)
                        </strong>
                        <div>
                          {selectedSegmentGeometry.isPending &&
                          assetPopup.id === selectedSegment?.id
                            ? "Menghitung…"
                            : popupLength === null
                              ? "Geometri garis tidak tersedia"
                              : popupLength >= 1000
                                ? `${(popupLength / 1000).toFixed(2)} km`
                                : `${Math.round(popupLength)} m`}
                        </div>
                      </div>
                    )}
                </div>
              );
            })()}
        </section>
          {Boolean(
            proposalSurveys.data?.some(
              (survey) =>
                survey.status === "VERIFIED" &&
                (survey.analysis.proposal || survey.analysis.terminationPlan)
            )
          ) && (
            <div className="alert alert-warning small map-survey-legend">
              Penanda oranye dan garis putus-putus menunjukkan usulan survei
              terverifikasi yang belum menjadi aset aktif. Klik titik atau
              jalur untuk melihat alamat, koordinat, dan hasil pemeriksaan.
              Lingkaran biru kehijauan menandai aset terdata dekat jalur, bukan
              bukti sambungan.
            </div>
          )}
        <aside className="map-sidebar">
          <div className="map-tools">
            <div className="map-search">
              <div
                aria-label="Kategori aset jaringan"
                className="asset-list-tabs"
                role="tablist"
              >
                <button
                  aria-selected={assetListTab === "cables"}
                  className={assetListTab === "cables" ? "active" : ""}
                  onClick={() => {
                    setAssetListTab("cables");
                    setSelectedId("");
                    setAssetPage(1);
                    setSearch("");
                    setIsSegmentPickerOpen(false);
                  }}
                  role="tab"
                  type="button"
                >
                  Kabel
                </button>
                <button
                  aria-selected={assetListTab === "network"}
                  className={assetListTab === "network" ? "active" : ""}
                  onClick={() => {
                    setAssetListTab("network");
                    setSelectedId("");
                    setAssetPage(1);
                    setSearch("");
                    setIsSegmentPickerOpen(false);
                  }}
                  role="tab"
                  type="button"
                >
                  Aset jaringan
                </button>
              </div>
              {assetListTab === "cables" ? (
                <div className="asset-list-filters mt-2">
                  <div>
                    <label
                      className="form-label small mb-1"
                      htmlFor="map-cable-family"
                    >
                      Jenis kabel
                    </label>
                    <select
                      className="form-select form-select-sm"
                      disabled={!(provinceCode || selectedImportIds.length)}
                      id="map-cable-family"
                      onChange={(event) => {
                        setCableFamilyFilter(event.target.value);
                        setAssetPage(1);
                      }}
                      value={cableFamilyFilter}
                    >
                      <option value="all">Semua kabel</option>
                      <option value="feeder">Feeder</option>
                      <option value="backbone">Backbone</option>
                      <option value="distribusi">Distribusi</option>
                      <option value="sub-distribusi">Sub-distribusi</option>
                    </select>
                  </div>
                  <div>
                    <label
                      className="form-label small mb-1"
                      htmlFor="map-cable-status"
                    >
                      Status kabel
                    </label>
                    <select
                      className="form-select form-select-sm"
                      disabled={!(provinceCode || selectedImportIds.length)}
                      id="map-cable-status"
                      onChange={(event) => {
                        setCableStatusFilter(event.target.value);
                        setAssetPage(1);
                      }}
                      value={cableStatusFilter}
                    >
                      <option value="all">Semua status</option>
                      <option value="available">Tersedia</option>
                      <option value="unavailable">Tidak tersedia</option>
                    </select>
                  </div>
                  <div>
                    <label
                      className="form-label small mt-2 mb-1"
                      htmlFor="map-core-filter"
                    >
                      Kapasitas
                    </label>
                    <select
                      className="form-select form-select-sm"
                      disabled={!(provinceCode || selectedImportIds.length)}
                      id="map-core-filter"
                      onChange={(event) => {
                        setCoreFilter(event.target.value);
                        setAssetPage(1);
                      }}
                      value={coreFilter}
                    >
                      <option value="all">Semua kapasitas</option>
                      <option value="segments">Semua segmen</option>
                      <option value="filled">Core sudah diisi</option>
                      <option value="empty">Core belum diisi</option>
                    </select>
                  </div>
                </div>
              ) : (
                <div className="mt-2">
                  <label
                    className="form-label small mb-1"
                    htmlFor="map-network-kind"
                  >
                    Jenis aset
                  </label>
                  <select
                    className="form-select form-select-sm"
                    disabled={!(provinceCode || selectedImportIds.length)}
                    id="map-network-kind"
                    onChange={(event) => {
                      setNetworkKindFilter(event.target.value);
                      setAssetPage(1);
                    }}
                    value={networkKindFilter}
                  >
                    <option value="all">Semua aset jaringan</option>
                    <option value="odc">ODC</option>
                    <option value="odp">ODP</option>
                    <option value="closure">Closure</option>
                    <option value="tiang">Tiang</option>
                  </select>
                </div>
              )}
            </div>
            {user?.role === "ADMIN" && (
              <input
                accept=".kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz"
                className="d-none"
                onChange={(event) => {
                  void importFiles(event.target.files ?? undefined);
                  event.currentTarget.value = "";
                }}
                ref={importInput}
                multiple
                type="file"
              />
            )}
            {fileName && (
              <div aria-live="polite" className="map-file-status" role="status">
                <i className="bi bi-check-circle-fill" />
                <span>
                  <b>Map Package</b>
                  <small>{fileName}</small>
                  <strong>
                    {(fileImportCount ?? 0).toLocaleString("id-ID")} objek,{" "}
                    {(fileImportSegmentCount ?? 0).toLocaleString("id-ID")}{" "}
                    kabel,{" "}
                    {(fileImportFolderCount ?? 0).toLocaleString("id-ID")}{" "}
                    folder,{" "}
                    {(
                      (fileImportCount ?? 0) - (fileImportSegmentCount ?? 0)
                    ).toLocaleString("id-ID")}{" "}
                    aset lain
                  </strong>
                </span>
              </div>
            )}
            {fileError && (
              <div className="alert alert-danger map-alert mb-0 px-3 py-2">
                {fileError}
              </div>
            )}
            {(mode !== "idle" || routePoints.length > 0 || routePreview) && (
              <div className="route-planner">
                <div className="route-planner-title">
                  <b>
                    <i className="bi bi-signpost-2 me-2" />
                    Rute feeder/distribusi
                  </b>
                  <button
                    className="btn btn-sm btn-link"
                    onClick={() => {
                      setSelectionMode("idle");
                      setPoints([]);
                      setRoutePreview(null);
                      setRouteDistance(null);
                      setRouteError("");
                    }}
                    type="button"
                  >
                    Batal
                  </button>
                </div>
                <div className="route-point-count">
                  {routePoints.length} titik dipilih,{" "}
                  {routeDistance === null
                    ? "Jalur akan dihitung dari jalan OSM"
                    : `Jarak jalan ${(routeDistance / 1000).toFixed(2)} km`}
                </div>
                <div className="route-actions">
                  {routePoints.length > 0 && routePoints.length < 9 && (
                    <button
                      className="btn btn-sm btn-light"
                      onClick={() => setSelectionMode("waypoint")}
                      type="button"
                    >
                      <i className="bi bi-plus-circle me-1" />
                      Waypoint
                    </button>
                  )}
                  {routePoints.length > 0 && routePoints.length < 10 && (
                    <button
                      className="btn btn-sm btn-light"
                      onClick={() => setSelectionMode("end")}
                      type="button"
                    >
                      <i className="bi bi-geo-alt me-1" />
                      Pilih titik akhir
                    </button>
                  )}
                  {routePoints.length >= 2 && (
                    <button
                      className="btn btn-sm btn-outline-primary atlas-secondary-action"
                      disabled={routeLoading}
                      onClick={() => void previewRoute()}
                      type="button"
                    >
                      {routeLoading ? (
                        <>
                          <span className="spinner-border spinner-border-sm me-1" />
                          Menghitung
                        </>
                      ) : (
                        "Pratinjau rute"
                      )}
                    </button>
                  )}
                  {routePreview && (
                    <button
                      className="btn btn-sm btn-success"
                      onClick={confirmRoute}
                      type="button"
                    >
                      Tambahkan ke peta
                    </button>
                  )}
                </div>
                {routeError && mode === "idle" && (
                  <div className="route-error" role="alert">
                    {routeError}
                  </div>
                )}
              </div>
            )}
          </div>
          <div
            className={`segment-list ${isSegmentPickerOpen ? "is-open" : ""}`}
          >
            <div className="asset-list-header">
              <label className="asset-list-title" htmlFor="map-asset-search">
                {assetListTab === "cables"
                  ? "Pilih kabel"
                  : "Pilih aset jaringan"}{" "}
                <span className="text-muted">
                  ({(catalogQuery.data?.total ?? 0).toLocaleString("id-ID")})
                </span>
              </label>
              <input
                aria-controls="map-segment-options"
                aria-expanded={isSegmentPickerOpen}
                aria-label={`Cari ${assetListTab === "cables" ? "kabel" : "aset jaringan"}`}
                autoComplete="off"
                className="asset-list-picker form-select form-select-sm"
                id="map-asset-search"
                onBlur={(event) => {
                  const list = event.currentTarget.closest(".segment-list");
                  const nextTarget = event.relatedTarget;
                  const isPaginationTarget =
                    nextTarget instanceof Element &&
                    nextTarget.closest(".asset-pagination");
                  if (
                    !isPaginationTarget &&
                    !list?.contains(nextTarget as Node | null)
                  ) {
                    setIsSegmentPickerOpen(false);
                  }
                }}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setIsSegmentPickerOpen(true);
                }}
                onFocus={() => setIsSegmentPickerOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setSearch("");
                    setIsSegmentPickerOpen(false);
                    event.currentTarget.blur();
                  }
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setIsSegmentPickerOpen(true);
                    window.requestAnimationFrame(() => {
                      document
                        .querySelector<HTMLButtonElement>(
                          "#map-segment-options .segment-item"
                        )
                        ?.focus();
                    });
                  }
                  if (event.key === "Enter" && isSegmentPickerOpen) {
                    document
                      .querySelector<HTMLButtonElement>(
                        "#map-segment-options .segment-item"
                      )
                      ?.click();
                  }
                }}
                placeholder={
                  assetListTab === "cables"
                    ? "Cari kabel…"
                    : "Cari aset jaringan…"
                }
                role="combobox"
                value={
                  isSegmentPickerOpen || !selectedAsset ? search : assetDetailTitle(selectedAsset)
                }
              />
            </div>
            {/* biome-ignore lint/a11y/useSemanticElements: labelled popup of option buttons that the combobox controls; it is not a form fieldset */}
            <div
              aria-label={
                assetListTab === "cables"
                  ? "Daftar kabel"
                  : "Daftar aset jaringan"
              }
              id="map-segment-options"
              role="group"
            >
              {!selectedImportIds.length && (
                <div className="map-empty-list">
                  Pilih perusahaan atau paket KMZ untuk menampilkan aset.
                </div>
              )}
              {Boolean(selectedImportIds.length) && catalogQuery.isPending && (
                <div className="map-empty-list">Memuat daftar aset…</div>
              )}
              {catalogQuery.isError && (
                <div className="map-empty-list">
                  Daftar aset tidak dapat dimuat.
                </div>
              )}
              {assetListTab === "cables" &&
                standaloneSegments.map((segment) => (
                  <button
                    className={`segment-item ${selectedId === segment.id ? "selected" : ""}`}
                    key={segment.id}
                    onClick={() => focusAsset(segment)}
                    type="button"
                  >
                    <span className="segment-meta">
                      <b>
                        <span className="segment-name" title={assetDetailTitle(segment)}>
                          {assetDetailTitle(segment)}
                        </span>
                      </b>
                      <small>{segment.area || "Segmen jaringan"}</small>
                      <SegmentCoreSummary asset={segment} />
                    </span>
                    <i className="bi bi-chevron-right" />
                  </button>
                ))}
              {assetListTab === "cables" &&
                [...ftthDraftGroups].map(([groupId, segments]) => (
                  <details
                    className="ftth-design-group"
                    key={groupId}
                    onToggle={(event) => {
                      if (event.currentTarget.open && segments[0]) {
                        void focusAsset(segments[0]);
                      }
                    }}
                  >
                    <summary>
                      <span className="segment-meta">
                        <b>
                          <span className="segment-name">
                            Draft FTTH, {segments[0]?.area || "Area desain"}
                          </span>
                        </b>
                        <small>
                          {segments.length} jalur,{" "}
                          {getDraftFeatureCount(groupId)} aset dalam satu desain
                        </small>
                      </span>
                      <i className="bi bi-chevron-down" />
                    </summary>
                    <div>
                      {segments.map((segment) => (
                        <button
                          className={`segment-item ${selectedId === segment.id ? "selected" : ""}`}
                          key={segment.id}
                          onClick={() => focusAsset(segment)}
                          type="button"
                        >
                          <span className="segment-meta">
                            <b>
                              <span
                                className="segment-name"
                                title={assetDetailTitle(segment)}
                              >
                                {assetDetailTitle(segment)}
                              </span>
                            </b>
                            <small>
                              {segment.attributes?.routeType === "FEEDER"
                                ? "Kabel feeder"
                                : "Kabel distribusi"}, {segment.area}
                            </small>
                            <SegmentCoreSummary asset={segment} />
                          </span>
                          <i className="bi bi-chevron-right" />
                        </button>
                      ))}
                    </div>
                  </details>
                ))}
              {filteredImported.map((line) => (
                <button
                  className={`segment-item imported-item ${selectedId === line.id ? "selected" : ""}`}
                  key={line.id}
                  onClick={() => focusAsset(line)}
                  type="button"
                >
                  <span className="segment-meta imported-segment-meta">
                    <span className="imported-segment-identity">
                      <span className="imported-segment-title">
                        <span className="segment-name" title={assetDetailTitle(line)}>
                          {assetDetailTitle(line)}
                        </span>
                      </span>
                      <small>
                        {line.assetType === "segment"
                          ? "Segmen kabel"
                          : "Aset jaringan"}
                      </small>
                    </span>
                    <SegmentCoreSummary asset={line} inline />
                  </span>
                  <i className="bi bi-chevron-right" />
                </button>
              ))}
              {matchedImported.length > filteredImported.length && (
                <div className="map-empty-list">
                  Menampilkan {filteredImported.length} dari{" "}
                  {matchedImported.length} aset impor. Gunakan pencarian untuk
                  mempersempit daftar.
                </div>
              )}
              {Boolean(provinceCode || selectedImportIds.length) &&
                !catalogQuery.isPending &&
                (assetListTab === "cables" ? filteredSegments.length : 0) +
                  filteredImported.length ===
                  0 && (
                  <div className="map-empty-list">
                    {assetListTab === "cables"
                      ? "Tidak ada kabel yang sesuai dengan filter."
                      : "Tidak ada aset jaringan yang sesuai dengan filter."}
                  </div>
                )}
            </div>
          </div>
          {isSegmentPickerOpen && catalogQuery.data && (
            <TablePagination
              busy={catalogQuery.isPlaceholderData}
              className="asset-pagination"
              label={assetListTab === "cables" ? "kabel" : "aset jaringan"}
              page={assetPage}
              pageSize={assetPageSize}
              total={catalogQuery.data.total}
              onPageChange={setAssetPage}
              onPageSizeChange={(size) => {
                setAssetPageSize(size);
                setAssetPage(1);
              }}
            />
          )}
          <div className="segment-detail">
            {loadCableDetail && !selectedSegment && (
              <p role="status">
                {cableDetailQuery.isPending ? "Memuat kapasitas kabel…" :
                  cableDetailQuery.isError ? "Detail kabel gagal dimuat." : "Kabel tidak ditemukan."}
              </p>
            )}
            <div className="segment-detail-toolbar">
              <div className="detail-label">
                {selectedSegment
                  ? "DETAIL KABEL"
                  : selectedAsset
                    ? "DETAIL ASET"
                    : "DETAIL"}
              </div>
            </div>
            {selectedAsset && (
              <div className="segment-detail-heading">
                <h3>{selectedName}</h3>
              </div>
            )}
            {selectedSegment ? (
              <>
                <p className="text-secondary">
                  {selectedSegment.area || "Area belum dicantumkan"},{" "}
                  {selectedSegment.cableType || "Jenis kabel belum dicantumkan"}
                </p>
                {hasCableMancore
                  ? <CableMancoreSummary id={selectedSegment.id} total={selectedSegment.totalCores}
                      booked={selectedSegment.bookedCores} />
                  : <section
                  aria-label="Ringkasan kapasitas kabel"
                  className="segment-capacity-summary"
                >
                  <div className="capacity-stat">
                    <span>Total</span>
                    <b>
                      {selectedSegment.totalCores}
                      <small>core</small>
                    </b>
                  </div>
                  <div className="capacity-stat is-used">
                    <span>Terpakai</span>
                    <b>
                      {selectedSegment.usedCores}
                      <small>core</small>
                    </b>
                  </div>
                  <div className="capacity-stat has-bookings">
                    <span>Dibooking</span>
                    <b>
                      {selectedSegment.bookedCores}
                      <small>core</small>
                    </b>
                  </div>
                  <div
                    className="capacity-stat is-available"
                  >
                    <span>Tersedia</span>
                    <b>
                        {selectedSegment.idleCores}
                        <small>core</small>
                      </b>
                  </div>
                </section>}
                <div className="map-cable-tabs mb-2" role="tablist" aria-label="Detail kabel">
                  {(["tube", "details"] as const).map((tab) => (
                    <button
                      key={tab}
                      id={`map-cable-tab-${tab}`}
                      aria-controls={`map-cable-panel-${tab}`}
                      aria-selected={activeCableTab === tab}
                      className={`map-cable-tab${activeCableTab === tab ? " active" : ""}`}
                      onClick={() => setCableTab({ id: selectedSegment.id, tab })}
                      onKeyDown={(event) => {
                        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                        event.preventDefault();
                        const next = event.key === "Home" ? "tube" : event.key === "End" ? "details" : tab === "tube" ? "details" : "tube";
                        setCableTab({ id: selectedSegment.id, tab: next });
                        document.getElementById(`map-cable-tab-${next}`)?.focus();
                      }}
                      role="tab"
                      tabIndex={activeCableTab === tab ? 0 : -1}
                      type="button"
                    >
                      {tab === "tube" ? "Mancore" : "Detail kabel"}
                    </button>
                  ))}
                </div>
                <div ref={coreDetailsRef} style={{ scrollMarginTop: "7rem" }}>
                {returnBookingId && <a className="btn btn-sm btn-outline-secondary mb-3"
                  href={`/booking-core?${new URLSearchParams({ bookingId: returnBookingId })}`}>Kembali ke booking</a>}
                <CableInventoryPanel key={selectedSegment.id} assetId={selectedSegment.id}
                  tab={activeCableTab} admin={user?.role === "ADMIN"}
                  initialCore={returnBookingId && selectedSegment.id === linkedCableId && Number.isSafeInteger(linkedCore) && linkedCore > 0 ? linkedCore : undefined} />
                </div>
                <div hidden={activeCableTab !== "details"}>
                <details className="core-list-details my-3">
                  <summary>
                    Waiting list,{" "}
                    {
                      bookings.filter(
                        (booking) =>
                          booking.segmentId === selectedSegment.id &&
                          booking.status === "Waiting List"
                      ).length
                    }
                  </summary>
                  {bookingsPending ? (
                    <small role="status">Memuat antrean...</small>
                  ) : bookingsError ? (
                    <small className="text-danger">
                      Antrean tidak dapat dimuat.
                    </small>
                  ) : (
                    <div className="segment-waiting-list">
                      {bookings
                        .filter(
                          (booking) =>
                            booking.segmentId === selectedSegment.id &&
                            booking.status === "Waiting List"
                        )
                        .sort(
                          (a, b) =>
                            Date.parse(a.approvedAt ?? a.requestedAt) -
                              Date.parse(b.approvedAt ?? b.requestedAt) ||
                            a.id.localeCompare(b.id)
                        )
                        .map((booking, index) => (
                          <div
                            className="segment-waiting-item"
                            key={booking.id}
                          >
                            <b>
                              {index + 1}. {booking.customer}, {booking.cores}{" "}
                              core
                            </b>
                            <small>
                              PIC customer: {booking.picCustomer}
                              <br />
                              PIC presales: {booking.picPresales}
                              <br />
                              Masuk antrean:{" "}
                              {new Date(
                                booking.approvedAt ?? booking.requestedAt
                              ).toLocaleString("id-ID")}
                            </small>
                          </div>
                        ))}
                      {!bookings.some(
                        (booking) =>
                          booking.segmentId === selectedSegment.id &&
                          booking.status === "Waiting List"
                      ) && (
                        <small className="text-secondary">
                          Belum ada permintaan waiting list.
                        </small>
                      )}
                      <small className="text-secondary d-block mt-2">
                        FIFO ketat: permintaan berikutnya menunggu jika
                        kapasitas belum cukup untuk antrean pertama.
                      </small>
                    </div>
                  )}
                </details>
                <hr />
                <div className="detail-meta-grid">
                  {(() => {
                    const attributes = Object.entries(
                      selectedSegment.attributes ?? {}
                    ).filter(
                      ([key, value]) =>
                        !key.startsWith("__") &&
                        value !== undefined &&
                        value !== null &&
                        value !== ""
                    );
                    const find = (pattern: RegExp) =>
                      attributes.find(([key]) => pattern.test(key))?.[1];
                    const from =
                      find(
                        /^(from|source|origin|upstream|asal|dari|start|olt|odc|fdt)([_ -]?id|[_ -]?name)?$/iu
                      ) ??
                      selectedSegment.odc ??
                      selectedSegment.attributes?.olt ??
                      selectedSegment.attributes?.fdt;
                    const to =
                      find(
                        /^(to|target|destination|downstream|tujuan|ke|end|odp)([_ -]?id|[_ -]?name)?$/iu
                      ) ?? selectedSegment.odp;
                    return (
                      <div className="asset-info-group detail-meta-group">
                        <b>Jalur kabel</b>
                        {from || to ? (
                          <DetailTable
                            label="Ujung jalur kabel"
                            rows={[
                              {
                                label: "Dari",
                                value: String(
                                  from ?? "Tidak dicantumkan di KMZ"
                                ),
                              },
                              {
                                label: "Ke",
                                value: String(to ?? "Tidak dicantumkan di KMZ"),
                              },
                            ]}
                          />
                        ) : (
                          <small className="text-secondary d-block mt-1">
                            KMZ ini tidak mencantumkan field asal dan tujuan
                            secara eksplisit.
                          </small>
                        )}
                        {attributes.length > 0 && (
                          <details className="admin-settings mt-2">
                            <summary>
                              Atribut kabel dari KMZ ({attributes.length})
                            </summary>
                            <DetailTable
                              className="mt-2"
                              label="Atribut kabel dari KMZ"
                              rows={attributes.map(([key, value]) => ({
                                label: key,
                                value: String(value),
                              }))}
                            />
                          </details>
                        )}
                      </div>
                    );
                  })()}
                  <div className="asset-info-group detail-meta-group">
                    <b>Spesifikasi kabel</b>
                    <DetailTable
                      label="Spesifikasi kabel"
                      rows={[
                        {
                          label: "Standar legenda",
                          value: `${selectedLegend?.category}, ${selectedLegend?.termination}, garis ${selectedLegend?.cableLineWidth ?? "—"} px`,
                        },
                        {
                          label: "Tipe kabel",
                          value: selectedSegment.cableType,
                        },
                        {
                          label: "Metode instalasi",
                          value: selectedSegment.installation,
                        },
                        {
                          label: "Sisi jalan",
                          value: `Sisi ${selectedSegment.side.toLowerCase()}`,
                        },
                      ]}
                    />
                  </div>
                  {(selectedSegment.pole ||
                    selectedSegment.poleHeight ||
                    selectedSegment.odc ||
                    selectedSegment.odp) && (
                    <div className="asset-info-group detail-meta-group detail-meta-full">
                      <b>
                        {selectedSegment.source === "managed"
                          ? "Informasi aset"
                          : "Data aset dari sumber impor"}
                      </b>
                      <DetailTable
                        label="Informasi aset kabel"
                        rows={[
                          ["Tiang", selectedSegment.pole],
                          ["Tinggi tiang", selectedSegment.poleHeight],
                          ["ODC", selectedSegment.odc],
                          ["ODP", selectedSegment.odp],
                        ]
                          .filter(([, value]) => value)
                          .map(([label, value]) => ({
                            label: String(label),
                            value: String(value),
                          }))}
                      />
                    </div>
                  )}
                </div>
                <details className="admin-settings mt-4">
                  <summary>
                    <i className="bi bi-pencil-square me-2" />
                    Edit detail kabel
                  </summary>
                  <form
                    className="mt-3"
                    key={selectedSegment.id}
                    onSubmit={saveAssetDetails}
                  >
                    <label className="form-label" htmlFor="asset-area">
                      Area
                    </label>
                    <input
                      className="form-control form-control-sm mb-2"
                      defaultValue={selectedSegment.area}
                      id="asset-area"
                      name="area"
                    />
                    <label className="form-label" htmlFor="asset-cable-type">
                      Tipe kabel
                    </label>
                    <input
                      className="form-control form-control-sm mb-2"
                      defaultValue={selectedSegment.cableType}
                      id="asset-cable-type"
                      name="cableType"
                    />
                    <label className="form-label" htmlFor="asset-total-cores">
                      Jumlah core total
                    </label>
                    <input
                      className="form-control form-control-sm"
                      defaultValue={selectedSegment.totalCores}
                      id="asset-total-cores"
                      max="4096"
                      min="0"
                      name="totalCores"
                      required
                      type="number"
                    />
                    <small className="form-text d-block mb-2">
                      Core terpakai diatur per nomor di Rincian core; jumlahnya
                      dihitung otomatis.
                    </small>
                    <label className="form-label" htmlFor="asset-installation">
                      Metode instalasi
                    </label>
                    <select
                      className="form-select form-select-sm mb-2"
                      defaultValue={selectedSegment.installation}
                      id="asset-installation"
                      name="installation"
                    >
                      <option value="Aerial">Aerial</option>
                      <option value="Burial">Burial</option>
                    </select>
                    <label className="form-label" htmlFor="asset-side">
                      Sisi jalan
                    </label>
                    <select
                      className="form-select form-select-sm mb-2"
                      defaultValue={selectedSegment.side}
                      id="asset-side"
                      name="side"
                    >
                      <option value="Kiri">Kiri</option>
                      <option value="Kanan">Kanan</option>
                    </select>
                    <button
                      className="btn btn-sm btn-outline-primary"
                      disabled={updateAsset.isPending}
                      type="submit"
                    >
                      {updateAsset.isPending ? "Menyimpan..." : "Simpan detail"}
                    </button>
                    {updateAsset.isSuccess && (
                      <small
                        className="d-block text-success mt-2"
                        role="status"
                      >
                        Detail aset tersimpan.
                      </small>
                    )}
                    {updateAsset.error && (
                      <small className="d-block text-danger mt-2">
                        {updateAsset.error instanceof Error
                          ? updateAsset.error.message
                          : "Detail aset tidak dapat disimpan."}
                      </small>
                    )}
                  </form>
                </details>
                <Link className="btn btn-outline-primary atlas-secondary-action justify-content-center mt-4 w-100" to="/booking-core">
                  <i aria-hidden="true" className="bi bi-diagram-3 atlas-secondary-action-icon" />
                  Kelola booking core
                </Link>
                </div>
              </>
            ) : selectedImported ? (
              <>
                <p className="text-secondary">
                  Informasi aset titik dari sumber impor. Geometri dipertahankan
                  tanpa perubahan.
                </p>
                <div className="detail-section-heading">Ringkasan aset</div>
                <DetailTable
                  className="mb-3"
                  label="Ringkasan aset impor"
                  rows={[
                    {
                      label: "Jenis aset",
                      value: (
                        {
                          odc: "ODC",
                          odp: "ODP",
                          closure: "Closure",
                          tiang: "Tiang",
                        } as Record<string, string>
                      )[networkAssetKind(selectedImported)] ?? "Aset jaringan",
                    },
                    {
                      label: "Area",
                      value: selectedImported.area || "Belum dicantumkan",
                    },
                    {
                      label: "Sumber",
                      value: selectedImported.source === "kml"
                        ? "KML/KMZ"
                        : selectedImported.source,
                    },
                    {
                      label: "Standar legenda",
                      value: `${selectedLegend?.category}, ${selectedLegend?.termination}, ikon ${selectedLegend?.size}×, label ${selectedLegend?.labelSize}×`,
                    },
                  ]}
                />
                <DetailTable
                  label="Atribut aset impor"
                  rows={[
                    ...Object.entries(selectedImported.attributes ?? {})
                      .filter(([key]) => key !== "__kmlStyle")
                      .map(([key, value]) => ({
                        label: key,
                        value: String(value),
                      })),
                    ...((selectedImported.geometryType ||
                    selectedImported.geometry?.type)
                      ? [
                          {
                            label: "Tipe geometri",
                            value: String(
                              selectedImported.geometryType ??
                                selectedImported.geometry?.type
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              </>
            ) : (
              <div className="asset-detail-empty">
                <i aria-hidden="true" className="bi bi-cursor" />
                <p>
                  Pilih {assetListTab === "cables" ? "kabel" : "aset jaringan"}{" "}
                  dari daftar atau langsung dari peta untuk melihat detail.
                </p>
              </div>
            )}
          </div>
        </aside>
      </div>
      {fileModal && (
        // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only backdrop close; Escape and focus trapping are missing until these modals move to <dialog>
        <div
          className="file-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setFileModal(null);
            }
          }}
          role="presentation"
        >
          <section
            aria-labelledby="file-modal-title"
            aria-modal="true"
            className="file-modal"
            role="dialog"
          >
            <header>
              <div>
                <h2 id="file-modal-title">
                  {fileModal === "import"
                    ? "Impor data jaringan"
                    : "Unduh file peta"}
                </h2>
                <p>
                  {fileModal === "import"
                    ? "Pilih satu atau beberapa file KML/KMZ untuk diunggah."
                    : exporting
                      ? "Sedang menyiapkan file…"
                      : "Unduh seluruh aset jaringan."}
                </p>
              </div>
              <button
                aria-label="Tutup"
                className="btn-close"
                onClick={() => setFileModal(null)}
                type="button"
              />
            </header>
            <div className="file-modal-options">
              {fileModal === "import" ? (
                <>
                  <button
                    className="file-modal-option"
                    onClick={() => {
                      setFileModal(null);
                      importInput.current?.click();
                    }}
                    type="button"
                  >
                    <span>
                      <i className="bi bi-globe2" />
                    </span>
                    <div>
                      <b>KML / KMZ</b>
                      <small>
                        Impor beberapa file sekaligus, termasuk geometri, ikon,
                        warna, dan atribut dari Google Earth.
                      </small>
                    </div>
                    <i className="bi bi-chevron-right" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="file-modal-option"
                    disabled={exporting}
                    onClick={() => void downloadNetworkFile("kml")}
                    type="button"
                  >
                    <span>
                      <i className="bi bi-globe2" />
                    </span>
                    <div>
                      <b>Ekspor KML</b>
                      <small>
                        Unduh seluruh aset jaringan dalam format KML.
                      </small>
                    </div>
                    <i className="bi bi-download" />
                  </button>
                  <button
                    className="file-modal-option"
                    disabled={exporting}
                    onClick={() => void downloadNetworkFile("kmz")}
                    type="button"
                  >
                    <span>
                      <i className="bi bi-globe2" />
                    </span>
                    <div>
                      <b>Ekspor KMZ</b>
                      <small>
                        Unduh seluruh aset jaringan dalam arsip KMZ.
                      </small>
                    </div>
                    <i className="bi bi-download" />
                  </button>
                  <button
                    className="file-modal-option"
                    disabled={exporting}
                    onClick={() => void downloadNetworkFile("xlsx")}
                    type="button"
                  >
                    <span>
                      <i className="bi bi-file-earmark-spreadsheet" />
                    </span>
                    <div>
                      <b>Ekspor Excel (.xlsx)</b>
                      <small>
                        Unduh seluruh aset jaringan dalam format Excel.
                      </small>
                    </div>
                    <i className="bi bi-download" />
                  </button>
                </>
              )}
            </div>
            <footer>
              <button
                className="btn btn-light"
                onClick={() => setFileModal(null)}
                type="button"
              >
                Tutup
              </button>
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
