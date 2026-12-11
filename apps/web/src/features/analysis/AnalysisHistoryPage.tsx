import { notify } from "../../components/Snackbar";
import { reloadWithNotice } from "../../components/Snackbar";
import { formatDistance } from "../../lib/format";
import { AnalysisSurveyStatus, SurveyBookingAction, useAnalysisSurveys } from "./SurveyBookingAction";
import { SubmitSurveyButton } from "./SubmitSurveyButton";
import { useQuery } from "@tanstack/react-query";
import ExcelJS from "exceljs";
import type { FeatureCollection, LineString, Point, Polygon } from "geojson";
import {
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Select, Spin, Tooltip } from "antd";
import { DataTable } from "../../components/DataTable";
import { DetailTable } from "../../components/DetailTable";
import { AntDisclosure } from "../../components/AntDisclosure";
import { PageHeader } from "../../components/PageHeader";
import { TablePagination } from "../../components/TablePagination";
import { api } from "../../lib/api";
import { confirmAction, showError } from "../../lib/dialogs";
import { segmentBookingDraft } from "../core-booking/analysisBookingDraft";
import { addAtlasMapIcons } from "../map/networkMap";
import { bulkJobStatusLabel } from "./bulkJobStatus";
import {
  NearestNetworkMap,
  resultForRoute,
  type NetworkSearchResult,
} from "./NearestNetworkMap";
import { NetworkCapacityDetail } from "./NetworkCapacityDetail";
import { TerminationDetail } from "./TerminationDetail";
import { ConnectionAnalysisResult, type ConnectionResult } from "./ConnectionAnalysisResult";

type HistoryItem = {
  id: string;
  analysisType: "ADDRESS" | "BULK" | "FTTH_DESIGN";
  title: string;
  status: string | null;
  itemCount: number;
  locationSummary?: string | null;
  networkName?: string | null;
  createdAt: string;
  bulkJobId?: string | null;
  jobStatus?: string | null;
  processedRows?: number | null;
  succeededRows?: number | null;
  failedRows?: number | null;
};
type HistoryPage = {
  items: HistoryItem[];
  total: number;
  page: number;
  pageSize: number;
};
type RelatedDraft = {
  id: string;
  title: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  createdAt: string;
};
type HistoryDetail = {
  id: string;
  analysisType: "ADDRESS" | "BULK" | "FTTH_DESIGN";
  title: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  createdAt: string;
  relatedDrafts?: RelatedDraft[];
  bulkJobId?: string | null;
  jobStatus?: string | null;
  totalRows?: number | null;
  processedRows?: number | null;
  succeededRows?: number | null;
  failedRows?: number | null;
};
type BulkRow = {
  row: number;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
  network?: { name?: string } | null;
  distanceMeters?: number | null;
  status: string;
  message?: string;
  result?: NetworkSearchResult | null;
};
type SavedMapPoint = {
  latitude: number;
  longitude: number;
  label: string;
  kind?: string;
};
type SavedMapRoute = { routeType: string; coordinates: [number, number][] };
type SavedMapRadius = {
  latitude: number;
  longitude: number;
  radiusMeters: number;
};
type DraftFeature = {
  kind: string;
  name: string;
  routeType?: string;
  designAnchor?: boolean;
  geometry:
    | { type: "Point"; coordinates: [number, number] }
    | { type: "LineString"; coordinates: [number, number][] };
};

