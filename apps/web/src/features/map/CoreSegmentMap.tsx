import { AtlasTable } from "../../components/AtlasTable";
import { Alert, Button, Checkbox, Descriptions, Select, Spin, Modal } from "antd";
import { CoreMapPair, CoreMapSelection } from "./CoreMapSelection";
import { MancoreFiberPair } from "./MancoreFiber";
import { addAtlasMapIcons, assetFeatures, loadNetworkMapIcons, networkDeviceIconSize } from "./networkMap";
import { cableAssetLabel } from "./assetDetailTitle";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
} from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AntDisclosure } from "../../components/AntDisclosure";
import { api } from "../../lib/api";
import {
  coreReference,
  readableAssetName,
  tubeSwatch,
} from "../../lib/core-reference";
import { confirmAction } from "../../lib/dialogs";
import { CoreCorridorEditor } from "./CoreCorridorEditor";
import type { OltUplink } from "./OltUplinkEditor";
import type {
  CableInventory,
  CoreConnection,
  InventoryCore,
} from "./cableInventoryTypes";
import { clipLineByDistance } from "./traceGeometry";
import { inventoryCore, usageForRanges, type CoreRange } from "./mancore-core";
import type { MancoreUsage, TapEvidence } from "./MancoreDialog";
import { MancoreSplitterEvidence, type SplitterEvidence, type MapAppearance } from "./MancoreSplitterEvidence";

type TraceNode = {
  mancoreKind?: "ftth" | "wholesale";
  assetId: string;
  assetName: string;
  attributes?: Record<string, unknown>;
  mapName?: string;
  source?: "managed" | "kml" | "xlsx";
  totalCores: number;
  revision: number;
  lengthMeters: number;
  geometry: GeoJSON.LineString;
  config: CableInventory["config"];
  coreId: string;
  coreNumber: number;
  status: InventoryCore["status"];
  tube: number;
  tubeColor: string;
  coreInTube: number;
  tubeGroup: number;
  label: string;
  endpoints: {
    side: "A" | "B";
    assetId: string;
    name: string;
    longitude: number;
    latitude: number;
  }[];
  connections: TraceConnection[];
  origin?: { olt?: string; pon?: string; otbPort?: string; ratio?: string };
  uplink?: OltUplink | null;
  wholesale?: { nodeA?: string; nodeB?: string; otbA?: string; otbB?: string };
};
type TraceConnection = CoreConnection & {
  spliceLoss?: number;
  connectionGroupId?: string;
  fromAssetId: string;
  fromCoreNumber: number;
  toAssetId?: string;
  toCoreNumber?: number;
  peerAssetName?: string;
  directionKnown: boolean;
  depth: number;
  longitude?: number;
  latitude?: number;
  reciprocalRecorded: boolean;
  cycle?: boolean;
  splitter?: { kind: "odc" | "odp"; number: number; ratio: number; port: number | null;
    destination: string | null; drop: string | null; customer: string | null; connectivity: string | null; needsReview: boolean };
};
type TracePath = {
  id: string; destination: string; connectionIds: string[]; warning?: string; attenuation?: number;
  attenuationSubtotal?: number; missingMeasurements?: number;
  sections: { assetId: string; coreNumber: number; startMeters: number; endMeters: number }[];
};
type KmzWholesaleFiber = { id: string; code: string; tube: string; core: string; status: string; branch: boolean };
type KmzWholesaleAsset = { id: string; name: string; totalCores: number; attributes: Record<string, unknown> };
type KmzWholesaleSplice = KmzWholesaleAsset & {
  geometry: { type: "Point"; coordinates: [number, number] };
  state: "matched" | "ambiguous" | "incomplete";
  idleBranch: boolean;
  incoming: { ref: string; tube: string; core: string };
  outgoing: { ref: string; tube: string; core: string };
  pair?: { from: KmzWholesaleFiber; to: KmzWholesaleFiber };
};
type TraceResult = {
  kmzWholesaleEndpoints?: (KmzWholesaleAsset & {
    geometry: { type: "Point"; coordinates: [number, number] };
    side: "A" | "B";
    port?: string;
  })[];
  kmzWholesale?: {
    cables: (KmzWholesaleAsset & KmzWholesaleFiber & { geometry: { type: "LineString"; coordinates: number[][] } })[];
    splices: KmzWholesaleSplice[];
  };
  odpPorts?: { id: string; name: string; splitter: number; port: number }[];
  root: { assetId: string; coreId: string; coreNumber: number };
  nodes: TraceNode[];
  connections: TraceConnection[];
  incompleteAssets: string[];
  sections: {
    assetId: string;
    coreNumber: number;
    startMeters: number;
    endMeters: number;
  }[];
  truncated: boolean;
  warnings: string[];
  paths?: TracePath[];
  circuitId?: string | null;
  circuits?: { id: string; coreNumber: number }[];
};
type TraceSelection = { assetId: string; coreNumber: number };

const mapAppearance = (asset: MapAppearance, id: string, geometry: GeoJSON.LineString | GeoJSON.Point, source: NonNullable<TraceNode["source"]> = "kml") =>
  assetFeatures([{
    ...asset, id, geometry, area: "", source, cableType: "",
    assetType: geometry.type === "LineString" ? "segment" : "node",
    usedCores: 0, bookedCores: 0, idleCores: 0,
  }])[0]?.properties;

const feederColor = (input: Extract<SplitterEvidence["input"], { state: "matched" }>) =>
  String((input.feederAppearance && mapAppearance(input.feederAppearance, input.feeder, input.feederGeometry)?.lineColor) ?? "#ff0000");
const cableColor = (node: TraceNode) => String(mapAppearance({
  name: node.mapName ?? node.assetName,
  attributes: node.attributes ?? {},
  totalCores: node.totalCores,
}, node.assetId, node.geometry, node.source)?.lineColor ?? "#3454d1");

const formatMeter = (value: number) => Number(value).toLocaleString("id-ID", { maximumFractionDigits: 1 });

const relationId = (connection: TraceConnection) =>
  connection.connectionGroupId ??
  connection.id ??
  `${connection.fromAssetId}:${connection.side}:${connection.nodeAssetId}`;
const endpointId = (node: TraceNode, side: "A" | "B") =>
  `endpoint:${node.assetId}:${node.coreNumber}:${side}`;
const traceCoreLabel = (number: number, config: CableInventory["config"]) => {
  const reference = coreReference(number, config);
  return `Tube ${reference.tubeName}, Core ${reference.localNumber}`;
};

function traceForPath(trace: TraceResult, path: TracePath): TraceResult {
  const edges = new Set(path.connectionIds);
  const visible = new Set(path.sections.map(section => `${section.assetId}:${section.coreNumber}`));
  visible.add(`${trace.root.assetId}:${trace.root.coreNumber}`);
  const connections = trace.connections.filter(connection => edges.has(relationId(connection)));
  for (const connection of connections) {
    visible.add(`${connection.fromAssetId}:${connection.fromCoreNumber}`);
    if (connection.toAssetId) visible.add(`${connection.toAssetId}:${connection.toCoreNumber}`);
  }
  return { ...trace, connections, sections: path.sections, nodes: trace.nodes.filter(node =>
    visible.has(`${node.assetId}:${node.coreNumber}`)) };
}

function traceMapSignature(trace: TraceResult) {
  const nodes = new Map(trace.nodes.map(node => [`${node.assetId}:${node.coreNumber}`, node]));
  const features = new Set<string>();
  for (const node of trace.nodes) {
    features.add(JSON.stringify(["kabel", node.assetId, node.geometry.coordinates]));
    for (const endpoint of node.endpoints ?? []) {
      if (!trace.connections.some(connection => connection.fromAssetId === node.assetId &&
        connection.fromCoreNumber === node.coreNumber && connection.longitude === endpoint.longitude &&
        connection.latitude === endpoint.latitude)) {
        features.add(JSON.stringify(["ujung", endpoint.longitude, endpoint.latitude, endpoint.name, endpoint.side]));
      }
    }
  }
  for (const section of trace.sections) {
    const node = nodes.get(`${section.assetId}:${section.coreNumber}`);
    if (!node) continue;
    const coordinates = clipLineByDistance(node.geometry.coordinates, section.startMeters, section.endMeters);
    if (coordinates) features.add(JSON.stringify(["ruas", node.assetId, node.coreNumber, coordinates]));
  }
  for (const point of trace.connections) {
    if (!Number.isFinite(point.longitude) || !Number.isFinite(point.latitude)) continue;
    features.add(JSON.stringify(["titik", point.longitude, point.latitude, point.nodeAssetName,
      point.directionKnown, Boolean(point.toAssetId && point.toCoreNumber && !point.reciprocalRecorded)]));
  }
  return JSON.stringify([...features].sort());
}

const kmzTapCable = "kmz-tap-distribution";
const kmzClosurePoint = "kmz-input-closure";
const kmzOdcPoint = "kmz-input-odc";

