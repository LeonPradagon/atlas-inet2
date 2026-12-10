import type { Feature, FeatureCollection, LineString, MultiLineString } from "geojson";
import { Button, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  type GeoJSONSource,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { api, type NetworkAsset } from "../../lib/api";
import { addGlobeSources } from "../map/globeSources";
import { registerSatelliteTiles } from "../map/satelliteTiles";

const indonesiaBounds = "94,-12,142,7";
type OverviewCable = Pick<NetworkAsset, "id" | "name" | "assetType" | "cableType" | "geometry" | "attributes">;

const emptyCollection: FeatureCollection = { type: "FeatureCollection", features: [] };
const routeColors = {
  BACKBONE: "#f3f6ff",
  FEEDER: "#ff6b7a",
  DISTRIBUTION: "#48e18b",
  DROP: "#f5d34f",
  SUBMARINE: "#48d8f2",
  OTHER: "#b69cff",
} as const;

function routeType(asset: OverviewCable) {
  const text = `${asset.name} ${asset.cableType} ${String(asset.attributes?.routeType ?? "")}`;
  if (/SUBMARINE|SUBSEA|UNDERSEA/iu.test(text)) return "SUBMARINE";
  if (/BACKBONE|\bBB[-_ ]/iu.test(text)) return "BACKBONE";
  if (/FEEDER|\bFDR\b/iu.test(text)) return "FEEDER";
  if (/DISTRIB|\b(?:DST|DTB)[-_]/iu.test(text)) return "DISTRIBUTION";
  if (/DROP/iu.test(text)) return "DROP";
  return "OTHER";
}

function cableColor(asset: OverviewCable) {
  return routeColors[routeType(asset)];
}

export function DashboardNetworkMap({ company, province, installation }: { company: string; province: string; installation: string }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [satelliteEnabled, setSatelliteEnabled] = useState(true);
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setNearViewport(true);
      observer.disconnect();
    }, { rootMargin: "200px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const filters = new URLSearchParams({ company, province, installation });
  const assetsQuery = useQuery({
    queryKey: ["dashboard-map-assets", company, province, installation],
    enabled: nearViewport,
    queryFn: ({ signal }) =>
      api<OverviewCable[]>(
        `/assets/map?bbox=${indonesiaBounds}&zoom=5&view=overview&${filters}`,
        { signal }
      ),
    staleTime: 30_000,
    retry: 0,
  });
  const features = useMemo<Feature<LineString | MultiLineString>[]>(
    () =>
      (assetsQuery.data ?? []).flatMap((asset) =>
        asset.assetType === "segment" &&
        asset.geometry &&
        (asset.geometry.type === "LineString" || asset.geometry.type === "MultiLineString")
          ? [{
              type: "Feature",
              geometry: asset.geometry,
              properties: {
                id: asset.id,
                name: asset.name,
                cableType: asset.cableType,
                lineColor: cableColor(asset),
              },
            }]
          : []
      ),
    [assetsQuery.data]
  );

  useEffect(() => {
    if (!nearViewport || !container.current || map.current) return;
    setWorkerUrl(workerUrl);
    registerSatelliteTiles();
    const instance = new MapLibreMap({
      container: container.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [118, -2.5],
      zoom: 1.5,
      attributionControl: { compact: true },
    });
    map.current = instance;
    instance.addControl(new NavigationControl(), "top-right");
    instance.on("load", () => {
      instance.setProjection({ type: "globe" });
      addGlobeSources(instance);
      const firstLabelLayer = instance
        .getStyle()
        .layers?.find((layer) => layer.type === "symbol")?.id;
      instance.addLayer({
        id: "satellite-imagery",
        type: "raster",
        source: "satellite-imagery",
      }, firstLabelLayer);
      instance.addSource("dashboard-network", {
        type: "geojson",
        data: emptyCollection,
      });
      instance.addLayer({
        id: "dashboard-network-glow",
        type: "line",
        source: "dashboard-network",
        paint: {
          "line-color": ["get", "lineColor"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 2, 3, 8, 6],
          "line-opacity": 0.35,
          "line-blur": 2,
        },
      }, firstLabelLayer);
      instance.addLayer({
        id: "dashboard-network-lines",
        type: "line",
        source: "dashboard-network",
        filter: ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false],
        paint: {
          "line-color": ["get", "lineColor"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 2, 1, 8, 2.5],
          "line-opacity": 0.98,
        },
      }, firstLabelLayer);
      setMapReady(true);
    });
    const resizeObserver = new ResizeObserver(() => instance.resize());
    resizeObserver.observe(container.current);
    return () => {
      resizeObserver.disconnect();
      instance.remove();
      map.current = null;
      setMapReady(false);
    };
  }, [nearViewport]);

  useEffect(() => {
    const source = map.current?.getSource("dashboard-network") as GeoJSONSource | undefined;
    if (!mapReady || !source) return;
    const collection: FeatureCollection<LineString | MultiLineString> = {
      type: "FeatureCollection",
      features,
    };
    source.setData(collection);
    if (!features.length) return;
    const bounds = new LngLatBounds();
    const includeCoordinates = (coordinates: unknown) => {
      if (!Array.isArray(coordinates)) return;
      if (typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
        bounds.extend([coordinates[0], coordinates[1]]);
        return;
      }
      coordinates.forEach(includeCoordinates);
    };
    features.forEach((feature) => includeCoordinates(feature.geometry.coordinates));
    if (!bounds.isEmpty()) map.current?.fitBounds(bounds, { padding: 52, maxZoom: 9, duration: 1300 });
  }, [features, mapReady]);

  return (
    <div className="dashboard-network-map-wrap">
      <div aria-label="Peta jaringan fiber optik" className="dashboard-network-map" ref={container} />
      <Button
        aria-pressed={satelliteEnabled}
        className="atlas-choice dashboard-map-style-toggle"
        type={satelliteEnabled ? "primary" : "default"}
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
        htmlType="button"
      >
        <i aria-hidden="true" className="bi bi-layers me-1" />
        Satelit
      </Button>
      {nearViewport && assetsQuery.isPending && <div className="dashboard-map-message"><Spin size="small" /> Memuat jalur jaringan...</div>}
      {assetsQuery.isError && <div className="dashboard-map-message">Peta jaringan tidak dapat dimuat.</div>}
      {!assetsQuery.isPending && !assetsQuery.isError && !features.length && (
        <div className="dashboard-map-message">Belum ada jalur yang sesuai dengan pilihan ini.</div>
      )}
    </div>
  );
}
