import { cableAssetLabel } from "./assetDetailTitle";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
} from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModalDialog } from "../../components/ModalDialog";
import { api } from "../../lib/api";
import {
  coreReference,
  readableAssetName,
  tubeSwatch,
} from "../../lib/core-reference";
import { confirmAction } from "../../lib/dialogs";
import { CoreCorridorEditor } from "./CoreCorridorEditor";
import type {
  CableInventory,
  CoreConnection,
  InventoryCore,
} from "./cableInventoryTypes";
import { clipLineByDistance } from "./traceGeometry";

type TraceNode = {
  assetId: string;
  assetName: string;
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
};
type TraceConnection = CoreConnection & {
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
};
type TraceResult = {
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
};
type TraceSelection = { assetId: string; coreNumber: number };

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

function TraceMap({
  trace,
  selectedConnection,
  selectedAsset,
  onSelect,
  onSelectAsset,
}: {
  trace: TraceResult;
  selectedConnection: string | null;
  selectedAsset: string;
  onSelect: (id: string) => void;
  onSelectAsset: (id: string) => void;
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
          "line-color": "#8a929e",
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
        id: "core-trace-points",
        type: "circle",
        source: "core-trace",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 8,
          "circle-color": [
            "case",
            ["==", ["get", "selected"], true],
            "#c66b00",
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
            "#245bd1",
          ],
          "circle-stroke-width": 3,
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
            "core-trace-points",
            "core-trace-lines",
            "core-trace-context",
          ],
        });
        const point = features.find(
          (feature) => feature.geometry.type === "Point"
        );
        const ids = [
          ...new Set(
            features
              .filter((feature) => feature.geometry.type === "LineString")
              .map((feature) => feature.properties.assetId)
              .filter((id): id is string => typeof id === "string")
          ),
        ];
        setCandidates(ids.length > 1 ? ids : []);
        if (point) {
          if (typeof point.properties.assetId === "string") {
            selectAssetRef.current(point.properties.assetId);
          }
          if (typeof point.properties.connectionId === "string") {
            selectRef.current(point.properties.connectionId);
          }
        } else if (ids.length === 1) {
          selectAssetRef.current(ids[0]);
        }
      });
      for (const layer of [
        "core-trace-points",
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
    if (!ready || !map.current) {
      return;
    }
    const selected = selectedConnection;
    map.current.setPaintProperty("core-trace-points", "circle-color", [
      "case",
      ["==", ["get", "connectionId"], selected ?? ""],
      "#c66b00",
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
    ]);
  }, [ready, selectedConnection]);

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
    map.current.setPaintProperty("core-trace-lines", "line-color", [
      "case",
      ["==", ["get", "assetId"], selectedAsset],
      "#00814f",
      ["get", "color"],
    ]);
    map.current.setPaintProperty("core-trace-context", "line-color", [
      "case",
      ["==", ["get", "assetId"], selectedAsset],
      "#00814f",
      "#8a929e",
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
    const features: GeoJSON.Feature[] = [];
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
          label: traceCoreLabel(node.coreNumber, node.config),
          color: node.assetId === trace.root.assetId ? "#245bd1" : "#16836e",
          width: node.assetId === trace.root.assetId ? 5 : 4,
        },
      });
    }
    for (const connection of trace.connections) {
      if (connection.longitude == null || connection.latitude == null) {
        continue;
      }
      bounds.extend([connection.longitude, connection.latitude]);
      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [connection.longitude, connection.latitude],
        },
        properties: {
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
    (map.current.getSource("core-trace") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features,
    });
    if (!bounds.isEmpty()) {
      map.current.fitBounds(bounds, {
        padding: 70,
        maxZoom: 17,
        duration: 250,
      });
    }
  }, [ready, trace]);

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
            <button
              aria-pressed={selectedAsset === id}
              className={`btn btn-sm ${selectedAsset === id ? "btn-primary" : "btn-outline-primary"}`}
              key={id}
              onClick={() => selectAssetRef.current(id)}
              type="button"
            >
              {readableAssetName(
                trace.nodes.find((node) => node.assetId === id)?.assetName
              )}
            </button>
          ))}
          <button
            className="btn btn-sm btn-outline-secondary"
            onClick={() => setCandidates([])}
            type="button"
          >
            Tutup pilihan
          </button>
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
  startInEditMode = false,
  admin,
  onClose,
}: {
  assetId: string;
  initialCore: number;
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
  const traceQuery = useQuery({
    queryKey: ["core-trace", selected.assetId, selected.coreNumber],
    queryFn: () =>
      api<TraceResult>(
        `/assets/${selected.assetId}/cores/${selected.coreNumber}/trace`
      ),
    enabled: query.isSuccess && !corridorEditing,
  });
  const data = query.data;
  const trace = traceQuery.data;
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
  const displayedConnections = (trace?.connections ?? []).filter(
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

  useEffect(() => {
    setSelectedConnection(null);
    setSelectedAsset(selected.assetId);
    setSelectedTraceCore(null);
  }, [selected]);
  const selectCable = (
    id: string,
    coreNumber: number | null = null,
    reveal = false
  ) => {
    setSelectedAsset(id);
    setSelectedTraceCore(coreNumber);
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
    setSelected(next);
  };
  const openEditor = async (target: TraceSelection) => {
    if (!(await confirmDiscardChanges())) {
      return;
    }
    setEditorDirty(false);
    setSelected(target);
    setCorridorEditing(true);
  };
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
        <button
          className="core-connection-from core-diagram-button"
          onClick={() =>
            selectCable(connection.fromAssetId, connection.fromCoreNumber, true)
          }
          type="button"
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
        </button>
        <i
          aria-hidden="true"
          className="bi bi-arrow-right core-connection-arrow"
        />
        <button
          aria-pressed={active}
          className="core-connection-location core-diagram-button"
          onClick={() => {
            setSelectedConnection(id);
            setSelectedAsset(connection.fromAssetId);
            detailRef.current?.scrollIntoView({ block: "nearest" });
          }}
          type="button"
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
        </button>
        <i
          aria-hidden="true"
          className="bi bi-arrow-right core-connection-arrow"
        />
        <button
          className="core-connection-destination core-diagram-button"
          onClick={() =>
            target
              ? selectCable(target.assetId, target.coreNumber, true)
              : setSelectedConnection(id)
          }
          type="button"
        >
          <span>{target ? "Tersambung ke" : "Berakhir di sini"}</span>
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
              {connection.connectionType === "device_port"
                ? `Port ${connection.portReference || "belum tercatat"}`
                : "Tidak diteruskan ke kabel lain"}
            </strong>
          )}
        </button>
      </div>
    );
  };

  return (
    <ModalDialog
      className="core-segment-map-dialog core-trace-dialog"
      labelledBy="core-segment-map-title"
      onClose={() => void requestClose()}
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
        <button
          aria-label="Tutup peta"
          className="btn-close"
          onClick={() => void requestClose()}
          type="button"
        />
      </div>
      <div className="core-trace-body" ref={traceBody}>
        {corridorEditing && data ? (
          <CoreCorridorEditor inventory={data} admin={admin} onDirty={reportEditorDirty}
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
              ]);
              setEditorDirty(false);
              setCorridorEditing(false);
            }} />
        ) : <>
        {query.isPending && <p role="status">Memuat kabel…</p>}
        {query.isError && (
          <div role="alert">
            <p>Data kabel gagal dimuat.</p>
            <button
              className="btn btn-outline-primary"
              onClick={() => void query.refetch()}
              type="button"
            >
              Muat ulang
            </button>
          </div>
        )}
        {traceQuery.isError && (
          <div className="alert alert-warning" role="alert">
            Hubungan core gagal dimuat.{" "}
            <button
              className="btn btn-sm btn-outline-secondary"
              onClick={() => void traceQuery.refetch()}
              type="button"
            >
              Coba lagi
            </button>
          </div>
        )}
        {data && (
          <>
            <div className="core-segment-map-toolbar">
              <label className="form-label">
                Tube
                <select
                  className="form-select form-select-sm"
                  onChange={(event) => {
                    const first = data.cores.find(
                      (entry) => entry.tube === Number(event.target.value)
                    );
                    if (first) {
                      void requestCoreChange({
                        assetId: data.id,
                        coreNumber: first.coreNumber,
                      });
                    }
                  }}
                  value={core?.tube ?? ""}
                >
                  {groups.map((group) => {
                    const first = data.cores.find(
                      (entry) => entry.tube === group
                    )!;
                    return (
                      <option key={group} value={group}>
                        {coreReference(first.coreNumber, data.config).tubeName}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className="form-label">
                Core
                <select
                  className="form-select form-select-sm"
                  onChange={(event) =>
                    void requestCoreChange({
                      assetId: data.id,
                      coreNumber: Number(event.target.value),
                    })
                  }
                  value={selected.coreNumber}
                >
                  {data.cores
                    .filter((entry) => entry.tube === core?.tube)
                    .map((entry) => (
                      <option key={entry.id} value={entry.coreNumber}>
                        {entry.coreInTube}
                      </option>
                    ))}
                </select>
              </label>
              {!data.config.confirmed && (
                <small className="text-body-secondary">
                  Warna tube masih mengikuti template awal.
                </small>
              )}
            </div>
            {traceQuery.isPending && (
              <p className="small text-body-secondary" role="status">
                Menelusuri sambungan core…
              </p>
            )}
            {trace && (
              <>
                <div className="core-trace-origin">
                  <strong className="text-break">{cableAssetLabel(data)}</strong>
                  <span className="core-trace-core-label">
                    {core && <i aria-hidden="true" style={{ backgroundColor: tubeSwatch(core.tubeColor) }} />}
                    {traceCoreLabel(core?.coreNumber ?? selected.coreNumber, data.config)}
                  </span>
                  {core && <span className={`badge ${statusBadge(core.status)}`}>{statusLabel(core.status)}</span>}
                  <button className="btn btn-sm btn-outline-primary" type="button"
                    onClick={() => void openEditor({
                      assetId: selectedNode?.assetId ?? selected.assetId,
                      coreNumber: selectedNode?.coreNumber ?? selected.coreNumber,
                    })}>Atur di peta</button>
                </div>
                <div className="core-trace-map-layout">
                  <div className="core-trace-map-panel">
                    <p className="small fw-semibold mb-2">Klik titik sambung untuk melihat pasangan core.</p>
                    <TraceMap
                      onSelect={setSelectedConnection}
                      onSelectAsset={(id) => selectCable(id)}
                      selectedAsset={selectedAsset}
                      selectedConnection={selectedConnection}
                      trace={trace}
                    />
                    <div className="core-trace-legend" role="group" aria-label="Legenda peta">
                      <span>
                        <i className="core-trace-swatch is-origin" />
                        Ruas core awal
                      </span>
                      <span>
                        <i className="core-trace-swatch is-connected" />
                        Ruas tersambung
                      </span>
                      <span>
                        <i className="core-trace-swatch is-context" />
                        Kabel sekitar
                      </span>
                      <span>
                        <i className="core-trace-marker" />
                        Titik sambungan
                      </span>
                      {trace.connections.some(connection => !connection.directionKnown ||
                        (connection.toAssetId && connection.toCoreNumber && !connection.reciprocalRecorded)) && (
                        <span><i className="core-trace-marker is-uncertain" />Catatan perlu diperiksa</span>
                      )}
                      <span>
                        <i className="core-trace-swatch is-selected" />
                        Kabel terpilih
                      </span>
                    </div>
                  </div>
                  <aside
                    aria-label="Informasi pilihan peta"
                    className="core-trace-detail"
                    ref={detailRef}
                    tabIndex={-1}
                  >
                    {selectedEdge ? (
                      <>
                        <div>
                          <small>Titik sambung</small>
                          <strong>{readableAssetName(selectedEdge.nodeAssetName)}</strong>
                          <span className="small text-body-secondary">
                            {selectedEdge.side === "R"
                              ? Number.isFinite(selectedEdge.routeMeasureM)
                                ? `${selectedEdge.routeMeasureM!.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m dari ujung A`
                                : "Posisi titik tengah belum tercatat"
                              : `Ujung ${selectedEdge.side}`}
                          </span>
                        </div>
                        <div className="core-trace-pair">
                          <div>
                            <small>Core asal</small>
                            <strong>{readableAssetName(edgeFrom?.assetName ?? selectedEdge.fromAssetId)}</strong>
                            <span>{traceCoreLabel(selectedEdge.fromCoreNumber, edgeFrom?.config ?? data.config)}</span>
                          </div>
                          <i className="bi bi-arrow-down" aria-hidden="true" />
                          <div>
                            <small>{selectedEdge.toCoreNumber ? "Core pasangan" : "Akhir sambungan"}</small>
                            {selectedEdge.toAssetId && selectedEdge.toCoreNumber ? <>
                              <strong>{readableAssetName(edgeTo?.assetName ?? selectedEdge.peerAssetName ?? selectedEdge.toAssetId)}</strong>
                              <span>{traceCoreLabel(selectedEdge.toCoreNumber, edgeTo?.config ?? data.config)}</span>
                            </> : <strong>{selectedEdge.connectionType === "device_port"
                              ? `Port ${selectedEdge.portReference || "belum tercatat"}`
                              : "Berakhir di aset ini"}</strong>}
                          </div>
                        </div>
                        {pointConnections.length > 1 && (
                          <label className="form-label mb-0">Pasangan pada titik ini
                            <select className="form-select form-select-sm mt-1" value={relationId(selectedEdge)}
                              onChange={event => setSelectedConnection(event.target.value)}>
                              {pointConnections.map(connection => {
                                const from = traceNodes.get(`${connection.fromAssetId}:${connection.fromCoreNumber}`);
                                const to = traceNodes.get(`${connection.toAssetId}:${connection.toCoreNumber}`);
                                return <option key={relationId(connection)} value={relationId(connection)}>
                                  {readableAssetName(from?.assetName ?? connection.fromAssetId)} · Core {connection.fromCoreNumber}
                                  {connection.toCoreNumber ? ` → ${readableAssetName(to?.assetName ?? connection.peerAssetName ?? connection.toAssetId)} · Core ${connection.toCoreNumber}` : " · Terminasi"}
                                </option>;
                              })}
                            </select>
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
                    ) : selectedNode ? (
                      <>
                        <div>
                          <small>Kabel terpilih</small>
                          <strong>{readableAssetName(selectedNode.assetName)}</strong>
                          <span>{traceCoreLabel(selectedNode.coreNumber, selectedNode.config)}</span>
                        </div>
                        <div className="core-trace-cable-summary">
                          <span className={`badge ${statusBadge(selectedNode.status)}`}>{statusLabel(selectedNode.status)}</span>
                          <span>{selectedNode.connections.length
                            ? `${selectedNode.connections.length} catatan sambungan`
                            : "Belum ada sambungan tercatat"}</span>
                        </div>
                        <p className="small text-body-secondary mb-0">Klik titik di peta untuk melihat pasangan core.</p>
                      </>
                    ) : (
                      <p className="small text-body-secondary mb-0">Pilih kabel atau titik sambung di peta.</p>
                    )}
                  </aside>
                </div>
                {trace.warnings.length > 0 && (
                  <details className="alert alert-warning core-trace-warnings">
                    <summary>
                      {trace.warnings.length} catatan jalur perlu diperiksa
                    </summary>
                    <ul className="small mb-0 mt-2">
                      {trace.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <details className="core-trace-section core-trace-disclosure">
                  <summary>
                    <span>Urutan sambungan</span>
                    <small className="text-body-secondary">{displayedConnections.length} hubungan</small>
                  </summary>
                  <label className="core-trace-toggle core-trace-list-toggle">
                    <input
                      checked={showAll}
                      className="form-check-input"
                      onChange={(event) => setShowAll(event.target.checked)}
                      type="checkbox"
                    />
                    Tampilkan sambungan lanjutan
                  </label>
                  {!displayedConnections.length && (
                    <p className="core-empty-state">
                      Belum ada sambungan core yang tercatat dari core ini.
                    </p>
                  )}
                  <div className="core-trace-list">
                    {displayedConnections.map(renderConnectionRow)}
                  </div>
                </details>
                <details className="core-trace-booking core-trace-disclosure">
                  <summary>
                    <span>Pemakaian core awal</span>
                    <small className="text-body-secondary">
                      {core?.allocations.length ?? 0} ruas
                      {core?.legacyBookings.length ? ` · ${core.legacyBookings.length} booking tanpa posisi` : ""}
                    </small>
                  </summary>
                  {core?.allocations.length ? (
                    <div className="table-responsive">
                      <table className="table table-sm align-middle small mb-0">
                        <thead><tr><th scope="col">Posisi dari ujung A</th><th scope="col">Status</th><th scope="col">Sumber</th></tr></thead>
                        <tbody>
                          {core.allocations.map(allocation => (
                            <tr key={`${allocation.bookingId}:${allocation.startMeters}:${allocation.endMeters}`}>
                              <td className="text-nowrap">{formatMeter(allocation.startMeters)}–{formatMeter(allocation.endMeters)} m</td>
                              <td>{allocation.status === "Booked" ? "Dibooking" : "Terpakai"}</td>
                              <td className="text-break">{allocation.customer}{allocation.bookingId && ` · ${allocation.bookingId}`}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="small text-body-secondary mb-0">Belum ada pemakaian dengan posisi ruas yang tercatat.</p>
                  )}
                  {core?.legacyBookings.map(booking => (
                    <p className="small mt-2 mb-0 text-break" key={booking.bookingId}>
                      {booking.customer} · {booking.bookingId} · Posisi ruas belum tercatat
                    </p>
                  ))}
                </details>
              </>
            )}
          </>
        )}
        </>}
      </div>
      <div className="modal-actions">
        <button
          className="btn btn-outline-secondary"
          onClick={() => void requestClose()}
          type="button"
        >
          Tutup
        </button>
      </div>
    </ModalDialog>
  );
}