function downloadWorkbook(workbook: ExcelJS.Workbook, name: string) {
  void workbook.xlsx.writeBuffer().then((buffer) => {
    const url = URL.createObjectURL(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function savedMapPoint(
  latitude: unknown,
  longitude: unknown,
  label: string,
  kind?: string
): SavedMapPoint | null {
  if (
    latitude == null ||
    longitude == null ||
    String(latitude).trim() === "" ||
    String(longitude).trim() === ""
  ) {
    return null;
  }
  const lat = Number(latitude);
  const lon = Number(longitude);
  return Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
    ? { latitude: lat, longitude: lon, label, kind }
    : null;
}

function draftRadius(
  features: {
    designAnchor?: boolean;
    geometry:
      | { type: "Point"; coordinates: number[] }
      | { type: "LineString"; coordinates: number[][] };
  }[]
): SavedMapRadius[] {
  const anchor =
    features.find(
      (feature) => feature.geometry.type === "Point" && feature.designAnchor
    ) ?? features.find((feature) => feature.geometry.type === "Point");
  if (!anchor || anchor.geometry.type !== "Point") {
    return [];
  }
  const [longitude, latitude] = anchor.geometry.coordinates;
  return [{ latitude, longitude, radiusMeters: 500 }];
}

function radiusRing({
  latitude,
  longitude,
  radiusMeters,
}: SavedMapRadius): [number, number][] {
  const angularDistance = radiusMeters / 6_371_008.8;
  const latitudeRadians = (latitude * Math.PI) / 180;
  const longitudeRadians = (longitude * Math.PI) / 180;
  const coordinates = Array.from({ length: 65 }, (_, index) => {
    const bearing = (index / 64) * 2 * Math.PI;
    const nextLatitude = Math.asin(
      Math.sin(latitudeRadians) * Math.cos(angularDistance) +
        Math.cos(latitudeRadians) *
          Math.sin(angularDistance) *
          Math.cos(bearing)
    );
    const nextLongitude =
      longitudeRadians +
      Math.atan2(
        Math.sin(bearing) *
          Math.sin(angularDistance) *
          Math.cos(latitudeRadians),
        Math.cos(angularDistance) -
          Math.sin(latitudeRadians) * Math.sin(nextLatitude)
      );
    return [
      (nextLongitude * 180) / Math.PI,
      (nextLatitude * 180) / Math.PI,
    ] as [number, number];
  });
  coordinates[64] = coordinates[0];
  return coordinates;
}

function SavedAnalysisMap({
  points,
  routes = [],
  radii = [],
}: {
  points: SavedMapPoint[];
  routes?: SavedMapRoute[];
  radii?: SavedMapRadius[];
}) {
  const container = useRef<HTMLDivElement>(null);
  const pointsKey = points
    .map(
      ({ longitude, latitude, label, kind }) =>
        `${longitude},${latitude},${label},${kind ?? ""}`
    )
    .join("|");
  const routesKey = routes
    .map(
      ({ routeType, coordinates }) =>
        `${routeType}:${coordinates.map(([longitude, latitude]) => `${longitude},${latitude}`).join(";")}`
    )
    .join("|");
  const radiiKey = radii
    .map(
      ({ longitude, latitude, radiusMeters }) =>
        `${longitude},${latitude},${radiusMeters}`
    )
    .join("|");

  // biome-ignore lint/correctness/useExhaustiveDependencies: content keys stand in for the array props so the map is rebuilt only when the data changes
  useEffect(() => {
    if (
      !(container.current && (points.length || routes.length || radii.length))
    ) {
      return;
    }
    setWorkerUrl(workerUrl);
    const coordinates = [
      ...points.map(
        ({ longitude, latitude }) => [longitude, latitude] as [number, number]
      ),
      ...routes.flatMap(
        ({ coordinates: routeCoordinates }) => routeCoordinates
      ),
      ...radii.flatMap(radiusRing),
    ];
    const map = new MapLibreMap({
      container: container.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: coordinates[0],
      zoom: 15,
    });
    map.addControl(new NavigationControl(), "top-right");
    map.on("load", () => {
      addAtlasMapIcons(map);
      if (radii.length) {
        const data: FeatureCollection<Polygon, { radiusMeters: number }> = {
          type: "FeatureCollection",
          features: radii.map((radius) => ({
            type: "Feature",
            properties: { radiusMeters: radius.radiusMeters },
            geometry: { type: "Polygon", coordinates: [radiusRing(radius)] },
          })),
        };
        map.addSource("saved-analysis-radii", { type: "geojson", data });
        map.addLayer({
          id: "saved-analysis-radius-fill",
          type: "fill",
          source: "saved-analysis-radii",
          paint: { "fill-color": "#3454d1", "fill-opacity": 0.12 },
        });
        map.addLayer({
          id: "saved-analysis-radius-line",
          type: "line",
          source: "saved-analysis-radii",
          paint: {
            "line-color": "#3454d1",
            "line-width": 2,
            "line-dasharray": [2, 2],
          },
        });
      }
      if (points.length) {
        const data: FeatureCollection<Point, { label: string; kind?: string }> =
          {
            type: "FeatureCollection",
            features: points.map((point) => ({
              type: "Feature",
              properties: { label: point.label, kind: point.kind ?? "" },
              geometry: {
                type: "Point",
                coordinates: [point.longitude, point.latitude],
              },
            })),
          };
        map.addSource("saved-analysis-points", { type: "geojson", data });
        map.addLayer({
          id: "saved-analysis-points",
          type: "circle",
          source: "saved-analysis-points",
          filter: [
            "!",
            ["in", ["get", "kind"], ["literal", ["OLT", "ODC", "ODP", "POLE"]]],
          ],
          paint: {
            "circle-radius": 8,
            "circle-color": "#405bd8",
            "circle-stroke-color": "#fff",
            "circle-stroke-width": 2,
          },
        });
      }
      if (routes.length) {
        const data: FeatureCollection<LineString, { routeType: string }> = {
          type: "FeatureCollection",
          features: routes.map((route) => ({
            type: "Feature",
            properties: { routeType: route.routeType },
            geometry: { type: "LineString", coordinates: route.coordinates },
          })),
        };
        map.addSource("saved-analysis-routes", { type: "geojson", data });
        map.addLayer({
          id: "saved-analysis-routes",
          type: "line",
          source: "saved-analysis-routes",
          paint: {
            "line-color": [
              "match",
              ["get", "routeType"],
              "FEEDER",
              "#ff0000",
              "#a000ff",
            ],
            "line-width": 4,
          },
        });
      }
      if (
        points.some((point) => ["OLT", "ODC", "ODP"].includes(point.kind ?? ""))
      ) {
        map.addLayer({
          id: "saved-analysis-ftth-assets",
          type: "symbol",
          source: "saved-analysis-points",
          filter: ["in", ["get", "kind"], ["literal", ["OLT", "ODC", "ODP"]]],
          layout: {
            "icon-image": [
              "concat",
              "atlas-icon-",
              ["downcase", ["get", "kind"]],
            ],
            "icon-size": 0.8,
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        });
      }
      if (points.some((point) => point.kind === "POLE")) {
        map.addLayer({
          id: "saved-analysis-ftth-poles",
          type: "symbol",
          source: "saved-analysis-points",
          filter: ["==", ["get", "kind"], "POLE"],
          layout: {
            "icon-image": "atlas-icon-pole",
            "icon-size": 0.62,
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        });
      }
      if (
        new Set(
          coordinates.map(([longitude, latitude]) => `${longitude},${latitude}`)
        ).size > 1
      ) {
        const bounds = coordinates.reduce(
          (value, coordinate) => value.extend(coordinate),
          new LngLatBounds()
        );
        map.fitBounds(bounds, { padding: 48, maxZoom: 14 });
      }
    });
    return () => map.remove();
    // Geometry keys keep the map stable across parent renders while rebuilding it when saved coordinates change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointsKey, routesKey, radiiKey]);

  return (
    <div
      aria-label="Peta lokasi dari hasil analisis tersimpan"
      className="overflow-hidden rounded border"
      ref={container}
      role="img"
      style={{ height: 360, width: "100%" }}
    />
  );
}

const dateTime = (value: string) =>
  new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));

function HoverActionButton({
  label,
  disabled,
  onClick,
  children,
  danger = false,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <Tooltip title={label}>
      <Button aria-label={label} danger={danger} disabled={disabled} onClick={onClick} size="small">
        {children}
      </Button>
    </Tooltip>
  );
}

function BulkHistoryDetail({
  detail,
  rows,
  mapPoints,
  mapRoutes,
  mapRadii,
  onOpenDraft,
}: {
  detail: HistoryDetail;
  rows: BulkRow[];
  mapPoints: SavedMapPoint[];
  mapRoutes: SavedMapRoute[];
  mapRadii: SavedMapRadius[];
  onOpenDraft: (id: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const drafts = detail.relatedDrafts ?? [];
  const rowCount = detail.totalRows ?? rows.length;
  useEffect(() => {
    if (page > pageCount) {
      setPage(pageCount);
    }
  }, [page, pageCount]);
  return (
    <>
      <Alert type="info" showIcon message={<>File: <b>{String(detail.input.fileName ?? detail.title)}</b>, {rowCount.toLocaleString("id-ID")} baris tersimpan.</>} />
      {drafts.length > 0 && (
        <section className="mb-3">
          <h4 className="h6 mb-2">Draft FTTH dari analisis ini</h4>
          <div className="d-flex flex-column gap-2">
            {drafts.map((draft) => {
              const sourceRow = Number(draft.input.sourceRow);
              const sourceAddress = rows.find(
                (row) => row.row === sourceRow
              )?.address;
              const features = Array.isArray(draft.result.features)
                ? (draft.result.features as DraftFeature[])
                : [];
              return (
                <div
                  className="d-flex align-items-center flex-wrap gap-3 rounded border p-3"
                  key={draft.id}
                >
                  <div className="flex-grow-1">
                    <b>
                      {sourceAddress
                        ? `Baris ${sourceRow}, ${sourceAddress}`
                        : draft.title}
                    </b>
                    <small className="d-block text-secondary">
                      {
                        features.filter(
                          (feature) => feature.geometry.type === "Point"
                        ).length
                      }{" "}
                      aset,{" "}
                      {
                        features.filter(
                          (feature) => feature.geometry.type === "LineString"
                        ).length
                      }{" "}
                      jalur kabel, {dateTime(draft.createdAt)}
                    </small>
                  </div>
                  <Button size="small" onClick={() => onOpenDraft(draft.id)}>
                    Buka detail draft
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {mapPoints.length > 0 && (
        <section className="mb-3">
          <h4 className="h6 mb-2">
            {drafts.length
              ? "Peta analisis dan draft FTTH tersimpan"
              : "Peta titik analisis tersimpan"}
          </h4>
          <SavedAnalysisMap
            points={mapPoints}
            radii={mapRadii}
            routes={mapRoutes}
          />
          {mapRadii.length > 0 && (
            <small className="text-secondary">
              Lingkaran biru menunjukkan radius desain 500 m dari titik awal
              setiap draft.
            </small>
          )}
        </section>
      )}
      <DataTable
        label="Hasil analisis massal tersimpan"
        rows={visibleRows}
        pagination={false}
        density="compact"
        rowKey={(row: BulkRow) => String(row.row)}
        columns={[
          { key: "row", header: "Baris", width: 70, render: (row: BulkRow) => row.row },
          { key: "address", header: "Alamat", rowHeader: true, render: (row: BulkRow) => row.address },
          { key: "coordinates", header: "Koordinat", width: 160, className: "font-monospace small", render: (row: BulkRow) => row.latitude != null && row.longitude != null ? `${row.latitude}, ${row.longitude}` : "—" },
          { key: "network", header: "Jaringan", render: (row: BulkRow) => row.network?.name ?? "—" },
          { key: "distance", header: "Jarak", width: 100, render: (row: BulkRow) => formatDistance(row.distanceMeters) },
          { key: "status", header: "Status dan aksi", width: 300, render: (row: BulkRow) => <>
            {row.status}
            <small className="d-block"><AnalysisSurveyStatus source={{ historyId: detail.id, rowNumber: row.row }} /></small>
            {row.status === "OK" && row.result && <BulkHistorySurveyActions historyId={detail.id} row={row} result={row.result} />}
            <small className="d-block text-secondary">{row.message}</small>
            <AntDisclosure title="Terminasi"><TerminationDetail data={row.result?.terminations} /></AntDisclosure>
          </> },
        ] as const}
      />
      <TablePagination
        label="baris"
        onPageChange={setPage}
        onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
        page={page}
        pageSize={pageSize}
        total={rows.length}
      />
      <AntDisclosure title="Lihat seluruh data file dan hasil">
        <pre className="bg-body-tertiary mt-2 rounded p-3 text-wrap">
          {JSON.stringify(
            { input: detail.input, result: detail.result },
            null,
            2
          )}
        </pre>
      </AntDisclosure>
    </>
  );
}

function BulkHistorySurveyActions({ historyId, row, result }: { historyId: string; row: BulkRow; result: NetworkSearchResult }) {
  const draft = segmentBookingDraft(row.address, result.network, result.terminationPlan?.sourceCable?.id,
    result.terminations?.points, result.terminationPlan?.cables);
  return (
    <>
      <SubmitSurveyButton compact historyId={historyId} rowNumber={row.row}
        latitude={row.latitude ?? undefined} longitude={row.longitude ?? undefined}
        plan={result.terminationPlan} planRequired={Boolean(result.terminationPlan)} requireProposal={!result.network} />
      {draft && <SurveyBookingAction draft={{ ...draft, source: { historyId, rowNumber: row.row } }} />}
    </>
  );
}

export function AnalysisHistoryPage() {
  const surveys = useAnalysisSurveys();
  const [type, setType] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [selectedId, setSelectedId] = useState("");
  const [selectedAddressRouteId, setSelectedAddressRouteId] =
    useState<"A" | "B">("A");
  const [busyId, setBusyId] = useState("");
  const detailPanelRef = useRef<HTMLDivElement>(null);

  const history = useQuery({
    queryKey: ["analysis-history", type, page, pageSize],
    queryFn: () =>
      api<HistoryPage>(
        `/analysis/history?page=${page}&pageSize=${pageSize}${type ? `&type=${type}` : ""}`
      ),
    placeholderData: (previous) => previous,
  });
  const detail = useQuery({
    queryKey: ["analysis-history", selectedId],
    queryFn: () => api<HistoryDetail>(`/analysis/history/${selectedId}`),
    enabled: Boolean(selectedId),
  });
  useEffect(() => {
    if (
      history.data &&
      page > Math.max(1, Math.ceil(history.data.total / history.data.pageSize))
    ) {
      setPage(
        Math.max(1, Math.ceil(history.data.total / history.data.pageSize))
      );
    }
  }, [history.data, page]);
  useEffect(() => {
    if (selectedId && !detail.isPending) {
      detailPanelRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [selectedId, detail.isPending]);
  const result = detail.data?.result ?? {};
  const addressResult =
    detail.data?.analysisType === "ADDRESS" && result.mode !== "connection"
      ? (result as unknown as NetworkSearchResult & { address?: string })
      : null;
  const selectedAddressResult = addressResult
    ? resultForRoute(addressResult, selectedAddressRouteId)
    : null;
  const addressBookingDraft = selectedAddressResult
    ? segmentBookingDraft(
        addressResult?.address ?? detail.data?.title ?? "Analisis alamat",
        selectedAddressResult.network,        selectedAddressResult.terminationPlan?.sourceCable?.id,
        selectedAddressResult.terminations?.points,
        selectedAddressResult.terminationPlan?.cables
      )
    : null;
  const rows = Array.isArray(result.rows) ? (result.rows as BulkRow[]) : [];
  const savedDraftFeatures = Array.isArray(result.features)
    ? (result.features as DraftFeature[])
    : [];
  const relatedDrafts = detail.data?.relatedDrafts ?? [];
  const relatedDraftFeatures = relatedDrafts.flatMap((draft) =>
    Array.isArray(draft.result.features)
      ? (draft.result.features as DraftFeature[])
      : []
  );
  const mapRadii =
    detail.data?.analysisType === "FTTH_DESIGN"
      ? draftRadius(savedDraftFeatures)
      : relatedDrafts.flatMap((draft) =>
          draftRadius(
            Array.isArray(draft.result.features)
              ? (draft.result.features as DraftFeature[])
              : []
          )
        );
  const mapPoints =
    detail.data?.analysisType === "ADDRESS"
      ? [
          ...[
            savedMapPoint(
              result.latitude,
              result.longitude,
              String(result.address ?? detail.data.title)
            ),
          ].filter((point): point is SavedMapPoint => point !== null),
          ...relatedDraftFeatures.flatMap((feature) =>
            feature.geometry.type === "Point"
              ? [
                  savedMapPoint(
                    feature.geometry.coordinates[1],
                    feature.geometry.coordinates[0],
                    `${feature.kind}, ${feature.name}`,
                    feature.kind
                  ),
                ].filter((point): point is SavedMapPoint => point !== null)
              : []
          ),
        ]
      : detail.data?.analysisType === "FTTH_DESIGN"
        ? savedDraftFeatures.flatMap((feature) =>
            feature.geometry.type === "Point"
              ? [
                  savedMapPoint(
                    feature.geometry.coordinates[1],
                    feature.geometry.coordinates[0],
                    `${feature.kind}, ${feature.name}`,
                    feature.kind
                  ),
                ].filter((point): point is SavedMapPoint => point !== null)
              : []
          )
        : [
            ...rows.flatMap((row) => {
              const point = savedMapPoint(
                row.latitude,
                row.longitude,
                row.address
              );
              return point ? [point] : [];
            }),
            ...relatedDraftFeatures.flatMap((feature) =>
              feature.geometry.type === "Point"
                ? [
                    savedMapPoint(
                      feature.geometry.coordinates[1],
                      feature.geometry.coordinates[0],
                      `${feature.kind}, ${feature.name}`,
                      feature.kind
                    ),
                  ].filter((point): point is SavedMapPoint => point !== null)
                : []
            ),
          ];
  const mapRoutes =
    detail.data?.analysisType === "FTTH_DESIGN"
      ? savedDraftFeatures.flatMap((feature) =>
          feature.geometry.type === "LineString"
            ? [
                {
                  routeType: feature.routeType ?? "DISTRIBUTION",
                  coordinates: feature.geometry.coordinates,
                },
              ]
            : []
        )
      : relatedDraftFeatures.flatMap((feature) =>
          feature.geometry.type === "LineString"
            ? [
                {
                  routeType: feature.routeType ?? "DISTRIBUTION",
                  coordinates: feature.geometry.coordinates,
                },
              ]
            : []
        );
  const exportHistory = async (item: HistoryItem) => {
    setBusyId(item.id);
    try {
      const saved = await api<HistoryDetail>(`/analysis/history/${item.id}`);
      const outerResult =
        saved.result && typeof saved.result === "object" ? saved.result : {};
      const historyResult =
        outerResult.result && typeof outerResult.result === "object"
          ? (outerResult.result as Record<string, unknown>)
          : outerResult;
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Hasil Analisis");
      sheet.addRow([
        "Alamat / Aset",
        "Latitude",
        "Longitude",
        "Nearest Network",
        "Estimasi Jarak (m)",
        "Status",
      ]);
      const resultData =
        historyResult.data && typeof historyResult.data === "object"
          ? (historyResult.data as Record<string, unknown>)
          : {};
      const bulkRows = Array.isArray(historyResult.rows)
        ? historyResult.rows
        : Array.isArray(resultData.rows)
          ? resultData.rows
          : Array.isArray(historyResult.results)
            ? historyResult.results
            : [];
      if (saved.analysisType === "BULK") {
        if (saved.bulkJobId) {
          for (
            let rowPage = 1;
            rowPage <= Math.ceil((saved.totalRows ?? item.itemCount) / 100);
            rowPage++
          ) {
            const resultPage = await api<{ rows: BulkRow[] }>(
              `/analysis/bulk/jobs/${saved.bulkJobId}/rows?page=${rowPage}&pageSize=100`
            );
            for (const row of resultPage.rows) {
              sheet.addRow([
                row.address ?? "",
                row.latitude ?? "",
                row.longitude ?? "",
                row.network?.name ?? "",
                row.distanceMeters ?? "",
                row.status ?? "",
              ]);
            }
          }
        } else {
          for (const value of bulkRows) {
            const row = value as BulkRow;
            sheet.addRow([
              row.address ?? "",
              row.latitude ?? "",
              row.longitude ?? "",
              row.network?.name ?? "",
              row.distanceMeters ?? "",
              row.status ?? "",
            ]);
          }
        }
      } else if (saved.analysisType === "ADDRESS") {
        const inputAddress = (saved.input as { address?: string } | undefined)
          ?.address;
        const coordinates = Array.isArray(historyResult.coordinates)
          ? (historyResult.coordinates as unknown[])
          : [];
        sheet.addRow([
          String(historyResult.address ?? inputAddress ?? saved.title),
          historyResult.latitude ?? coordinates[1] ?? "",
          historyResult.longitude ?? coordinates[0] ?? "",
          (historyResult.network as { name?: string } | null)?.name ?? "",
          historyResult.distanceMeters ?? "",
          String(historyResult.status ?? ""),
        ]);
      } else {
        const featureCollection =
          historyResult.features &&
          typeof historyResult.features === "object" &&
          !Array.isArray(historyResult.features)
            ? (historyResult.features as { features?: unknown[] })
            : null;
        const features = Array.isArray(historyResult.features)
          ? historyResult.features
          : (featureCollection?.features ?? []);
        for (const value of features) {
          const feature = value as DraftFeature & {
            properties?: { kind?: string; name?: string };
            geometry?: { type?: string; coordinates?: number[] };
          };
          const geometry = feature.geometry;
          if (
            geometry?.type === "Point" &&
            Array.isArray(geometry.coordinates) &&
            geometry.coordinates.length >= 2
          ) {
            const kind = feature.kind ?? feature.properties?.kind ?? "Aset";
            const name = feature.name ?? feature.properties?.name ?? "";
            sheet.addRow([
              `${kind}${name ? `, ${name}` : ""}`,
              geometry.coordinates[1],
              geometry.coordinates[0],
              "Tidak dihitung untuk draft FTTH",
              "Tidak dihitung untuk draft FTTH",
              "Draft FTTH",
            ]);
          }
        }
      }
      if (sheet.rowCount <= 1) {
        const keys = Object.keys(outerResult).join(", ") || "tidak ada";
        throw new Error(
          `Data lokasi tidak ditemukan di riwayat ini (jenis ${saved.analysisType}; field hasil: ${keys}). Buka detail untuk memastikan datanya tersimpan.`
        );
      }
      sheet.getRow(1).font = { bold: true };
      sheet.columns.forEach((column) => {
        column.width = Math.min(
          48,
          Math.max(
            16,
            ...column.values!.map((value) => String(value ?? "").length + 2)
          )
        );
      });
      sheet.views = [
        { state: "frozen", ySplit: 1, topLeftCell: "A2", activeCell: "A2" },
      ];
      downloadWorkbook(
        workbook,
        `ATLAS-${item.analysisType.toLowerCase()}-${item.id.slice(0, 8)}.xlsx`
      );
    } catch (error) {
      await showError(
        error instanceof Error ? error.message : "Data riwayat gagal diekspor."
      );
    } finally {
      setBusyId("");
    }
  };
  const deleteHistory = async (item: HistoryItem) => {
    if (!(await confirmAction(`Hapus riwayat “${item.title}”?`))) {
      return;
    }
    setBusyId(item.id);
    try {
      await api(`/analysis/history/${item.id}`, { method: "DELETE" });
      if (selectedId === item.id) {
        setSelectedId("");
      }
      notify("Riwayat analisis berhasil dihapus.");
      await history.refetch();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Riwayat gagal dihapus.", "error");
    } finally {
      setBusyId("");
    }
  };

  return (
    <>
      <PageHeader
        subtitle="Hasil analisis alamat, massal, dan draft FTTH tersimpan di database dan dapat dibuka kembali."
        title="Riwayat Analisis"
      />
      <Card
        className="panel-card"
        title={<div>
            <h3>Semua analisis</h3>
            <p>Riwayat milik akun Anda, terbaru ditampilkan lebih dulu.</p>
          </div>}
        extra={<div className="history-filter-actions">
            <Select
              aria-label="Filter jenis analisis"
              className="history-type-filter"
              onChange={(value) => {
                setType(value);
                setPage(1);
                setSelectedId("");
              }}
              value={type}
              options={[
                { value: "", label: "Semua jenis" },
                { value: "ADDRESS", label: "Analisis alamat" },
                { value: "BULK", label: "Analisis massal" },
                { value: "FTTH_DESIGN", label: "Draft FTTH" },
              ]}
            />
            <Button
              disabled={history.isFetching}
              onClick={() => void reloadWithNotice(history.refetch, "Riwayat analisis berhasil dimuat ulang.")}
            >
              <span aria-hidden="true" className="atlas-secondary-action-icon">
                <i className={`bi bi-arrow-clockwise${history.isFetching ? " spin" : ""}`} />
              </span>
              {history.isFetching ? "Memuat..." : "Muat ulang"}
            </Button>
          </div>}
      >
        {history.isPending ? (
          <div className="py-5 text-center">
            <Spin /> <span className="ms-2">Memuat riwayat...</span>
          </div>
        ) : history.isError ? (
          <Alert showIcon type="error" message="Riwayat analisis tidak dapat dimuat." />
        ) : !history.data?.items.length && history.data.total === 0 ? (
          <div className="empty-result py-5">
            <div className="empty-illustration">
              <i className="bi bi-clock-history" />
            </div>
            <h3>Belum ada riwayat analisis</h3>
            <p>
              Setelah analisis alamat, massal, atau draft FTTH disimpan,
              hasilnya akan muncul di sini.
            </p>
          </div>
        ) : history.data?.items.length ? (
          <DataTable
            label="Riwayat analisis"
            pagination={false}
            rowKey={(item: HistoryItem) => item.id}
            rowClassName={(item: HistoryItem) => selectedId === item.id ? "ant-table-row-selected" : undefined}
            rows={history.data.items}
            columns={[
              { key: "created", header: "Waktu", width: 150, className: "text-nowrap", render: (item: HistoryItem) => dateTime(item.createdAt) },
              { key: "type", header: "Jenis", width: 145, render: (item: HistoryItem) => <span className="atlas-tag">{item.analysisType === "ADDRESS" ? `Analisis ${item.itemCount === 2 ? "2 titik" : "1 titik"}` : item.analysisType === "BULK" ? "Analisis massal" : "Draft FTTH"}</span> },
              { key: "title", header: "Alamat / file", rowHeader: true, render: (item: HistoryItem) => <div className="text-break">{item.title}{item.locationSummary && <small className="d-block text-secondary mt-1">{item.locationSummary}</small>}{item.networkName && <small className="d-block mt-1">{item.networkName}</small>}</div> },
              { key: "count", header: "Jumlah / progres", width: 150, render: (item: HistoryItem) => item.bulkJobId ? <>{item.processedRows ?? 0}/{item.itemCount}, {bulkJobStatusLabel(item.jobStatus)}</> : <>{item.itemCount} {item.analysisType === "ADDRESS" ? "lokasi" : item.analysisType === "BULK" ? "baris" : "aset"}</> },
              { key: "survey", header: "Status survei", width: 160, render: (item: HistoryItem) => item.analysisType === "ADDRESS" ? <AnalysisSurveyStatus source={{ historyId: item.id, rowNumber: 0 }} /> : item.analysisType === "BULK" ? (surveys.isSuccess ? `${surveys.data.filter((entry) => entry.history_id === item.id && entry.status === "VERIFIED").length} terverifikasi` : "Status belum tersedia") : "—" },
              { key: "actions", header: "Aksi", width: 205, className: "text-nowrap", render: (item: HistoryItem) => <div className="history-actions">
                {item.bulkJobId && <HoverActionButton label="Buka hasil dan progres pekerjaan analisis massal" onClick={() => { window.location.href = `/analisis-massal?jobId=${item.bulkJobId}`; }}><i aria-hidden="true" className="bi bi-box-arrow-up-right" /></HoverActionButton>}
                {item.analysisType === "ADDRESS" && <HoverActionButton label="Buka hasil analisis alamat" onClick={() => setSelectedId(item.id)}><i aria-hidden="true" className="bi bi-box-arrow-up-right" /></HoverActionButton>}
                <HoverActionButton disabled={busyId === item.id} label="Unduh hasil sebagai file Excel" onClick={() => void exportHistory(item)}><i aria-hidden="true" className="bi bi-file-earmark-excel" /></HoverActionButton>
                <HoverActionButton danger disabled={busyId === item.id} label="Hapus catatan riwayat ini" onClick={() => void deleteHistory(item)}><i aria-hidden="true" className="bi bi-trash" /></HoverActionButton>
                <HoverActionButton label={selectedId === item.id ? "Tutup panel detail" : "Lihat detail analisis"} onClick={() => setSelectedId(selectedId === item.id ? "" : item.id)}><i aria-hidden="true" className={`bi ${selectedId === item.id ? "bi-eye-slash" : "bi-eye"}`} /></HoverActionButton>
              </div> },
            ] as const}
          />
        ) : (
          <div className="text-secondary py-5 text-center">
            Menyesuaikan halaman riwayat...
          </div>
        )}
        {history.data && (
          <TablePagination
            busy={history.isFetching}
            label="riwayat"
            onPageChange={setPage}
          onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            page={page}
            pageSize={history.data.pageSize}
            total={history.data.total}
          />
        )}
      </Card>
      {selectedId && (
        <Card
          className="panel-card history-detail-card mt-4"
          ref={detailPanelRef}
          title={detail.data ? <div className="history-detail-title">
            <div className="history-detail-meta">
              <span>{detail.data.analysisType === "ADDRESS" ? "Analisis alamat" : detail.data.analysisType === "BULK" ? "Analisis massal" : "Draft FTTH"}</span>
              <time dateTime={detail.data.createdAt}>{dateTime(detail.data.createdAt)}</time>
            </div>
            <h2>{detail.data.title}</h2>
          </div> : "Detail analisis"}
          extra={<Button size="small" onClick={() => setSelectedId("")}>Tutup</Button>}
        >
          {detail.isPending ? (
            <div className="py-5 text-center"><Spin /> <span className="ms-2">Memuat detail...</span></div>
          ) : detail.isError || !detail.data ? (
            <Alert showIcon type="error" message="Detail riwayat tidak dapat dibuka." />
          ) : (
              <div className="card-body">
                {detail.data.analysisType === "ADDRESS" && result.mode === "connection" ? (
                  <ConnectionAnalysisResult key={detail.data.id} result={{ ...result, historyId: detail.data.id } as unknown as ConnectionResult} />
                ) : detail.data.analysisType === "ADDRESS" ? (
                  <>
                    <DetailTable
                      className="mb-3"
                      label="Ringkasan analisis alamat"
                      rows={[
                        {
                          label: "Status",
                          value: String(result.status ?? "—"),
                        },
                        {
                          label: "Koordinat",
                          value:
                            result.latitude != null && result.longitude != null
                              ? `${result.latitude}, ${result.longitude}`
                              : "—",
                          valueClassName: "font-monospace",
                        },
                        {
                          label: "Estimasi panjang kabel mengikuti jalan",
                          value:
                            formatDistance(result.distanceMeters as number | null),
                        },
                        {
                          label: "Jaringan terdekat",
                          value:
                            (result.network as { name?: string } | null)?.name ??
                            "—",
                        },
                      ]}
                    />
                    {relatedDrafts.length > 0 && (
                      <section className="mb-3">
                        <h4 className="h6">Draft FTTH tersimpan</h4>
                        {relatedDrafts.map((draft) => (
                          <div
                            className="d-flex align-items-center mb-2 flex-wrap gap-3 rounded border p-3"
                            key={draft.id}
                          >
                            <div className="flex-grow-1">
                              <b>{draft.title}</b>
                              <small className="d-block text-secondary">
                                {Number(draft.result.assetCount ?? 0)} aset,{" "}
                                {Number(draft.result.routeCount ?? 0)} jalur
                                kabel, {dateTime(draft.createdAt)}
                              </small>
                            </div>
                            <Button size="small" onClick={() => setSelectedId(draft.id)}>
                              Buka draft
                            </Button>
                          </div>
                        ))}
                      </section>
                    )}
                    {typeof result.latitude === "number" &&
                      typeof result.longitude === "number" && (
                        <TerminationDetail
                          data={
                            (result as unknown as NetworkSearchResult)
                              .terminations
                          }
                        />
                      )}
                    {Boolean(result.routeGeometry) &&
                      typeof result.latitude === "number" &&
                      typeof result.longitude === "number" && (
                        <div className="address-analysis-routes">
                          <NetworkCapacityDetail
                            capacity={
                              (result as unknown as NetworkSearchResult).network
                                ?.capacity
                            }
                          />
                          <NearestNetworkMap
                            bookingDraft={addressBookingDraft && { ...addressBookingDraft, source: { historyId: detail.data.id, rowNumber: 0 } }}
                            onSelectRoute={setSelectedAddressRouteId}
                            result={addressResult!}
                            selectedRouteId={selectedAddressRouteId}
                          />
                        </div>
                      )}{" "}
                    {addressResult && (
                      <SubmitSurveyButton key={detail.data.id} historyId={detail.data.id}
                        latitude={addressResult.latitude} longitude={addressResult.longitude}
                        plan={selectedAddressResult?.terminationPlan} planRequired={Boolean(selectedAddressResult?.terminationPlan)}
                        requireProposal={!selectedAddressResult?.network} />
                    )}
                    {addressBookingDraft && !result.routeGeometry && <SurveyBookingAction draft={{ ...addressBookingDraft, source: { historyId: detail.data.id, rowNumber: 0 } }} />}
                    {mapPoints.length > 0 && !result.routeGeometry && (
                      <section className="mb-3">
                        <h4 className="h6 mb-2">
                          Peta lokasi
                          {relatedDrafts.length
                            ? " dan draft FTTH tersimpan"
                            : " tersimpan"}
                        </h4>
                        <SavedAnalysisMap
                          points={mapPoints}
                          radii={mapRadii}
                          routes={mapRoutes}
                        />
                        {mapRadii.length > 0 && (
                          <small className="text-secondary">
                            Lingkaran biru menunjukkan radius desain 500 m dari
                            titik awal draft.
                          </small>
                        )}
                      </section>
                    )}
                    <AntDisclosure className="history-saved-data mt-3" title="Lihat semua data tersimpan">
                      <div className="history-saved-data-grid">
                        <section>
                          <h4 className="h6">Input analisis</h4>
                          <pre tabIndex={0} aria-label="Input analisis tersimpan">
                            {JSON.stringify(detail.data.input, null, 2)}
                          </pre>
                        </section>
                        <section>
                          <h4 className="h6">Hasil analisis</h4>
                          <pre tabIndex={0} aria-label="Hasil analisis tersimpan">
                            {JSON.stringify(result, null, 2)}
                          </pre>
                        </section>
                      </div>
                    </AntDisclosure>
                  </>
                ) : detail.data.analysisType === "BULK" ? (
                  <>
                    {detail.data.bulkJobId && (
                      <Alert type="info" showIcon message={<div className="d-flex align-items-center justify-content-between flex-wrap gap-2">
                        <span>
                          Status:{" "}
                          <b>{bulkJobStatusLabel(detail.data.jobStatus)}</b>,{" "}
                          {detail.data.processedRows ?? 0}/
                          {detail.data.totalRows ?? 0} diproses,{" "}
                          {detail.data.succeededRows ?? 0} berhasil,{" "}
                          {detail.data.failedRows ?? 0} perlu diperiksa.
                        </span>
                        <Button
                          onClick={() => {
                            window.location.href = `/analisis-massal?jobId=${detail.data.bulkJobId}`;
                          }}
                        >
                          <i aria-hidden="true" className="bi bi-folder2-open atlas-secondary-action-icon" />
                          Buka pekerjaan dan hasil
                        </Button>
                      </div>} />
                    )}
                    <BulkHistoryDetail
                      detail={detail.data}
                      mapPoints={mapPoints}
                      mapRadii={mapRadii}
                      mapRoutes={mapRoutes}
                      onOpenDraft={setSelectedId}
                      rows={rows}
                    />
                  </>
                ) : (
                  <>
                    <Alert type="info" showIcon message={<>Draft FTTH tersimpan:{" "}
                      <b>
                        {Number(result.assetCount ?? mapPoints.length)} aset
                      </b>,{" "}
                      <b>
                        {Number(result.routeCount ?? mapRoutes.length)} jalur
                        kabel
                      </b>
                      .</>} />
                    {(mapPoints.length > 0 || mapRoutes.length > 0) && (
                      <section className="mb-3">
                        <h4 className="h6 mb-2">Peta draft FTTH tersimpan</h4>
                        <SavedAnalysisMap
                          points={mapPoints}
                          radii={mapRadii}
                          routes={mapRoutes}
                        />
                        <small className="text-secondary">
                          Lingkaran biru menunjukkan radius desain 500 m dari
                          titik awal draft.
                        </small>
                      </section>
                    )}
                    <AntDisclosure title="Lihat semua data draft tersimpan">
                      <pre className="bg-body-tertiary mt-2 rounded p-3 text-wrap">
                        {JSON.stringify(
                          { input: detail.data.input, result },
                          null,
                          2
                        )}
                      </pre>
                    </AntDisclosure>
                  </>
                )}
              </div>
          )}
        </Card>
      )}
    </>
  );
}