function TraceMap({
  trace,
  selectedConnection,
  selectedAsset,
  onSelect,
  onSelectAsset,
  kmzEvidence,
  tapEvidence,
  selectedOutput,
}: {
  trace: TraceResult;
  selectedConnection: string | null;
  selectedAsset: string;
  onSelect: (id: string) => void;
  onSelectAsset: (id: string, coreNumber?: number, range?: CoreRange) => void;
  kmzEvidence?: SplitterEvidence;
  tapEvidence?: TapEvidence;
  selectedOutput?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState<string[]>([]);
  const selectRef = useRef(onSelect);
  const selectAssetRef = useRef(onSelectAsset);
  selectRef.current = onSelect;
  selectAssetRef.current = onSelectAsset;

  useEffect(() => {
    if (!element.current) {
      return;
    }
    const instance = new MapLibreMap({
      container: element.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      attributionControl: { compact: true },
    });
    map.current = instance;
    instance.addControl(new NavigationControl(), "top-right");
    instance.on("load", () => {
      addAtlasMapIcons(instance);
      instance.addSource("core-trace", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: "core-trace-context",
        type: "line",
        source: "core-trace",
        filter: [
          "all",
          ["==", ["geometry-type"], "LineString"],
          ["==", ["get", "context"], true],
        ],
        paint: {
          "line-color": ["get", "color"],
          "line-width": 2.5,
          "line-opacity": 0.42,
        },
      });
      instance.addLayer({
        id: "core-trace-lines",
        type: "line",
        source: "core-trace",
        filter: [
          "all",
          ["==", ["geometry-type"], "LineString"],
          ["==", ["get", "trace"], true],
        ],
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["get", "width"],
          "line-opacity": 0.9,
        },
      });
      instance.addLayer({
        id: "core-trace-kmz-feeder",
        type: "line",
        source: "core-trace",
        filter: ["==",["get","kind"],"kmz-feeder"],
        paint: { "line-color":["get", "color"], "line-width":5, "line-dasharray":[2,1.3] },
      });
      instance.addLayer({
        id: "core-trace-kmz-outputs",
        type: "line",
        source: "core-trace",
        filter: ["==", ["get", "kind"], "kmz-output"],
        paint: { "line-color": ["get", "color"], "line-width": 4 },
      });
      instance.addLayer({
        id: "core-trace-points",
        type: "circle",
        source: "core-trace",
        filter: ["all", ["==", ["geometry-type"], "Point"], ["!", ["has", "deviceIcon"]]],
        paint: {
          "circle-radius": 8,
          "circle-color": [
            "case",
            [
              "any",
              ["==", ["get", "directionKnown"], false],
              [
                "all",
                ["==", ["get", "hasPeer"], true],
                ["==", ["get", "reciprocalRecorded"], false],
              ],
            ],
            "#f2c14e",
            "#fff",
          ],
          "circle-stroke-color": [
            "case",
            [
              "any",
              ["==", ["get", "directionKnown"], false],
              [
                "all",
                ["==", ["get", "hasPeer"], true],
                ["==", ["get", "reciprocalRecorded"], false],
              ],
            ],
            "#9b5a00",
            ["case",["==",["get","kind"],"kmz-point"],"#7438ba","#245bd1"],
          ],
          "circle-stroke-width": 3,
        },
      });
      instance.addLayer({
        id: "core-trace-device-icons",
        type: "symbol",
        source: "core-trace",
        filter: ["has", "deviceIcon"],
        layout: {
          "icon-image": ["coalesce", ["image", ["get", "iconImageId"]], ["image", ["get", "fallbackIconImageId"]],
            ["image", ["get", "atlasIconId"]], ["image", ["get", "deviceIcon"]]],
          "icon-size": networkDeviceIconSize,
          "icon-anchor": ["coalesce", ["get", "iconAnchor"], "center"],
          "icon-offset": ["coalesce", ["get", "iconOffset"], ["literal", [0, 0]]],
          "icon-ignore-placement": true,
          "icon-allow-overlap": true,
        },
      });
      instance.addLayer({
        id: "core-trace-labels",
        type: "symbol",
        source: "core-trace",
        filter: ["==", ["geometry-type"], "Point"],
        layout: {
          "text-field": ["get", "label"],
          "text-size": 12,
          "text-offset": [0, 1.4],
          "text-anchor": "top",
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#14233d",
          "text-halo-color": "#fff",
          "text-halo-width": 2,
        },
      });
      instance.addLayer({
        id: "core-trace-cable-labels",
        type: "symbol",
        source: "core-trace",
        filter: [
          "all",
          ["==", ["geometry-type"], "LineString"],
          ["==", ["get", "trace"], true],
        ],
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": 420,
          "text-field": ["get", "label"],
          "text-size": 12,
          "text-keep-upright": true,
        },
        paint: {
          "text-color": "#14233d",
          "text-halo-color": "#fff",
          "text-halo-width": 2.5,
        },
      });
      instance.on("click", (event) => {
        const box: [[number, number], [number, number]] = [
          [event.point.x - 6, event.point.y - 6],
          [event.point.x + 6, event.point.y + 6],
        ];
        const features = instance.queryRenderedFeatures(box, {
          layers: [
            "core-trace-device-icons",
            "core-trace-points",
            "core-trace-kmz-outputs",
            "core-trace-lines",
            "core-trace-context",
          ],
        });
        const point = features.find(
          (feature) => feature.geometry.type === "Point"
        );
        const tapCable = features.find(feature => [kmzTapCable, "kmz-backbone-input"].includes(feature.properties.connectionId));
        const ids = [
          ...new Set(
            features
              .filter((feature) => feature.geometry.type === "LineString")
              .map((feature) => feature.properties.assetId)
              .filter((id): id is string => typeof id === "string")
          ),
        ];
        setCandidates(!point && !tapCable && ids.length > 1 ? ids : []);
        if (point) {
          if (typeof point.properties.assetId === "string") {
            selectAssetRef.current(point.properties.assetId);
          }
          if (typeof point.properties.connectionId === "string") {
            selectRef.current(point.properties.connectionId);
          }
        } else if (tapCable) {
          selectRef.current(tapCable.properties.connectionId);
        } else if (ids.length === 1) {
          const sections = new Map(features.filter(feature => feature.properties.trace === true).map(({ properties }) =>
            [JSON.stringify([properties.coreNumber,properties.startMeters,properties.endMeters]),properties]));
          const section = sections.size === 1 ? [...sections.values()][0] : undefined;
          selectAssetRef.current(ids[0],section?.coreNumber,section && {
            startMeters: section.startMeters,endMeters: section.endMeters,
          });
        }
      });
      for (const layer of [
        "core-trace-device-icons",
        "core-trace-points",
        "core-trace-kmz-outputs",
        "core-trace-lines",
        "core-trace-context",
      ]) {
        instance.on("mouseenter", layer, () => {
          instance.getCanvas().style.cursor = "pointer";
        });
        instance.on("mouseleave", layer, () => {
          instance.getCanvas().style.cursor = "";
        });
      }
      setReady(true);
    });
    instance.on("error", () =>
      setError(
        "Peta dasar gagal dimuat. Diagram sambungan tetap dapat digunakan."
      )
    );
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      instance.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!ready || !map.current) return;
    const activeOutput = kmzEvidence?.outputs.find(output => output.odp === selectedOutput);
    const outputCable = selectedConnection === kmzTapCable && tapEvidence?.state === "matched"
      ? tapEvidence.parent
      : selectedConnection === "kmz-backbone-input" && kmzEvidence?.backboneInput?.state === "matched"
        ? kmzEvidence.backboneInput.cable
        : activeOutput?.cable;
    map.current.setPaintProperty("core-trace-kmz-outputs", "line-width", [
      "case", ["any", ["==", ["get", "outputCable"], outputCable ?? ""],
        ["==", ["get", "outputBranch"], activeOutput?.branch?.code ?? ""]], 9, 4,
    ]);
  }, [ready, kmzEvidence, selectedOutput, selectedConnection, tapEvidence]);

  useEffect(() => {
    if (!ready || !map.current) {
      return;
    }
    map.current.setPaintProperty("core-trace-lines", "line-width", [
      "case",
      ["==", ["get", "assetId"], selectedAsset],
      7,
      ["get", "width"],
    ]);
    map.current.setPaintProperty("core-trace-context", "line-width", [
      "case",
      ["==", ["get", "assetId"], selectedAsset],
      5,
      2.5,
    ]);
  }, [ready, selectedAsset]);
  useEffect(() => {
    if (!ready || !map.current) {
      return;
    }
    const features: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>[] = [];
    const bounds = new LngLatBounds();
    const nodeByKey = new Map(
      trace.nodes.map((node) => [`${node.assetId}:${node.coreNumber}`, node])
    );
    for (const node of trace.nodes) {
      features.push({
        type: "Feature",
        geometry: node.geometry,
        properties: {
          kind: "context",
          context: true,
          color: cableColor(node),
          assetId: node.assetId,
        },
      });
    }
    for (const section of trace.sections) {
      const node = nodeByKey.get(`${section.assetId}:${section.coreNumber}`);
      if (!node) {
        continue;
      }
      const coordinates = clipLineByDistance(
        node.geometry.coordinates,
        section.startMeters,
        section.endMeters
      );
      if (!coordinates) {
        continue;
      }
      for (const point of coordinates) {
        bounds.extend([point[0], point[1]]);
      }
      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates },
        properties: {
          kind: "cable",
          trace: true,
          assetId: node.assetId,
          coreNumber: section.coreNumber,
          startMeters: section.startMeters,
          endMeters: section.endMeters,
          label: traceCoreLabel(node.coreNumber, node.config),
          color: cableColor(node),
          width: node.assetId === trace.root.assetId ? 5 : 4,
        },
      });
    }
    for (const connection of trace.connections) {
      const uplink = connection.id?.startsWith("olt:");
      const cable = uplink ? nodeByKey.get(`${connection.fromAssetId}:${connection.fromCoreNumber}`) : undefined;
      const endpoint = cable?.geometry.coordinates.at(connection.side === "A" ? 0 : -1);
      const coordinates = connection.longitude != null && connection.latitude != null
        ? [connection.longitude, connection.latitude] as [number, number]
        : endpoint && [endpoint[0], endpoint[1]] as [number, number];
      if (!coordinates?.every(Number.isFinite)) continue;
      const geometry = { type: "Point", coordinates } as const;
      const splice = trace.kmzWholesale?.splices.find(point => point.id === connection.nodeAssetId);
      const style = splice && mapAppearance(splice, splice.id, geometry);
      const closureIcon = splice || connection.closureAction || connection.connectionType === "splice"
        ? style?.atlasIconId || "atlas-icon-jc" : undefined;
      bounds.extend(coordinates);
      features.push({
        type: "Feature",
        geometry,
        properties: {
          ...style,
          ...(closureIcon && { atlasIconId: closureIcon, deviceIcon: closureIcon }),
          ...(uplink && { deviceIcon: "atlas-icon-otb" }),
          connectionId: relationId(connection),
          label: readableAssetName(connection.nodeAssetName ?? "Titik sambung"),
          directionKnown: connection.directionKnown,
          reciprocalRecorded: connection.reciprocalRecorded,
          hasPeer: Boolean(connection.toAssetId && connection.toCoreNumber),
          assetId: connection.fromAssetId,
        },
      });
    }
    for (const node of trace.nodes) {
      for (const endpoint of node.endpoints ?? []) {
        if (trace.kmzWholesaleEndpoints?.some(device => device.id === endpoint.assetId)) continue;
        const alreadyMarked = trace.connections.some(
          (connection) =>
            connection.fromAssetId === node.assetId &&
            connection.fromCoreNumber === node.coreNumber &&
            connection.side === endpoint.side &&
            connection.nodeAssetId === endpoint.assetId
        );
        if (alreadyMarked) {
          continue;
        }
        features.push({
          type: "Feature",
          geometry: {
            type: "Point",
            coordinates: [endpoint.longitude, endpoint.latitude],
          },
          properties: {
            connectionId: endpointId(node, endpoint.side),
            label: `Ujung ${endpoint.side}, ${readableAssetName(endpoint.name)}`,
            directionKnown: true,
            assetId: node.assetId,
          },
        });
      }
    }
    const input = kmzEvidence?.input;
    if (kmzEvidence) {
      const matched = input?.state === "matched" ? input : undefined;
      if (matched?.feederGeometry) {
        for (const [lng, lat] of matched.feederGeometry.coordinates) bounds.extend([lng, lat]);
        features.push({
          type: "Feature", geometry: matched.feederGeometry,
          properties: { kind: "kmz-feeder", color: feederColor(matched) },
        });
      }
      const backbone = kmzEvidence.backboneInput;
      if (backbone?.state === "matched") {
        for (const [lng, lat] of backbone.geometry.coordinates) bounds.extend([lng, lat]);
        features.push({
          type: "Feature", geometry: backbone.geometry,
          properties: { kind: "kmz-output", outputCable: backbone.cable, connectionId: "kmz-backbone-input",
            color: mapAppearance(backbone.appearance, backbone.cable, backbone.geometry)?.lineColor ?? "#3454d1" },
        });
        bounds.extend(backbone.entry);
        features.push({
          type: "Feature", geometry: { type: "Point", coordinates: backbone.entry },
          properties: { connectionId: "kmz-backbone-input", label: "Perkiraan titik temu backbone", directionKnown: false },
        });
      }
      const shownCables = new Set<string>();
      const direct = kmzEvidence.directInput;
      if (direct?.state === "matched" && direct.kind === "tap" && direct.tapCoordinates?.every(Number.isFinite)) {
        bounds.extend(direct.tapCoordinates);
        features.push({
          type: "Feature", geometry: { type: "Point", coordinates: direct.tapCoordinates },
          properties: { connectionId: "kmz-input-tap", label: "Perkiraan posisi tap", kind: "kmz-point", directionKnown: false },
        });
      }
      const visibleCableIds = new Set(trace.nodes.flatMap(node => [
        node.attributes?.ID_Aset, node.attributes?.["ID Aset"], node.assetName,
      ].filter((value): value is string => typeof value === "string").map(value => value.trim().toUpperCase())));
      const shownTaps = new Set<string>();
      for (const output of kmzEvidence.outputs) {
        if (output.state !== "matched") continue;
        const { cable, geometry, appearance, coordinates } = output;
        if (cable && geometry && !shownCables.has(cable) && !visibleCableIds.has(cable)) {
          shownCables.add(cable);
          for (const [lng, lat] of geometry.coordinates) bounds.extend([lng, lat]);
          features.push({
            type: "Feature", geometry,
            properties: { kind: "kmz-output", outputCable: cable,
              color: appearance ? mapAppearance(appearance, cable, geometry)?.lineColor ?? "#3454d1" : "#3454d1" },
          });
        }
        const branch = output.branch;
        if (branch && !shownCables.has(branch.code)) {
          shownCables.add(branch.code);
          for (const [lng, lat] of branch.geometry.coordinates) bounds.extend([lng, lat]);
          features.push({ type: "Feature", geometry: branch.geometry, properties: {
            kind: "kmz-output", outputBranch: branch.code,
            color: mapAppearance(branch.appearance, branch.code, branch.geometry)?.lineColor ?? "#3454d1",
          } });
        }
        if (branch?.tap?.every(Number.isFinite) && !shownTaps.has(branch.tap.join(","))) {
          shownTaps.add(branch.tap.join(","));
          bounds.extend(branch.tap);
          features.push({
            type: "Feature", geometry: { type: "Point", coordinates: branch.tap },
            properties: { connectionId: `kmz-output-tap:${output.odp}`, label: "Perkiraan posisi tap", kind: "kmz-point", directionKnown: false },
          });
        }
        if (coordinates?.every(Number.isFinite)) {
          bounds.extend(coordinates);
          const geometry = { type: "Point", coordinates } as const;
          const appearance = output.odpAppearance && mapAppearance(output.odpAppearance, output.odp, geometry);
          features.push({
            type: "Feature", geometry,
            properties: { ...appearance, kind: "kmz-point", odp: output.odp, connectionId: `kmz-odp:${output.odp}`, label: output.odp,
              atlasIconId: appearance?.atlasIconId || "atlas-icon-odp", deviceIcon: "atlas-icon-odp", directionKnown: true },
          });
        }
      }
      const points = [
        { id: kmzClosurePoint, coordinates: matched?.closureCoordinates, label: matched?.closureName,
          device: matched?.closureAppearance, category: "jc" },
        { id: kmzOdcPoint, coordinates: matched?.odcCoordinates ?? kmzEvidence.odcLocation?.coordinates,
          label: `FDT tujuan · ${kmzEvidence.name}`,
          device: matched?.odcAppearance ?? kmzEvidence.odcLocation?.appearance, category: "fdt" },
      ];
      for (const { id, coordinates, label, device, category } of points) {
        if (!coordinates?.every(Number.isFinite)) continue;
        bounds.extend(coordinates);
        const geometry = { type: "Point", coordinates } as const;
        const appearance = device && mapAppearance(device, id, geometry);
        features.push({
          type: "Feature", geometry,
          properties: {
            ...appearance, kind: "kmz-point", connectionId: id, label, directionKnown: true,
            atlasIconId: appearance?.atlasIconId || `atlas-icon-${category}`,
            deviceIcon: `atlas-icon-${category}`,
          },
        });
      }
    }
    if (tapEvidence?.state === "matched") {
      const { geometry, parent, appearance, tap, odc, odp, odpCoordinates, odpAppearance } = tapEvidence;
      if (geometry) {
        for (const [lng, lat] of geometry.coordinates) bounds.extend([lng, lat]);
        features.push({ type: "Feature", geometry, properties: {
          kind: "kmz-output", outputCable: parent, connectionId: kmzTapCable,
          color: appearance ? mapAppearance(appearance, parent, geometry)?.lineColor ?? "#3454d1" : "#3454d1",
        } });
      }
      const points = [
        { id: "kmz-tap", coordinates: tap, label: "Perkiraan posisi tap" },
        { id: "kmz-tap-odc", coordinates: odc?.coordinates, label: "FDT hulu", device: odc?.appearance, icon: "atlas-icon-fdt" },
        { id: "kmz-tap-odp", coordinates: odpCoordinates, label: odp, device: odpAppearance, icon: "atlas-icon-odp" },
      ];
      for (const point of points) {
        if (!point.coordinates?.every(Number.isFinite)) continue;
        bounds.extend(point.coordinates);
        const geometry = { type: "Point", coordinates: point.coordinates } as const;
        const style = point.device && mapAppearance(point.device, point.id, geometry);
        features.push({ type: "Feature", geometry, properties: {
          ...style, kind: "kmz-point", connectionId: point.id, label: point.label, directionKnown: true,
          ...(point.icon && { deviceIcon: point.icon, atlasIconId: style?.atlasIconId || point.icon }),
        } });
      }
    }
    for (const cable of trace.kmzWholesale?.cables ?? []) {
      if (trace.nodes.some(node => node.assetId === cable.id)) continue;
      const style = mapAppearance(cable, cable.id, cable.geometry);
      for (const coordinate of cable.geometry.coordinates) bounds.extend(coordinate as [number, number]);
      features.push({ type: "Feature", geometry: cable.geometry, properties: {
        kind: "kmz-output", outputCable: cable.id, color: style?.lineColor ?? "#3454d1",
      } });
    }
    for (const endpoint of trace.kmzWholesaleEndpoints ?? []) {
      const style = mapAppearance(endpoint, endpoint.id, endpoint.geometry);
      bounds.extend(endpoint.geometry.coordinates);
      features.push({ type: "Feature", geometry: endpoint.geometry, properties: {
        ...style, kind: "kmz-point", connectionId: `kmz-wholesale-end:${endpoint.id}`,
        label: endpoint.name, directionKnown: true,
        atlasIconId: style?.atlasIconId || "atlas-icon-pop",
        deviceIcon: style?.atlasIconId || "atlas-icon-pop",
      } });
    }
    for (const splice of trace.kmzWholesale?.splices ?? []) {
      if (trace.connections.some(connection => connection.nodeAssetId === splice.id &&
        Number.isFinite(connection.longitude) && Number.isFinite(connection.latitude))) continue;
      const style = mapAppearance(splice, splice.id, splice.geometry);
      bounds.extend(splice.geometry.coordinates);
      features.push({ type: "Feature", geometry: splice.geometry, properties: {
        ...style, kind: "kmz-point",
        connectionId: `kmz-wholesale:${splice.id}`, label: splice.name,
        directionKnown: splice.state === "matched",
        atlasIconId: style?.atlasIconId || "atlas-icon-jc",
        deviceIcon: style?.atlasIconId || "atlas-icon-jc",
      } });
    }
    (map.current.getSource("core-trace") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features,
    });
    const stopLoadingIcons = loadNetworkMapIcons(map.current, features);
    if (!bounds.isEmpty()) {
      map.current.fitBounds(bounds, {
        padding: 70,
        maxZoom: 17,
        duration: 250,
      });
    }
    return stopLoadingIcons;
  }, [ready, trace, kmzEvidence, tapEvidence, selectedAsset]);

  return (
    <div>
      <section
        aria-label="Peta seluruh sambungan core"
        className="core-segment-map core-trace-map"
        ref={element}
      />
      {candidates.length > 1 && (
        <fieldset
          aria-label="Pilih kabel yang bertumpuk"
          className="core-map-candidates"
        >
          <strong>{candidates.length} kabel di lokasi ini. Pilih kabel:</strong>
          {candidates.map((id) => (
            <Button
              aria-pressed={selectedAsset === id}
              className={`btn btn-sm ${selectedAsset === id ? "btn-primary" : "btn-outline-primary"}`}
              key={id}
              onClick={() => selectAssetRef.current(id)}
              htmlType="button"
            >
              {readableAssetName(
                trace.nodes.find((node) => node.assetId === id)?.assetName
              )}
            </Button>
          ))}
          <Button
            className="btn btn-sm btn-outline-secondary"
            onClick={() => setCandidates([])}
            htmlType="button"
          >
            Tutup pilihan
          </Button>
        </fieldset>
      )}
      {error && (
        <small className="d-block text-body-secondary mt-1" role="status">
          {error}
        </small>
      )}
    </div>
  );
}

export function CoreSegmentMap({
  assetId,
  initialCore,
  initialCircuit = "",
  initialSide = "",
  startInEditMode = false,
  admin,
  onClose,
}: {
  assetId: string;
  initialCore: number;
  initialCircuit?: string;
  initialSide?: "" | "A" | "B";
  startInEditMode?: boolean;
  admin: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState({
    assetId,
    coreNumber: initialCore,
  });
  const [selectedConnection, setSelectedConnection] = useState<string | null>(
    null
  );
  const [selectedAsset, setSelectedAsset] = useState(assetId);
  const [selectedRange, setSelectedRange] = useState<CoreRange>();
  const [usageSection, setUsageSection] = useState("");
  const [selectedTraceCore, setSelectedTraceCore] = useState<number | null>(
    null
  );
  const detailRef = useRef<HTMLElement>(null);
  const [corridorEditing, setCorridorEditing] = useState(startInEditMode);
  const [corridorCableName, setCorridorCableName] = useState<string>();
  const traceBody = useRef<HTMLDivElement>(null);
  useEffect(() => { traceBody.current?.scrollTo({ top: 0 }); }, [corridorEditing]);
  const [editorDirty, setEditorDirty] = useState(false);
  const [showAll, setShowAll] = useState(true);
  const reportEditorDirty = useCallback(
    (dirty: boolean) => setEditorDirty(dirty),
    []
  );
  const query = useQuery({
    queryKey: ["cable-inventory", selected.assetId],
    queryFn: () =>
      api<CableInventory>(`/assets/${selected.assetId}/cores/inventory`),
  });
  const [traceSide,setTraceSide] = useState<"" | "A" | "B">(initialSide);
  const [traceCircuit,setTraceCircuit] = useState(initialCircuit);
  const [upstream,setUpstream] = useState(false);
  const [odpPort,setOdpPort] = useState("");
  const [pathId,setPathId] = useState("");
  const canTrace = query.isSuccess && !corridorEditing;
  const traceOptions = (side: "" | "A" | "B") => ({
    queryKey: ["core-trace", selected.assetId, selected.coreNumber, side, traceCircuit, upstream, odpPort],
    queryFn: () => api<TraceResult>(
      `/assets/${selected.assetId}/cores/${selected.coreNumber}/trace?${new URLSearchParams({
        ...(side && { startSide: side }), ...(traceCircuit && { circuitId: traceCircuit }),
        ...(upstream && { upstream: "true" }), ...(upstream && odpPort && { odpPort }),
      })}`
    ),
  });
  const traceQuery = useQuery({ ...traceOptions(traceSide), enabled: canTrace });
  const compareDirections = canTrace && !(upstream && odpPort);
  const traceA = useQuery({ ...traceOptions("A"), enabled: compareDirections, staleTime: 30_000 });
  const traceB = useQuery({ ...traceOptions("B"), enabled: compareDirections, staleTime: 30_000 });
  const showDirection = useMemo(() => Boolean(compareDirections && traceA.data && traceB.data &&
    traceMapSignature(traceA.data) !== traceMapSignature(traceB.data)), [compareDirections, traceA.data, traceB.data]);

  const data = query.data;
  const fullTrace = traceQuery.data;
  const rootTraceNode = fullTrace?.nodes.find(node => node.assetId === selected.assetId && node.coreNumber === selected.coreNumber);
  const circuitEndpoints = fullTrace?.circuitId && fullTrace.nodes.length === 1 &&
    (fullTrace.kmzWholesale?.cables.length ?? 0) <= 1 && !fullTrace.kmzWholesale?.splices.length
    ? rootTraceNode?.wholesale : undefined;
  const traceTitle = fullTrace?.circuitId || rootTraceNode?.wholesale ? "Circuit Trace Wholesale"
    : rootTraceNode?.origin || fullTrace?.connections.some(connection => connection.splitter) ? "Path Trace FTTH" : "Penelusuran core";
  const selectablePaths = useMemo(() => {
    if (!fullTrace) return [];
    const seen = new Set([traceMapSignature(fullTrace)]);
    return (fullTrace.paths ?? []).filter(path => {
      const signature = traceMapSignature(traceForPath(fullTrace, path));
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    });
  }, [fullTrace]);
  const activePath = selectablePaths.find(path => path.id === pathId);
  const trace = useMemo(() => fullTrace && activePath ? traceForPath(fullTrace, activePath) : fullTrace, [fullTrace, activePath]);
  const hasConnectionPoints = trace?.connections.some(connection =>
    Number.isFinite(connection.longitude) && Number.isFinite(connection.latitude)) || Boolean(trace?.kmzWholesale?.splices.length);
  const wholesaleEvidence = trace?.kmzWholesale;
  const selectedWholesaleEndpoint = trace?.kmzWholesaleEndpoints?.find(endpoint =>
    selectedConnection === `kmz-wholesale-end:${endpoint.id}`);
  const selectedWholesaleSplice = wholesaleEvidence?.splices.find(splice =>
    selectedConnection === `kmz-wholesale:${splice.id}`);
  const core = data?.cores.find(
    (entry) => entry.coreNumber === selected.coreNumber
  );
  const groups = [...new Set(data?.cores.map((entry) => entry.tube) ?? [])];
  const traceNodes = useMemo(
    () =>
      new Map(
        (trace?.nodes ?? []).map((node) => [
          `${node.assetId}:${node.coreNumber}`,
          node,
        ])
      ),
    [trace]
  );
  const orderedConnections = activePath && trace ? activePath.connectionIds.flatMap(id =>
    trace.connections.filter(connection => relationId(connection) === id)) : trace?.connections ?? [];
  const displayedConnections = orderedConnections.filter(
    (connection) => showAll || connection.depth === 0
  );
  const selectedEdge = (trace?.connections ?? []).find(
    (connection) => relationId(connection) === selectedConnection
  );
  const pointConnections = selectedEdge
    ? (trace?.connections ?? []).filter(connection => connection.nodeAssetId === selectedEdge.nodeAssetId)
    : [];
  const edgeFrom = selectedEdge && traceNodes.get(`${selectedEdge.fromAssetId}:${selectedEdge.fromCoreNumber}`);
  const edgeTo = selectedEdge && traceNodes.get(`${selectedEdge.toAssetId}:${selectedEdge.toCoreNumber}`);
  const selectedNode = trace?.nodes.find(
    (node) =>
      node.assetId === selectedAsset &&
      (selectedTraceCore === null || node.coreNumber === selectedTraceCore)
  );
  const selectedEndpoint = trace?.nodes
    .flatMap((node) =>
      (node.endpoints ?? []).map((endpoint) => ({ node, endpoint }))
    )
    .find(
      ({ node, endpoint }) =>
        endpointId(node, endpoint.side) === selectedConnection
    );
  const usageNode = selectedNode ?? rootTraceNode;
  const mancoreUsage = useQuery({
    queryKey: ["mancore-usage",usageNode?.assetId],
    queryFn: ({ signal }) => api<MancoreUsage[]>(`/assets/${encodeURIComponent(usageNode!.assetId)}/mancore-usage`, { signal }),
    enabled: usageNode?.mancoreKind === "ftth" || usageNode?.mancoreKind === "wholesale",
  });
  const usageRows = usageNode ? (mancoreUsage.data ?? []).filter(row =>
    inventoryCore([usageNode],row.tube,row.core) === usageNode) : [];
  const pathRanges = activePath?.sections.filter(section =>
    section.assetId === usageNode?.assetId && section.coreNumber === usageNode.coreNumber) ?? [];
  const matchingUsage = usageForRanges(usageRows,selectedRange ? [selectedRange] : pathRanges);
  const visibleUsage = usageSection ? matchingUsage.filter(row => row.section === usageSection) : matchingUsage;
  const usageStatuses = [...new Set(visibleUsage.flatMap(row => row.atlasStatus ? [row.atlasStatus] : []))];
  const [outputSelection, setOutputSelection] = useState<{ evidence: SplitterEvidence; odp: string }>();
  const kmzEvidence = upstream ? undefined : visibleUsage[0]?.splitterEvidence;
  const tapEvidence = upstream ? undefined : visibleUsage[0]?.tapEvidence;
  const tapDetail = tapEvidence?.state === "matched" ? <section className="small border rounded p-2 mt-2">
    <small>Jalur dari KMZ</small>
    <strong className="d-block">Tap tanpa closure{tapEvidence.odp && ` · ODP ${tapEvidence.odp}`}</strong>
    <p className="mt-1 mb-2">FDT {tapEvidence.splitter} OUT {tapEvidence.port} → Tap → Kabel terpilih</p>
    {!tapEvidence.tap && <p className="mb-2">{tapEvidence.positionAmbiguous
      ? "Ada beberapa kandidat posisi tap." : "Posisi tap belum pasti."}</p>}
    {tapEvidence.odp && !tapEvidence.odpCoordinates && <p className="mb-2">{tapEvidence.odpAmbiguous
      ? "Ada beberapa kandidat lokasi ODP." : "Lokasi ODP belum pasti."}</p>}
    <div>
      <dl className="mb-0 mt-2 text-break">
        {tapEvidence.odc && <><dt>FDT hulu</dt><dd>{tapEvidence.odc.code}</dd></>}
        <dt>Kabel distribusi</dt>
        <dd>{tapEvidence.parent}<br />Tube {tapEvidence.parentTube}, Core {tapEvidence.parentCore}</dd>
        {usageNode && <><dt>Kabel branch</dt>
          <dd>{readableAssetName(usageNode.assetName)}<br />{traceCoreLabel(usageNode.coreNumber, usageNode.config)}</dd></>}
        {tapEvidence.tap && <><dt>Posisi tap</dt><dd className="mb-0">Diperkirakan dari titik temu kabel.</dd></>}
      </dl>
    </div>
  </section> : tapEvidence?.state === "ambiguous" ? <small className="d-block">
    Kandidat tap ambigu{tapEvidence.candidates.length > 0 && ` · ${tapEvidence.candidates.join(", ")}`}
  </small> : null;
  const selectedOutput = outputSelection?.evidence === kmzEvidence ? outputSelection?.odp : undefined;
  const selectOutput = (odp: string) => {
    if (kmzEvidence) setOutputSelection({ evidence: kmzEvidence, odp });
  };
  const kmzInput = kmzEvidence?.input?.state === "matched" ? kmzEvidence.input : undefined;
  const kmzPointSelected = kmzInput && (selectedConnection === kmzClosurePoint || selectedConnection === kmzOdcPoint);
  const usageBadge = usageNode?.mancoreKind ? <span className={`badge ${usageStatuses.length !== 1 ? "text-bg-secondary"
    : usageStatuses[0] === "Idle" ? "text-bg-success" : "text-bg-primary"}`}>
    {mancoreUsage.isPending ? "Memuat pemakaian" : mancoreUsage.isError ? "Pemakaian gagal dimuat"
      : usageStatuses.length > 1 ? "Status berbeda per ruas" : usageStatuses[0] ??
        (selectedRange || pathRanges.length ? "Pemakaian ruas belum tercatat" : "Pemakaian belum tercatat")}
  </span> : null;
  const usageDetail = usageNode?.mancoreKind && <>
    {matchingUsage.filter(row => row.section).length > 1 && <label className="small form-label">
      Ruas pemakaian
      <Select size="small" className="w-100" value={usageSection} onChange={selection => setUsageSection(selection)}>
        <Select.Option value="">Semua ruas yang terlihat</Select.Option>
        {matchingUsage.flatMap(row => row.section ? [<Select.Option key={row.section} value={row.section}>{row.span} · {row.atlasStatus}</Select.Option>] : [])}
      </Select>
    </label>}
    {visibleUsage.filter(row => row.span || ((!tapDetail || !row.tapEvidence) && !row.splitterEvidence)).map(row => <small key={row.section ?? row.index} className="d-block text-body-secondary">
      {row.span ?? (row.reviewRequired ? row.locationHint ?? "Batas ruas belum tercatat" : "")}
      {usageStatuses.length > 1 && ` · ${row.atlasStatus}`}
    </small>)}
    {tapDetail}
    {visibleUsage[0]?.splitterEvidence && <MancoreSplitterEvidence evidence={visibleUsage[0].splitterEvidence} selectedOutput={selectedOutput} onSelectOutput={selectOutput} />}
  </>;

  useEffect(() => {
    setSelectedConnection(null);
    setSelectedAsset(selected.assetId);
    setSelectedTraceCore(null);
    setSelectedRange(undefined);
    setUsageSection("");
  }, [selected]);
  useEffect(() => { setSelectedRange(undefined); setUsageSection(""); }, [pathId]);
  useEffect(() => { setPathId(""); setSelectedConnection(null); }, [traceSide,traceCircuit,selected,upstream,odpPort]);
  const selectCable = (
    id: string,
    coreNumber: number | null = null,
    reveal = false,
    range?: CoreRange
  ) => {
    setSelectedAsset(id);
    setSelectedTraceCore(coreNumber);
    setSelectedRange(range);
    setUsageSection("");
    setSelectedConnection(null);
    if (reveal) {
      detailRef.current?.scrollIntoView({ block: "nearest" });
      detailRef.current?.focus({ preventScroll: true });
    }
  };

  const statusLabel = (status: InventoryCore["status"]) =>
    status === "Available"
      ? "Tersedia"
      : status === "Booked"
        ? "Dibooking"
        : "Terpakai";
  const statusBadge = (status: InventoryCore["status"]) =>
    status === "Available" ? "text-bg-success" : status === "Booked" ? "text-bg-warning" : "text-bg-primary";
  const confirmDiscardChanges = async () =>
    !editorDirty ||
    (await confirmAction(
      "Perubahan sambungan belum disimpan. Buang perubahan ini?",
      document.getElementById("core-segment-map-title")?.closest("dialog") ?? undefined
    ));
  const requestClose = async () => {
    if (await confirmDiscardChanges()) {
      setEditorDirty(false);
      onClose();
    }
  };
  const requestCoreChange = async (next: TraceSelection) => {
    if (
      next.assetId === selected.assetId &&
      next.coreNumber === selected.coreNumber
    ) {
      return;
    }
    if (!(await confirmDiscardChanges())) {
      return;
    }
    setEditorDirty(false);
    setTraceCircuit("");
    setOdpPort("");
    setSelected(next);
  };
  const openEditor = async (target: TraceSelection) => {
    if (!(await confirmDiscardChanges())) {
      return;
    }
    setEditorDirty(false);
    setTraceCircuit("");
    setOdpPort("");
    setSelected(target);
    setCorridorEditing(true);
  };
  const selectedOdp = kmzEvidence?.outputs.find(output => selectedConnection === `kmz-odp:${output.odp}`);
  const selectedFdt = selectedConnection === kmzOdcPoint || selectedConnection === "kmz-tap-odc";
  const selectedBackbone = selectedConnection === "kmz-backbone-input";
  const selectedTap = (selectedConnection === "kmz-tap" || selectedConnection === kmzTapCable) && tapEvidence?.state === "matched";
  const selectedInputTap = selectedConnection === "kmz-input-tap" && kmzEvidence?.directInput?.state === "matched"
    ? kmzEvidence.directInput : undefined;
  const selectedOutputTap = kmzEvidence?.outputs.find(output => selectedConnection === `kmz-output-tap:${output.odp}`);
  const selectionEvidence = selectedFdt || selectedBackbone || (!selectedConnection && Boolean(kmzEvidence));
  const hasCableDetails = Boolean(kmzEvidence || tapDetail || visibleUsage.some(row => row.span || row.reviewRequired));
  const isRootSelection = !selectedConnection && selectedAsset === selected.assetId && selectedTraceCore == null;
  const selectionLabel = selectedOdp || selectedFdt || selectedConnection === "kmz-tap-odp" ? "Perangkat terpilih"
    : selectedTap || selectedInputTap || selectedOutputTap || selectedEdge || kmzPointSelected && !selectedBackbone ? "Titik sambung"
    : selectedEndpoint ? "Ujung kabel" : isRootSelection ? "Penelusuran" : "Kabel terpilih";
  const selectionTitle = selectedOdp ? `ODP ${selectedOdp.odp}`
    : selectedFdt ? kmzEvidence?.name ?? "FDT hulu"
    : selectedConnection === "kmz-tap-odp" && tapEvidence?.state === "matched" ? `ODP ${tapEvidence.odp ?? ""}`
    : selectedTap || selectedInputTap || selectedOutputTap ? "Tap tanpa closure"
    : selectedEdge ? readableAssetName(selectedEdge.nodeAssetName)
    : selectedEndpoint ? readableAssetName(selectedEndpoint.endpoint.name)
    : kmzPointSelected && !selectedBackbone ? kmzInput?.closureName ?? "Titik sambung"
    : selectedBackbone && kmzEvidence?.backboneInput?.state === "matched" ? kmzEvidence.backboneInput.cable
    : isRootSelection ? "Jalur core terpilih"
    : selectedNode ? readableAssetName(selectedNode.assetName) : "Pilih aset di peta";
  const selectionDetailLabel = selectedOdp ? "Detail ODP" : selectionEvidence && kmzEvidence ? "Detail splitter"
    : selectedTap || tapDetail && !selectedConnection ? "Detail jalur tap"
    : selectedConnection ? "Detail sambungan" : "Detail kabel";
  const selectionSummary = selectedOdp ? <Descriptions size="small" column={1} items={[
    { key: "port", label: "Port splitter", children: `OUT ${selectedOdp.port} · ${kmzEvidence?.splitter}` },
    { key: "cable", label: "ID kabel", children: selectedOdp.branch?.code ?? selectedOdp.cable },
    { key: "fiber", label: "Tube & Core", children: <MancoreFiberPair
      tube={selectedOdp.branch?.tube ?? selectedOdp.tube}
      core={selectedOdp.branch?.core ?? selectedOdp.core}
    /> },
  ]} /> : selectedInputTap || selectedOutputTap ? <>
    <div>{selectedInputTap?.cable ?? selectedOutputTap?.cable}</div>
    {selectedInputTap && <div>Port FDT {selectedInputTap.port} · {kmzEvidence?.splitter}</div>}
    {selectedOutputTap && <div>OUT {selectedOutputTap.port} → {selectedOutputTap.branch?.code} → {selectedOutputTap.odp}</div>}
    <div>Perkiraan posisi tap dari geometri KMZ.</div>
  </> : tapEvidence?.state === "matched" && (selectedConnection === "kmz-tap-odp" || selectedConnection === "kmz-tap-odc") ? <>
    <div>{tapEvidence.splitter} · OUT {tapEvidence.port}</div>
    {selectedConnection === "kmz-tap-odc" && <div>{tapEvidence.odc?.code}</div>}
  </> : selectionEvidence && kmzEvidence ? <>
    {selectedFdt && <div>{kmzEvidence.odc}</div>}
    <div><strong>{kmzEvidence.splitter}{kmzEvidence.ratio ? ` (1:${kmzEvidence.ratio})` : ""}</strong></div>
    <div>{kmzEvidence.input?.state === "matched" || kmzEvidence.backboneInput?.state === "matched" || kmzEvidence.directInput?.state === "matched"
      ? "Jalur ke input cocok dari KMZ." : "Sambungan ke input splitter belum diketahui."}</div>
    {kmzEvidence.outputs.length > 0 && <div>
      <strong>{kmzEvidence.outputs.length} tujuan ODP</strong><br />
      {kmzEvidence.outputs.map(output => output.odp.replace(/^.*-([A-Z]+[0-9]+)$/u, "$1")).join(", ")}
    </div>}
  </> : selectedTap && tapEvidence?.state === "matched" ? <>
    <div>{tapEvidence.splitter} OUT {tapEvidence.port}{tapEvidence.odp && ` → ODP ${tapEvidence.odp}`}</div>
    <div>{tapEvidence.tap ? "Perkiraan posisi tap dari KMZ." : tapEvidence.positionAmbiguous
      ? "Ada beberapa kandidat posisi tap." : "Posisi tap belum pasti."}</div>
  </> : selectedEdge ? <div>{selectedEdge.side === "R"
    ? Number.isFinite(selectedEdge.routeMeasureM) ? `${formatMeter(selectedEdge.routeMeasureM!)} m dari ujung A` : "Posisi titik tengah belum tercatat"
    : `Ujung ${selectedEdge.side}`}</div>
  : kmzPointSelected && !selectedBackbone ? <div>Pasangan core cocok dari KMZ.</div>
  : selectedEndpoint ? <div>Ujung {selectedEndpoint.endpoint.side} · {readableAssetName(selectedEndpoint.node.assetName)}</div>
  : selectedNode && !selectedConnection && selectedAsset !== selected.assetId ? <>
    <div>{traceCoreLabel(selectedNode.coreNumber, selectedNode.config)}</div>
    {usageBadge ?? <span className={`badge ${statusBadge(selectedNode.status)}`}>{statusLabel(selectedNode.status)}</span>}
  </> : selectedNode && isRootSelection ? <div>{selectedNode.connections.length
    ? `${selectedNode.connections.length} sambungan terpetakan`
    : hasCableDetails ? "Lihat keterangan jalur dan pencocokan." : "Sambungan belum terpetakan"}</div>
  : null;

  const renderConnectionRow = (connection: TraceConnection) => {
    const source = traceNodes.get(
      `${connection.fromAssetId}:${connection.fromCoreNumber}`
    );
    const target =
      connection.toAssetId && connection.toCoreNumber
        ? traceNodes.get(`${connection.toAssetId}:${connection.toCoreNumber}`)
        : undefined;
    const id = relationId(connection);
    const active = id === selectedConnection;
    const relationComplete =
      connection.connectionType !== "splice" ||
      (connection.reciprocalRecorded && connection.directionKnown);
    return (
      <div
        className={`core-connection-item${active ? " is-selected" : ""}`}
        key={id}
      >
        <Button
          className="core-connection-from core-diagram-button"
          onClick={() =>
            selectCable(connection.fromAssetId, connection.fromCoreNumber, true)
          }
          htmlType="button"
        >
          <span>Core asal</span>
          <strong className="core-trace-core-label">
            {source && (
              <i
                aria-hidden="true"
                style={{ backgroundColor: tubeSwatch(source.tubeColor) }}
              />
            )}
            {source
              ? traceCoreLabel(source.coreNumber, source.config)
              : `Core ${connection.fromCoreNumber}`}
          </strong>
          <span>{readableAssetName(source?.assetName)}</span>
        </Button>
        <i
          aria-hidden="true"
          className="bi bi-arrow-right core-connection-arrow"
        />
        <Button
          aria-pressed={active}
          className="core-connection-location core-diagram-button"
          onClick={() => {
            setSelectedConnection(id);
            setSelectedAsset(connection.fromAssetId);
            detailRef.current?.scrollIntoView({ block: "nearest" });
          }}
          htmlType="button"
        >
          <strong>{readableAssetName(connection.nodeAssetName)}</strong>
          <span>
            {connection.side === "R"
              ? `Titik tengah · ${typeof connection.routeMeasureM === "number" && Number.isFinite(connection.routeMeasureM) ? `${connection.routeMeasureM.toFixed(1)} m dari ujung A` : "Posisi belum tercatat"}`
              : `Ujung ${connection.side}`}
          </span>
          {(!relationComplete || !connection.directionKnown) && (
            <span className="core-connection-warning">
              <i aria-hidden="true" className="bi bi-exclamation-circle" />
              Catatan perlu diperiksa
            </span>
          )}
        </Button>
        <i
          aria-hidden="true"
          className="bi bi-arrow-right core-connection-arrow"
        />
        <Button
          className="core-connection-destination core-diagram-button"
          onClick={() =>
            target
              ? selectCable(target.assetId, target.coreNumber, true)
              : setSelectedConnection(id)
          }
          htmlType="button"
        >
          <span>{connection.portPatch?.kind === "wholesale" ? `Port ${connection.portPatch.port} → ${connection.portPatch.outputPort} · ${connection.portPatch.circuitId}`
            : connection.splitter ? `Splitter ${connection.splitter.kind.toUpperCase()} ${connection.splitter.number} · 1:${connection.splitter.ratio}${connection.splitter.port ? ` · Port ${connection.splitter.port}` : ""}`
            : connection.portPatch?.kind === "dedicated" ? `Patch dedicated · Port ${connection.portPatch.port}`
            : connection.closureAction === "pass-through" ? "Pass-through"
            : connection.closureAction === "repair" ? "Perbaikan FO Cut"
            : connection.closureAction === "jumper" ? "Jumper FO Cut"
            : target ? "Tersambung ke" : "Berakhir di sini"}</span>
          {connection.spliceLoss != null && <small>Splice loss {connection.spliceLoss.toLocaleString("id-ID", {
            minimumFractionDigits: 2, maximumFractionDigits: 2,
          })} dB</small>}
          {target ? (
            <>
              <strong className="core-trace-core-label">
                <i
                  aria-hidden="true"
                  style={{ backgroundColor: tubeSwatch(target.tubeColor) }}
                />
                {traceCoreLabel(target.coreNumber, target.config)}
              </strong>
              <span>{readableAssetName(target.assetName)}</span>
              {connection.cycle && (
                <span className="core-trace-cycle">
                  Siklus kembali ke core yang sudah ditampilkan
                </span>
              )}
            </>
          ) : (
            <strong>
              {connection.portPatch?.kind === "spare" ? `Port ${connection.portPatch.port} · Idle + Terminated`
                : connection.splitter ? [connection.splitter.destination,connection.splitter.drop,connection.splitter.customer,
                  connection.splitter.needsReview ? "Keluaran perlu tinjauan" : connection.splitter.connectivity ?? "Tujuan belum tercatat"].filter(Boolean).join(" · ")
                : connection.closureAction === "cut" ? "Idle · Disconnected"
                : connection.connectionType === "device_port"
                ? `Port ${connection.portReference || "belum tercatat"}`
                : "Tidak diteruskan ke kabel lain"}
            </strong>
          )}
        </Button>
      </div>
    );
  };

  return (
    <Modal open centered zIndex={1100} closable={false} footer={null} width={1180}
      className="core-segment-map-dialog core-trace-dialog"
      title={<span className="visually-hidden">Peta sambungan core</span>}
      onCancel={() => void requestClose()}
    >
      <div className="modal-heading">
        <div>
          <h3 id="core-segment-map-title">Peta sambungan core</h3>
          <p className={data && corridorEditing
            ? "core-trace-cable-name text-break"
            : "small mb-0 text-break"}>
            {corridorEditing && data
              ? corridorCableName ?? cableAssetLabel(data)
              : "Peta menampilkan kabel yang terhubung berdasarkan catatan sambungan."}
          </p>
        </div>
        <Button
          aria-label="Tutup peta"
          icon={<i className="bi bi-x-lg" aria-hidden="true" />}
          type="text"
          onClick={() => void requestClose()}
          htmlType="button"
        />
      </div>
      <div className="core-trace-body" ref={traceBody}>
        {corridorEditing && data ? (
          <CoreCorridorEditor inventory={data} coreNumber={selected.coreNumber} admin={admin} onDirty={reportEditorDirty}
            onOriginNameChange={setCorridorCableName}
            onCancel={() => {
              void confirmDiscardChanges().then(discard => {
                if (discard) { setCorridorEditing(false); setEditorDirty(false); }
              });
            }}
            onSaved={async () => {
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["cable-inventory"] }),
                queryClient.invalidateQueries({ queryKey: ["core-trace"] }),
                queryClient.invalidateQueries({ queryKey: ["core-corridor"] }),
                queryClient.invalidateQueries({ queryKey: ["core-corridor-plan"] }),
                queryClient.invalidateQueries({ queryKey: ["kmz-mancore"] }),
                queryClient.invalidateQueries({ queryKey: ["mancore-usage"] }),
              ]);
              setEditorDirty(false);
              setCorridorEditing(false);
            }} />
        ) : <>
        {query.isPending && <Spin size="small" tip="Memuat kabel…" />}
        {query.isError && (
          <Alert type="error" showIcon message="Data kabel gagal dimuat."
            action={<Button size="small"
              onClick={() => void query.refetch()}
            >
              Muat ulang
            </Button>} />
        )}
        {traceQuery.isError && (
          <Alert type="warning" showIcon message={<>Hubungan core gagal dimuat.{" "}
            <Button
              size="small"
              onClick={() => void traceQuery.refetch()}
            >
              Coba lagi
            </Button>
          </>} />
        )}
        {data && (
          <>
            <div className="core-segment-map-toolbar">
              <label className="form-label">
                Tube
                <Select
                  aria-label="Tube"
                  className="w-100"
                  onChange={(value) => {
                    const first = data.cores.find(
                      (entry) => entry.tube === Number(value)
                    );
                    if (first) {
                      void requestCoreChange({
                        assetId: data.id,
                        coreNumber: first.coreNumber,
                      });
                    }
                  }}
                  value={core?.tube ?? undefined}
                  options={groups.map((group) => {
                    const first = data.cores.find(
                      (entry) => entry.tube === group
                    )!;
                    return { value: group, label: coreReference(first.coreNumber, data.config).tubeName };
                  })}
                />
              </label>
              <label className="form-label">
                Core
                <Select
                  aria-label="Core"
                  className="w-100"
                  onChange={(value) =>
                    void requestCoreChange({
                      assetId: data.id,
                      coreNumber: Number(value),
                    })
                  }
                  value={selected.coreNumber}
                  options={data.cores
                    .filter((entry) => entry.tube === core?.tube)
                    .map((entry) => ({ value: entry.coreNumber, label: entry.coreInTube }))}
                />
              </label>

            </div>
            {traceQuery.isPending && (
              <p className="small text-body-secondary" role="status">
                Menelusuri sambungan core…
              </p>
            )}
            {traceQuery.isError && <p className="small text-danger" role="alert">{traceQuery.error.message}</p>}
            {data && (data.attributes.__mancore as { kind?: string } | undefined)?.kind !== "wholesale" &&
              <Button className="mb-2" size="small" aria-pressed={upstream}
                onClick={() => { setUpstream(!upstream); setOdpPort(""); setTraceSide(""); setTraceCircuit(""); }}>
                {upstream ? "Kembali ke trace sambungan" : "Telusuri ke OLT"}
              </Button>}
            {trace && (
              <>
                <section className="border rounded p-2 mb-2" aria-label="Penelusuran jalur core">
                  <h4 className="h6 mb-2">{upstream ? "Trace balik FTTH" : traceTitle}</h4>
                  <div className="d-flex flex-wrap gap-2">
                    {Boolean(fullTrace?.circuits?.length) && <label className="form-label mb-0">Circuit dan core
                      <Select size="small" className="w-100" value={trace.circuitId ?
                        JSON.stringify([trace.circuitId,selected.coreNumber]) : ""} onChange={selection => {
                          if (!selection) return;
                          const [circuitId,coreNumber] = JSON.parse(selection) as [string,number];
                          setTraceCircuit(circuitId);
                          setSelected({assetId:selected.assetId,coreNumber});
                        }}>
                        {!trace.circuitId && <Select.Option value="">Pilih circuit</Select.Option>}
                        {fullTrace?.circuits?.map(item => <Select.Option key={JSON.stringify([item.id,item.coreNumber])}
                          value={JSON.stringify([item.id,item.coreNumber])}>{item.id} · {traceCoreLabel(item.coreNumber,data.config)}</Select.Option>)}
                      </Select>
                    </label>}
                    {upstream && Boolean(fullTrace?.odpPorts?.length) && <label className="form-label mb-0">Mulai dari port ODP
                      <Select size="small" className="w-100" value={odpPort} onChange={selection => setOdpPort(selection)}>
                        <Select.Option value="">Dari core terpilih</Select.Option>
                        {fullTrace?.odpPorts?.map(port => <Select.Option key={port.id} value={port.id}>
                          {readableAssetName(port.name)} · Splitter {port.splitter} · Port {port.port}
                        </Select.Option>)}
                      </Select>
                    </label>}
                    {showDirection && <label className="form-label mb-0">Arah awal
                      <Select size="small" className="w-100" value={traceSide}
                        onChange={selection => setTraceSide(selection as "" | "A" | "B")}>
                        <Select.Option value="">Dari core terpilih</Select.Option>
                        <Select.Option value="A">Dari ujung A</Select.Option><Select.Option value="B">Dari ujung B</Select.Option>
                      </Select>
                    </label>}
                    {selectablePaths.length > 0 && <label className="form-label mb-0 flex-grow-1">Tujuan jalur
                      <Select size="small" className="w-100" value={activePath?.id ?? ""} onChange={selection => {
                        setPathId(selection);setSelectedConnection(null);
                      }}>
                        <Select.Option value="">Semua jalur yang ditemukan</Select.Option>
                        {selectablePaths.map(path => <Select.Option key={path.id} value={path.id}>{readableAssetName(path.destination)}</Select.Option>)}
                      </Select>
                    </label>}
                  </div>
                  {(() => {
                    const source = rootTraceNode?.origin;
                    const end = fullTrace?.circuitId ? undefined : rootTraceNode?.wholesale;
                    const uplink = rootTraceNode?.uplink;
                    return uplink ? <AntDisclosure className="small mt-2" defaultOpen title={<span>{uplink.olt} · PON {uplink.pon} · Jalur hulu ATLAS</span>}>
                      <p className="mb-1">{uplink.olt} / PON {uplink.pon} → {uplink.splitter} (1:{uplink.ratio}) / Out {uplink.output} → {uplink.otbName} / {uplink.otbPort} → Core {selected.coreNumber}</p>
                      {[...new Set(uplink.branches.map(branch => branch.splitter))].map(splitter => {
                        const ports = uplink.branches.filter(branch => branch.splitter === splitter);
                        const empty = Array.from({ length: ports[0].ratio }, (_, index) => index + 1)
                          .filter(number => !ports.some(port => port.output === number));
                        return <div key={splitter} className="mb-1">
                          <strong>{splitter}</strong>
                          {ports.map(port => <Button key={port.output} className="d-block p-0" type="link" size="small"
                            disabled={!port.assetId} onClick={() => {
                              if (port.assetId) {
                                setUpstream(false);
                                setTraceSide(port.side);
                                setPathId("");
                                void requestCoreChange({ assetId: port.assetId, coreNumber: port.coreNumber });
                              }
                            }}>Out {port.output} → {port.otbName} / {port.otbPort} · Core {port.coreNumber}</Button>)}
                          {empty.length > 0 && <span className="text-body-secondary">Port kosong {empty.join(", ")}</span>}
                        </div>;
                      })}
                    </AntDisclosure> : end ? <p className="small text-body-secondary mb-0 mt-2">
                      {[end.nodeA,end.otbA && `Port OTB A ${end.otbA}`,end.nodeB,end.otbB && `Port OTB B ${end.otbB}`].filter(Boolean).join(" · ")}
                    </p> : source && (source.olt || source.pon || source.otbPort || source.ratio) ? <p className="small text-body-secondary mb-0 mt-2">
                      {[source.olt,source.pon && `Port OLT/PON ${source.pon}`,source.otbPort && `Port OTB ${source.otbPort}`,source.ratio && `Rasio OLT ${source.ratio}`].filter(Boolean).join(" · ")}
                    </p> : null;
                  })()}
                  {activePath?.warning && <p className="small text-body-secondary mb-0 mt-2">{activePath.warning}</p>}
                  {trace.circuitId && (activePath || fullTrace?.paths?.length === 1) && (() => {
                    const path = activePath ?? fullTrace!.paths![0];
                    const value = path.attenuation ?? path.attenuationSubtotal;
                    return <p className="small text-body-secondary mb-0 mt-2">
                      {value == null ? "Redaman belum diukur" : `${path.attenuation == null ? "Subtotal terukur" : "Total redaman"} ${value.toLocaleString("id-ID",{minimumFractionDigits:2,maximumFractionDigits:2})} dB`}
                      {Boolean(path.missingMeasurements) && ` · ${path.missingMeasurements} pengukuran belum tersedia`}
                    </p>;
                  })()}
                </section>
                <div className="core-trace-origin">
                  <strong className="text-break">{usageNode ? readableAssetName(usageNode.assetName) : cableAssetLabel(data)}</strong>
                  <span className="core-trace-core-label">
                    {(usageNode || core) && <i aria-hidden="true" style={{ backgroundColor: tubeSwatch(usageNode?.tubeColor ?? core!.tubeColor) }} />}
                    {traceCoreLabel(usageNode?.coreNumber ?? core?.coreNumber ?? selected.coreNumber, usageNode?.config ?? data.config)}
                  </span>
                  {usageBadge ?? ((usageNode || core) && <span className={`badge ${statusBadge(usageNode?.status ?? core!.status)}`}>{statusLabel(usageNode?.status ?? core!.status)}</span>)}
                  {visibleUsage.length === 1 && visibleUsage[0].span && <small>{visibleUsage[0].span}</small>}
                  <Button size="small" icon={<i className="bi bi-pencil-square" aria-hidden="true" />} htmlType="button"
                    onClick={() => void openEditor({
                      assetId: selectedNode?.assetId ?? selected.assetId,
                      coreNumber: selectedNode?.coreNumber ?? selected.coreNumber,
                    })}>Atur di peta</Button>
                </div>
                <CoreMapSelection
                  summaryRef={detailRef}
                  label={upstream && !selectedConnection ? "Arah penelusuran" : selectedWholesaleEndpoint ? `Ujung ${selectedWholesaleEndpoint.side}`
                    : trace.circuitId && !selectedConnection ? "Circuit Wholesale" : selectionLabel}
                  title={upstream && !selectedConnection ? "Trace balik ke OLT"
                    : selectedWholesaleEndpoint?.name ?? selectedWholesaleSplice?.name ?? (!selectedConnection && trace.circuitId ? trace.circuitId : selectionTitle)}
                  summary={upstream && !selectedConnection ? <>
                    {(activePath ? [activePath] : trace.paths ?? []).map(path => {
                      const reachedOlt = !path.warning && trace.connections.some(connection =>
                        connection.id?.startsWith("olt:") && path.connectionIds.includes(relationId(connection)));
                      return <div key={path.id}>
                        <strong>{reachedOlt ? "Sampai ke OLT" : "Berhenti di"}</strong>
                        <div>{path.destination}</div>
                        {path.warning && <div className="text-body-secondary">{path.warning}</div>}
                      </div>;
                    })}
                    {!trace.paths?.length && <div>Jalur ke OLT belum dapat ditelusuri dari core ini.</div>}
                  </> : selectedWholesaleEndpoint ? <div>Port OTB {selectedWholesaleEndpoint.port ?? "—"}</div> : selectedWholesaleSplice ? (
                    <div>{selectedWholesaleSplice.state === "matched" ? "Pasangan core cocok dari KMZ"
                      : selectedWholesaleSplice.state === "ambiguous" ? "Lebih dari satu pasangan core cocok"
                      : "Lokasi atau pasangan core belum dapat dicocokkan"}</div>
                  ) : trace.circuitId && !selectedConnection ? (
                    <>
                      <strong>{circuitEndpoints ? "1 ruas tercatat"
                        : `${new Set([...trace.nodes.map(node => node.assetId),
                          ...(wholesaleEvidence?.cables ?? []).map(cable => cable.id)]).size} kabel ditampilkan`}</strong>
                      <div>{wholesaleEvidence?.splices.length
                        ? `${wholesaleEvidence.splices.length} titik splice dari KMZ`
                        : hasConnectionPoints ? "Klik titik sambung untuk melihat pasangan core."
                        : trace.kmzWholesaleEndpoints?.length ? "Klik ikon perangkat untuk melihat port OTB."
                        : "Belum ada titik splice yang ditampilkan untuk circuit ini."}</div>
                    </>
                  ) : selectionSummary}
                  detailLabel={trace.circuitId && !selectedConnection ? "Detail circuit" : selectionDetailLabel}
                  details={selectedWholesaleEndpoint ? undefined : selectedWholesaleSplice ? <CoreMapPair
                    from={{ label: "Core masuk", title: selectedWholesaleSplice.pair?.from.code ?? selectedWholesaleSplice.incoming.ref,
                      core: [`Tube ${selectedWholesaleSplice.incoming.tube}, Core ${selectedWholesaleSplice.incoming.core}`,
                        selectedWholesaleSplice.pair?.from.status].filter(Boolean).join(" / ") }}
                    to={{ label: "Core keluar", title: selectedWholesaleSplice.pair?.to.code ?? selectedWholesaleSplice.outgoing.ref,
                      core: [`Tube ${selectedWholesaleSplice.outgoing.tube}, Core ${selectedWholesaleSplice.outgoing.core}`,
                        selectedWholesaleSplice.pair?.to.status ?? (selectedWholesaleSplice.idleBranch ? "Idle menurut KMZ" : undefined)].filter(Boolean).join(" / ") }}
                  /> : trace.circuitId && !selectedConnection && rootTraceNode?.wholesale ? <CoreMapPair
                    from={{ label: "Ujung A", title: rootTraceNode.wholesale.nodeA || "—",
                      core: `Port OTB ${rootTraceNode.wholesale.otbA || "—"}` }}
                    to={{ label: "Ujung B", title: rootTraceNode.wholesale.nodeB || "—",
                      core: `Port OTB ${rootTraceNode.wholesale.otbB || "—"}` }}
                  /> : selectedOdp?.branch ? <dl className="small mb-0">
                    <dt>Jalur masuk</dt>
                    <dd>{selectedOdp.cable} → Tap → {selectedOdp.branch.code}</dd>
                    <dt>Core branch</dt>
                    <dd className="mb-0">Tube {selectedOdp.branch.tube} · Core {selectedOdp.branch.core}</dd>
                  </dl> : !selectedOdp && (selectedConnection || hasCableDetails) ? <>
{selectedConnection?.startsWith("kmz-tap") && tapDetail ? tapDetail : (selectedConnection === kmzOdcPoint || selectedConnection === "kmz-backbone-input") && kmzEvidence ? (
                      <MancoreSplitterEvidence evidence={kmzEvidence} selectedOutput={selectedOutput} onSelectOutput={selectOutput} />
                    ) : kmzPointSelected && kmzInput ? (
                      <CoreMapPair
                        from={{
                          label: "Core asal",
                          title: readableAssetName(usageNode?.assetName),
                          core: usageNode && traceCoreLabel(usageNode.coreNumber, usageNode.config),
                        }}
                        to={{
                          label: "Core feeder",
                          title: kmzInput.feeder,
                          core: `Tube ${kmzInput.tube}, Core ${kmzInput.core}`,
                        }}
                        note={kmzInput.backboneEndGap > 5
                          ? `${kmzInput.closureName} berjarak ${formatMeter(kmzInput.backboneEndGap)} m dari ujung backbone terdekat.`
                          : undefined}
                      />
                    ) : selectedEdge ? (
                      <>
                        <CoreMapPair
                          from={{
                            label: "Core asal",
                            title: readableAssetName(edgeFrom?.assetName ?? selectedEdge.fromAssetId),
                            core: traceCoreLabel(selectedEdge.fromCoreNumber, edgeFrom?.config ?? data.config),
                          }}
                          to={selectedEdge.toAssetId && selectedEdge.toCoreNumber ? {
                            label: "Core pasangan",
                            title: readableAssetName(edgeTo?.assetName ?? selectedEdge.peerAssetName ?? selectedEdge.toAssetId),
                            core: traceCoreLabel(selectedEdge.toCoreNumber, edgeTo?.config ?? data.config),
                          } : {
                            label: "Akhir sambungan",
                            title: selectedEdge.closureAction === "cut" ? "Idle · Disconnected"
                              : selectedEdge.connectionType === "device_port"
                                ? `Port ${selectedEdge.portReference || "belum tercatat"}`
                                : "Berakhir di aset ini",
                          }}
                        />
                        {pointConnections.length > 1 && (
                          <label className="form-label mb-0">Pasangan pada titik ini
                            <Select aria-label="Pasangan pada titik ini" className="w-100 mt-1" value={relationId(selectedEdge)}
                              onChange={value => setSelectedConnection(value)}
                              options={pointConnections.map(connection => {
                                const from = traceNodes.get(`${connection.fromAssetId}:${connection.fromCoreNumber}`);
                                const to = traceNodes.get(`${connection.toAssetId}:${connection.toCoreNumber}`);
                                return { value: relationId(connection), label: <>
                                  {readableAssetName(from?.assetName ?? connection.fromAssetId)} · Core {connection.fromCoreNumber}
                                  {connection.toCoreNumber ? ` → ${readableAssetName(to?.assetName ?? connection.peerAssetName ?? connection.toAssetId)} · Core ${connection.toCoreNumber}` : " · Terminasi"}
                                </> };
                              })}
                            />
                          </label>
                        )}
                      </>
                    ) : selectedEndpoint ? (
                      <div>
                        <small>Ujung kabel terpilih</small>
                        <strong>{readableAssetName(selectedEndpoint.endpoint.name)}</strong>
                        <span>Ujung {selectedEndpoint.endpoint.side} · {readableAssetName(selectedEndpoint.node.assetName)}</span>
                        <span>{traceCoreLabel(selectedEndpoint.node.coreNumber, selectedEndpoint.node.config)}</span>
                      </div>
                    ) : selectedNode ? usageDetail : null}
                  </> : undefined}
                >
                  <div className="core-trace-map-panel">
                    {(tapEvidence?.state === "matched" || kmzEvidence?.odcLocation || kmzInput || hasConnectionPoints) &&
                      <p className="small fw-semibold mb-2">{tapEvidence?.state === "matched" ? "Klik FDT, tap, atau ODP untuk melihat sambungannya."
                      : kmzEvidence?.odcLocation || kmzInput
                      ? "Klik FDT, ODP, atau titik tap untuk melihat detailnya."
                      : "Klik titik sambung untuk melihat pasangan core."}</p>}
                    <TraceMap
                      onSelect={id => {
                        setSelectedConnection(id);
                        if (id.startsWith("kmz-odp:")) selectOutput(id.slice("kmz-odp:".length));
                      }}
                      onSelectAsset={(id, number, range) => selectCable(id,number ?? null,false,range)}
                      selectedAsset={selectedAsset}
                      selectedConnection={selectedConnection}
                      trace={trace}
                      kmzEvidence={kmzEvidence}
                      tapEvidence={tapEvidence}
                      selectedOutput={selectedOutput}
                    />
                    <div className="core-trace-legend" role="group" aria-label="Legenda peta">
                      <span>Warna kabel mengikuti Peta Jaringan</span>
                      {kmzEvidence?.outputs.some(output => output.geometry) && <span>Keluaran splitter dari KMZ</span>}
                      {hasConnectionPoints && <span>
                        <i className="core-trace-marker" />
                        Titik sambungan
                      </span>}
                      {(kmzEvidence?.backboneInput?.state === "matched" || trace.connections.some(connection => !connection.directionKnown ||
                        (connection.toAssetId && connection.toCoreNumber && !connection.reciprocalRecorded))) && (
                        <span><i className="core-trace-marker is-uncertain" />Catatan perlu diperiksa</span>
                      )}
                      {kmzInput && <span><i className="core-trace-swatch is-kmz" style={{ color: feederColor(kmzInput) }} />Feeder · Cocok dari KMZ</span>}
                    </div>
                  </div>
                </CoreMapSelection>
                {Boolean(wholesaleEvidence?.splices.length) && <section className="core-map-detail-region">
                  <h4 className="h6 mb-3">Ruas dan splice dari KMZ</h4>
                  {Boolean(wholesaleEvidence?.cables.length) && <div className="table-responsive">
                    <table className="table table-sm align-middle core-map-outputs mb-2">
                      <thead><tr><th scope="col">ID kabel</th><th scope="col">Tube &amp; Core</th><th scope="col">Pemakaian</th></tr></thead>
                      <tbody>{wholesaleEvidence?.cables.map(cable => <tr key={`${cable.id}:${cable.tube}:${cable.core}`}>
                        <td>{cable.code}{cable.branch && <small className="d-block text-body-secondary">Kabel cabang</small>}</td>
                        <td><MancoreFiberPair tube={cable.tube} core={cable.core} /></td>
                        <td><span className={`badge ${cable.status === "Used" ? "text-bg-primary" : "text-bg-success"}`}>{cable.status}</span></td>
                      </tr>)}</tbody>
                    </table>
                  </div>}
                  {wholesaleEvidence?.splices.some(splice => splice.state !== "matched") &&
                    <p className="small text-body-secondary mb-0">Beberapa splice masih perlu diperiksa. Klik ikon closure untuk melihat catatannya.</p>}
                </section>}
                {trace.warnings.length > 0 && (
                  <Alert className="core-trace-warnings" type="warning" showIcon message={`${trace.warnings.length} catatan jalur perlu diperiksa`}
                    description={<ul className="small mb-0 mt-2">{trace.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>} />
                )}
                {(displayedConnections.length > 0 || trace.connections.length > 0) && <AntDisclosure className="core-trace-section core-trace-disclosure" title={
                  <>
                    <span className="d-inline-flex flex-wrap align-items-baseline gap-2">
                      <span>Urutan sambungan</span>
                      <small className="text-body-secondary">{trace.connections.length} hubungan</small>
                    </span>
                  </>
                }>
                  <label className="core-trace-toggle core-trace-list-toggle">
                    <Checkbox
                      checked={showAll}
                      onChange={(event) => setShowAll(event.target.checked)}
                    >
                    Tampilkan sambungan lanjutan
                    </Checkbox>
                  </label>
                  {!displayedConnections.length && (
                    <p className="core-empty-state">
                      Belum ada sambungan core yang tercatat dari core ini.
                    </p>
                  )}
                  <div className="core-trace-list">
                    {displayedConnections.map(renderConnectionRow)}
                  </div>
                </AntDisclosure>}
                {Boolean(core?.allocations.length || core?.legacyBookings.length) && <AntDisclosure className="core-trace-booking core-trace-disclosure" title={
                  <>
                    <span>Alokasi tercatat</span>
                    <small className="text-body-secondary">
                      {core?.allocations.length ?? 0} ruas
                      {core?.legacyBookings.length ? ` · ${core.legacyBookings.length} booking tanpa posisi` : ""}
                    </small>
                  </>
                }>
                  {core?.allocations.length ? (
                    <div className="table-responsive">
                      <AtlasTable size="small" rowKey="id"
            columns={[
              { key: "0", title: "Posisi dari ujung A", render: (_, row) => row.cells[0] },
              { key: "1", title: "Status", render: (_, row) => row.cells[1] },
              { key: "2", title: "Sumber", render: (_, row) => row.cells[2] },
            ]}
            dataSource={core.allocations.map(allocation => (
                            ({ id: `${allocation.bookingId}:${allocation.startMeters}:${allocation.endMeters}`, cells: [
                `${formatMeter(allocation.startMeters)}–${formatMeter(allocation.endMeters)} m`,
                <> {allocation.status === "Booked" ? "Dibooking" : "Terpakai"} </>,
                <> {allocation.customer}{allocation.bookingId && ` · ${allocation.bookingId}`} </>,
              ] })
                          ))}
          />
                    </div>
                  ) : (
                    <p className="small text-body-secondary mb-0">Belum ada pemakaian dengan posisi ruas yang tercatat.</p>
                  )}
                  {core?.legacyBookings.map(booking => (
                    <p className="small mt-2 mb-0 text-break" key={booking.bookingId}>
                      {booking.customer} · {booking.bookingId} · Posisi ruas belum tercatat
                    </p>
                  ))}
                </AntDisclosure>}
              </>
            )}
          </>
        )}
        </>}
      </div>
      <div className="modal-actions">
        <Button
          className="btn btn-outline-secondary"
          onClick={() => void requestClose()}
          htmlType="button"
        >
          Tutup
        </Button>
      </div>
    </Modal>
  );
}
