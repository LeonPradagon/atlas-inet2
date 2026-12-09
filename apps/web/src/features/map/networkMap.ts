import type { SymbolLayerSpecification } from "maplibre-gl";
import type { Feature, Geometry } from "geojson";
import { type Map as MapLibreMap, Popup } from "maplibre-gl";
import { api, type NetworkAsset } from "../../lib/api";
import { kmzLegend } from "./kmzLegend";
import { assetDetailTitle } from "./assetDetailTitle";

export const networkDeviceIconSize: NonNullable<SymbolLayerSpecification["layout"]>["icon-size"] = [
  "case",
  ["all", ["has", "iconImageId"], ["!=", ["get", "iconImageId"], ""]],
  ["get", "legendIconScale"],
  ["all", ["has", "atlasIconId"], ["!=", ["get", "atlasIconId"], ""]],
  [
    "match",
    ["get", "iconCategory"],
    "POLE",
    0.62,
    "OLT",
    0.8,
    "ODC",
    0.8,
    "ODP",
    0.8,
    0.8,
  ],
  [
    "min",
    ["max", ["*", ["coalesce", ["get", "iconScale"], 1], 0.9], 0.9],
    1,
  ],
];

type MapAssetAppearance = Pick<NetworkAsset,
  "id" | "name" | "area" | "assetType" | "source" | "cableType" | "totalCores" |
  "usedCores" | "bookedCores" | "idleCores" | "geometry" | "attributes"
>;

type ImportedStyle = {
  lineColor?: string;
  lineOpacity?: number;
  lineWidth?: number;
  fillColor?: string;
  fillOpacity?: number;
  fillEnabled?: boolean;
  outlineEnabled?: boolean;
  labelColor?: string;
  labelOpacity?: number;
  labelScale?: number;
  iconColor?: string;
  iconOpacity?: number;
  iconScale?: number;
  iconHref?: string;
  iconAnchor?: "center" | "bottom" | "bottom-right";
  iconOffset?: [number, number];
};

function getIconCategory(folderPath: unknown, assetName: unknown) {
  const folders = String(folderPath ?? "")
    .split("/")
    .filter(Boolean)
    .reverse();
  const name = String(assetName ?? "");
  const categories: [string, RegExp][] = [
    ["OTB", /(^|[^A-Z0-9])OTB(?=$|[^A-Z0-9]|\d)/iu],
    ["OLT", /(^|[^A-Z0-9])OLT(?=$|[^A-Z0-9]|\d)/iu],
    ["ODP", /(^|[^A-Z0-9])ODP(?=$|[^A-Z0-9]|\d)/iu],
    ["ODC", /(^|[^A-Z0-9])ODC(?=$|[^A-Z0-9]|\d)/iu],
    ["FDT", /(^|[^A-Z0-9])FDT(?=$|[^A-Z0-9]|\d)/iu],
    ["POLE", /(^|[^A-Z0-9])(?:POLE|PL|T6|T7|T9|TL)(?=$|[^A-Z0-9]|\d)/iu],
    ["JC", /(^|[^A-Z0-9])(?:JC|CLOSURE|JOINT\s*CLOSURE)(?=$|[^A-Z0-9]|\d)/iu],
    ["OFP", /(^|[^A-Z0-9])OFP(?=$|[^A-Z0-9]|\d)/iu],
    ["POP", /(^|[^A-Z0-9])POP(?=$|[^A-Z0-9]|\d)/iu],
    ["ODF", /(^|[^A-Z0-9])ODF(?=$|[^A-Z0-9]|\d)/iu],
    ["SLACK", /(^|[^A-Z0-9])SLACK(?=$|[^A-Z0-9]|\d)/iu],
    ["HANDHOLE", /(^|[^A-Z0-9])(?:HH|HANDHOLE)(?=$|[^A-Z0-9]|\d)/iu],
    ["MANHOLE", /(^|[^A-Z0-9])(?:MH|MANHOLE)(?=$|[^A-Z0-9]|\d)/iu],
    ["TERMINAL BOX", /(^|[^A-Z0-9])(?:TB|TERMINAL\s*BOX)(?=$|[^A-Z0-9]|\d)/iu],
  ];
  for (const folder of folders) {
    const category = categories.find(([, pattern]) => pattern.test(folder));
    if (category) {
      return category[0];
    }
  }
  for (const [category, pattern] of categories) {
    if (pattern.test(name)) {
      return category;
    }
  }
  return "LAINNYA";
}

export function assetIconCategory(asset: Pick<MapAssetAppearance, "name" | "attributes">) {
  const assetKind = String(asset.attributes?.assetKind ?? "").toUpperCase();
  const categories: Record<string, string> = {
    JOINT_CLOSURE: "JC",
    HANDHOLE: "HANDHOLE",
    MANHOLE: "MANHOLE",
    OTB: "OTB",
  };
  if (
    [
      "OLT",
      "ODC",
      "ODP",
      "POLE",
      "FDT",
      "OFP",
      "POP",
      "ODF",
      "SLACK",
      "OTB",
      "MANHOLE",
    ].includes(assetKind)
  ) {
    return assetKind;
  }
  return (
    categories[assetKind] ??
    getIconCategory(
      asset.attributes?.folderPath,
      asset.attributes?.name ?? asset.name
    )
  );
}

const normalizeLegendAlias = (value: unknown) =>
  String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/gu, "");

type LegendRule = (typeof kmzLegend)[number];
const lineLegendAliases = new Map<string, LegendRule>();
const pointLegendAliases = new Map<string, LegendRule>();
const legendRulesByCategory = new Map<string, LegendRule[]>();
for (const rule of kmzLegend) {
  const aliases = rule.iconUrl ? pointLegendAliases : lineLegendAliases;
  for (const alias of rule.aliases) {
    const key = normalizeLegendAlias(alias);
    // Keep the first match, as with the ordered legend search.
    if (!aliases.has(key)) aliases.set(key, rule);
  }
  const categoryRules = legendRulesByCategory.get(rule.category);
  if (categoryRules) categoryRules.push(rule);
  else legendRulesByCategory.set(rule.category, [rule]);
}

export function legendStyle(asset: Pick<MapAssetAppearance, "name" | "attributes" | "assetType" | "totalCores">) {
  const isLine = asset.assetType === "segment";
  const aliases = isLine ? lineLegendAliases : pointLegendAliases;
  const folders = String(asset.attributes?.folderPath ?? "")
    .split("/")
    .map((folder) => folder.trim())
    .reverse();
  const metadata = [
    asset.attributes?.Spesifikasi,
    asset.attributes?.Splitter,
    asset.attributes?.["Tipe Perangkat"],
    asset.attributes?.assetKind,
  ];
  let rule: LegendRule | undefined;
  for (const value of [
    ...folders,
    ...metadata,
    asset.attributes?.name,
    asset.name,
  ]) {
    rule = aliases.get(normalizeLegendAlias(value));
    if (rule) {
      break;
    }
  }
  const text = [asset.name, ...folders, ...metadata].join(" ").toUpperCase();
  let category = assetIconCategory(asset);
  if (!rule) {
    if (
      asset.assetType === "segment" &&
      /BRENCH|BRANCH|PATCH.?CORD/u.test(text)
    ) {
      category = "BRANCH";
    } else if (asset.assetType === "segment" && /DROP/u.test(text)) {
      category = "DROP";
    } else if (
      asset.assetType === "segment" &&
      /HDPE|DUCT|TRENCHLESS/u.test(text)
    ) {
      category = "HDPE";
    } else if (
      asset.assetType === "segment" &&
      /BACKBONE|CABLE_BB/u.test(text)
    ) {
      category = "BACKBONE";
    } else if (
      asset.assetType === "segment" &&
      /FEEDER|CABLE_FDR/u.test(text)
    ) {
      category = "FEEDER";
    } else if (
      asset.assetType === "segment" &&
      /DISTRIB|CABLE_DST/u.test(text)
    ) {
      category = "DISTRIBUTION";
    }
    const capacity =
      asset.totalCores ||
      Number(
        text.match(
          /(?:^|[^0-9])(576|288|144|96|48|32|24|16|12|8|6|4|2|1)\s*(?:C(?:ORE)?S?|PORT)(?:$|[^A-Z])/iu
        )?.[1] ?? 0
      );
    const candidates = legendRulesByCategory.get(category) ?? [];
    rule =
      candidates.find(
        (entry) =>
          capacity > 0 &&
          (entry.cores?.includes(capacity) ||
            entry.name.match(/\d+/u)?.[0] === String(capacity))
      ) ?? (candidates.length === 1 ? candidates[0] : undefined);
  }
  return {
    category: rule?.category ?? category,
    color: rule?.color,
    opacity: rule?.opacity ?? 1,
    size: rule?.size ?? 1,
    labelSize: rule?.labelSize ?? 0,
    cableLineWidth: isLine ? rule?.size : undefined,
    iconUrl: rule?.iconUrl,
    termination: rule?.termination ?? "Bukan Terminasi",
  };
}

const localKmzIcons = new Set([
  "paddle/P.png",
  "pushpin/ylw-pushpin.png",
  "shapes/arrow.png",
  "shapes/cross-hairs.png",
  "shapes/donut.png",
  "shapes/forbidden.png",
  "shapes/homegardenbusiness.png",
  "shapes/info-i.png",
  "shapes/placemark_circle.png",
  "shapes/placemark_square.png",
  "shapes/shaded_dot.png",
  "shapes/square.png",
  "shapes/target.png",
  "shapes/triangle.png",
]);

function mapGeometryParts(geometry: Geometry): Geometry[] {
  return geometry.type === "GeometryCollection"
    ? geometry.geometries.flatMap(mapGeometryParts)
    : [geometry];
}

export const assetFeatures = (
  items: MapAssetAppearance[]
): Feature<Geometry, Record<string, unknown>>[] =>
  items
    .reduce<Feature<Geometry, Record<string, unknown>>[]>((features, item) => {
      if (item.geometry) {
        const style = item.attributes?.__kmlStyle as ImportedStyle | undefined;
        const legend = legendStyle(item);
        const iconCategory = legend.category;
        const iconHref = style?.iconHref ?? legend.iconUrl;
        const kmzIcon = iconHref?.match(
          /^atlas-kmz-icon:([a-f0-9]{64})$/iu
        )?.[1];
        const localIcon = iconHref?.match(
          /^https?:\/\/maps\.google\.com\/mapfiles\/kml\/(.+)$/iu
        )?.[1];
        const iconUrl = kmzIcon
          ? iconHref
          : localIcon && localKmzIcons.has(localIcon)
            ? `/kml-icons/${localIcon}`
            : iconHref?.replace(/^http:\/\//iu, "https://");
        const iconLegendColor: Record<string, string> = {
          POLE: "#e8c300",
          POP: "#e8b500",
          OLT: "#2864d7",
          OTB: "#00bcd4",
          ODC: "#f28c28",
          ODP: "#8b4513",
          JC: "#f28c28",
          SLACK: "#e53935",
          HANDHOLE: "#ffffff",
          MANHOLE: "#202124",
        };
        const googlePushpin = /\/pushpin\/ylw-pushpin\.png(?:$|[?#])/iu.test(
          style?.iconHref ?? ""
        );
        const lineDescription = `${item.name} ${item.cableType} ${String(item.attributes?.routeType ?? "")}`;
        const routeType =
          item.attributes?.routeType ??
          (/backbone/iu.test(lineDescription)
            ? "BACKBONE"
            : /feeder/iu.test(lineDescription)
              ? "FEEDER"
              : /distrib/iu.test(lineDescription)
                ? "DISTRIBUTION"
                : /drop/iu.test(lineDescription)
                  ? "DROP"
                  : undefined);
        const coreMatch = lineDescription.match(
          /(?:^|\D)(12|24|48|96|144|288)\s*(?:core|c)?\b/iu
        );
        const legendColor: Record<string, string> = {
          "12": "#8b4513",
          "24": "#f28c28",
          "48": "#2864d7",
          "96": "#e53935",
          "144": "#22a447",
          "288": "#202124",
        };
        const inferredLineColor = coreMatch
          ? legendColor[coreMatch[1]]
          : routeType === "DROP"
            ? "#8e44ad"
            : undefined;
        features.push({
          type: "Feature",
          id: item.id,
          properties: {
            id: item.id,
            name: item.name,
            area: item.area,
            ...Object.fromEntries(
              Object.entries(item.attributes ?? {}).filter(
                ([, value]) =>
                  value == null ||
                  ["string", "number", "boolean"].includes(typeof value)
              )
            ),
            source: item.source,
            assetType: item.assetType,
            totalCores: item.totalCores,
            usedCores: item.usedCores,
            bookedCores: item.bookedCores,
            idleCores: item.idleCores,
            imported: item.source !== "managed",
            geometryType: item.geometry.type,
            iconCategory,
            legendLabelSize:
              style?.labelScale ?? (style?.iconHref ? 1 : legend.labelSize),
            sourceLabel: assetDetailTitle(item),
            labelColor:
              style?.labelColor ??
              (item.source === "kml" ? "#ffffff" : "#17356f"),
            labelOpacity: style?.labelOpacity ?? 1,
            legendTermination: legend.termination,
            legendIconScale: style?.iconScale ?? legend.size,
            atlasIconId: [
              "OLT",
              "OTB",
              "ODC",
              "ODP",
              "POLE",
              "JC",
              "HANDHOLE",
              "MANHOLE",
              "FDT",
              "OFP",
              "POP",
              "ODF",
              "SLACK",
              "TERMINAL BOX",
            ].includes(iconCategory)
              ? `atlas-icon-${iconCategory.toLowerCase().replace(/\s+/gu, "-")}`
              : "",
            routeType,
            lineColor:
              style?.lineColor ??
              (legend.cableLineWidth ? legend.color : undefined) ??
              inferredLineColor ??
              String(
                item.attributes?.lineColor ??
                  (routeType === "FEEDER"
                    ? "#ff0000"
                    : routeType === "DISTRIBUTION"
                      ? "#a000ff"
                      : item.source === "kml"
                        ? "#ffffff"
                        : "#3454d1")
              ),
            lineOpacity: style?.lineOpacity ?? legend.opacity,
            lineWidth:
              style?.lineWidth ??
              legend.cableLineWidth ??
              (routeType === "BACKBONE"
                ? 5
                : routeType === "FEEDER"
                  ? 4
                  : routeType === "DISTRIBUTION"
                    ? 3
                    : routeType === "DROP"
                      ? 2
                      : item.source === "kml"
                        ? 1
                        : 3),
            fillColor:
              style?.fillColor ??
              legend.color ??
              (item.source === "kml" ? "#ffffff" : "#3454d1"),
            fillOpacity:
              style?.fillOpacity ?? (item.source === "kml" ? 1 : 0.25),
            fillEnabled: style?.fillEnabled ?? item.source === "kml",
            outlineEnabled:
              style?.outlineEnabled ??
              ((item.geometry.type !== "Polygon" &&
                item.geometry.type !== "MultiPolygon") ||
                item.source === "kml"),
            iconColor: style?.iconColor ?? legend.color ?? "#ffffff",
            markerColor:
              style?.iconColor ??
              (
                {
                  OLT: "#2864d7",
                  OTB: "#00bcd4",
                  ODC: "#f28c28",
                  ODP: "#8b4513",
                  POLE: "#e8c300",
                  JC: "#f28c28",
                  HANDHOLE: "#fff",
                  MANHOLE: "#202124",
                } as Record<string, string>
              )[iconCategory] ??
              "#3454d1",
            isManagedFtth: item.attributes?.source === "ftth-design",
            iconOpacity: style?.iconOpacity ?? 1,
            iconScale:
              style?.iconScale ?? (style?.iconHref ? 1 : legend.size),
            iconAnchor:
              style?.iconAnchor ?? (googlePushpin ? "bottom-right" : "center"),
            iconOffset:
              style?.iconOffset ?? (googlePushpin ? [12 / 32, 2 / 32] : [0, 0]),
            iconImageId: kmzIcon
              ? `kmz-${kmzIcon}-${(style?.iconColor ?? "#ffffff").slice(1)}`
              : iconUrl
                ? `kml-${hashIconReference(iconUrl)}-${(style?.iconColor ?? "#ffffff").slice(1)}`
                : "",
            iconHref: iconUrl ?? "",
            fallbackIconImageId: legend.iconUrl
              ? `legend-${hashIconReference(legend.iconUrl)}-${(legend.color ?? "#ffffff").slice(1)}`
              : "",
            fallbackIconHref:
              legend.iconUrl?.replace(
                "https://maps.google.com/mapfiles/kml/",
                "/kml-icons/"
              ) ?? "",
            fallbackIconTint: legend.color ?? "#ffffff",
            iconTint:
              style?.iconColor ??
              (style?.iconHref
                ? "#ffffff"
                : (legend.color ?? iconLegendColor[iconCategory] ?? "#ffffff")),
          },
          geometry: item.geometry,
        });
      }
      return features;
    }, [])
    .flatMap((feature) =>
      mapGeometryParts(feature.geometry).map((geometry) => ({
        ...feature,
        geometry,
        properties: { ...feature.properties, geometryType: geometry.type },
      }))
    );

export function addAtlasMapIcons(map: MapLibreMap) {
  const icons: Record<string, string> = {
    OLT: "#2864d7",
    OTB: "#00bcd4",
    ODC: "#f28c28",
    ODP: "#8b4513",
    POLE: "#e8c300",
    JC: "#f28c28",
    HANDHOLE: "#fff",
    MANHOLE: "#202124",
    FDT: "#e75b3c",
    OFP: "#178c80",
    POP: "#e8b500",
    ODF: "#684fc7",
    SLACK: "#e53935",
    "TERMINAL BOX": "#3280c8",
  };
  for (const [category, color] of Object.entries(icons)) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (!context) {
      continue;
    }
    context.scale(2, 2);
    if (category === "ODC") {
      context.fillStyle = color;
      context.strokeStyle = "#fff";
      context.lineWidth = 2;
      context.fillRect(6, 6, 20, 20);
      context.strokeRect(6, 6, 20, 20);
    } else if (category === "ODP") {
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(16, 4);
      context.lineTo(28, 27);
      context.lineTo(4, 27);
      context.closePath();
      context.fill();
      context.globalCompositeOperation = "destination-out";
      context.beginPath();
      context.arc(16, 19, 3.5, 0, 2 * Math.PI);
      context.fill();
      context.globalCompositeOperation = "source-over";
    } else if (category === "OLT") {
      context.fillStyle = "#fff";
      context.strokeStyle = "#d9a400";
      context.lineWidth = 1.5;
      context.beginPath();
      context.roundRect(5, 7, 22, 20, 2);
      context.fill();
      context.stroke();
      for (const y of [12, 18, 24]) {
        context.fillStyle = "#e8b500";
        context.fillRect(8, y - 1, 16, 3);
        context.fillStyle = "#fff";
        context.fillRect(10, y, 2, 1);
      }
    } else if (category === "POLE") {
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 2.5;
      context.beginPath();
      context.moveTo(16, 4);
      context.lineTo(16, 29);
      context.moveTo(8, 10);
      context.lineTo(24, 10);
      context.moveTo(10, 15);
      context.lineTo(22, 15);
      context.moveTo(13, 7);
      context.lineTo(13, 11);
      context.moveTo(19, 7);
      context.lineTo(19, 11);
      context.stroke();
      context.beginPath();
      context.moveTo(11, 29);
      context.lineTo(21, 29);
      context.stroke();
    } else if (category === "JC" || category === "HANDHOLE") {
      context.beginPath();
      context.roundRect(3, 5, 26, 22, 5);
      context.fill();
      context.stroke();
      context.fillStyle = "#fff";
      context.font = "bold 8px sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(category === "JC" ? "JC" : "HH", 16, 16);
    } else {
      context.beginPath();
      context.arc(16, 16, 14, 0, 2 * Math.PI);
      context.fill();
      context.stroke();
      context.fillStyle = "#fff";
      context.font = "bold 8px sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(
        category === "TERMINAL BOX" ? "TB" : category,
        16,
        17,
        26
      );
    }
    map.addImage(
      `atlas-icon-${category.toLowerCase().replace(/\s+/gu, "-")}`,
      context.getImageData(0, 0, 64, 64),
      { pixelRatio: 2 }
    );
  }
}

function hashIconReference(value: string) {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a XOR step
    hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: unsigned 32-bit result
  return (hash >>> 0).toString(16);
}

function tintKmlIcon(source: HTMLImageElement | ImageBitmap, color?: string) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) {
    return source;
  }
  context.drawImage(source, 0, 0);
  if (color && color.toLowerCase() !== "#ffffff") {
    context.globalCompositeOperation = "multiply";
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = "destination-in";
    context.drawImage(source, 0, 0);
  }
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

export function cableLengthMeters(geometry: Geometry | null): number | null {
  if (!geometry) {
    return null;
  }
  const lines: number[][][] = [];
  const collect = (item: Geometry) => {
    if (item.type === "LineString") {
      lines.push(item.coordinates as number[][]);
    } else if (item.type === "MultiLineString") {
      lines.push(...(item.coordinates as number[][][]));
    } else if (item.type === "GeometryCollection") {
      item.geometries.forEach(collect);
    }
  };
  collect(geometry);
  if (!lines.length) {
    return null;
  }
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  return lines.reduce(
    (total, line) =>
      total +
      line.slice(1).reduce((length, point, index) => {
        const [lon1, lat1] = line[index];
        const [lon2, lat2] = point;
        const dLat = radians(lat2 - lat1);
        const dLon = radians(lon2 - lon1);
        const a =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(radians(lat1)) *
            Math.cos(radians(lat2)) *
            Math.sin(dLon / 2) ** 2;
        return (
          length + 6_371_008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
        );
      }, 0),
    0
  );
}

export function addNetworkAssetHitLayers(map: MapLibreMap, sourceId: string) {
  map.addLayer({
    id: "asset-line-hit",
    type: "line",
    source: sourceId,
    filter: ["==", ["geometry-type"], "LineString"],
    paint: { "line-width": 18, "line-opacity": 0.01 },
  });
  map.addLayer({
    id: "asset-point-hit",
    type: "circle",
    source: sourceId,
    filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-radius": 16, "circle-opacity": 0.01 },
  });
}

export function addNetworkAssetLayers(
  map: MapLibreMap,
  sourceId: string,
  options: { idPrefix?: string; insertLinesBefore?: string } = {}
) {
  const prefix = options.idPrefix ?? "network-asset";
  const ids = {
    areas: `${prefix}-areas`,
    icons: `${prefix}-icons`,
    labels: `${prefix}-labels`,
    lines: `${prefix}-lines`,
  };
  const addLayer = <T extends Parameters<MapLibreMap["addLayer"]>[0]>(
    layer: T,
    beforeId?: string
  ) => {
    if (beforeId) {
      map.addLayer(layer, beforeId);
    } else {
      map.addLayer(layer);
    }
  };

  addLayer(
    {
      id: ids.areas,
      type: "fill",
      source: sourceId,
      filter: [
        "all",
        ["==", ["geometry-type"], "Polygon"],
        ["!=", ["get", "fillEnabled"], false],
      ],
      paint: {
        "fill-color": ["get", "fillColor"],
        "fill-opacity": ["get", "fillOpacity"],
      },
    },
    options.insertLinesBefore
  );
  addLayer(
    {
      id: ids.lines,
      type: "line",
      source: sourceId,
      filter: [
        "any",
        ["==", ["geometry-type"], "LineString"],
        [
          "all",
          ["==", ["geometry-type"], "Polygon"],
          ["!=", ["get", "outlineEnabled"], false],
        ],
      ],
      paint: {
        "line-color": ["get", "lineColor"],
        "line-width": ["get", "lineWidth"],
        "line-opacity": ["get", "lineOpacity"],
      },
    },
    options.insertLinesBefore
  );
  addLayer({
    id: ids.icons,
    type: "symbol",
    source: sourceId,
    filter: ["==", ["geometry-type"], "Point"],
    layout: {
      "icon-image": [
        "coalesce",
        ["image", ["get", "iconImageId"]],
        ["image", ["get", "fallbackIconImageId"]],
        ["image", ["get", "atlasIconId"]],
      ],
      "icon-size": ["get", "legendIconScale"],
      "icon-anchor": ["get", "iconAnchor"],
      "icon-offset": ["get", "iconOffset"],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
    paint: { "icon-opacity": ["get", "iconOpacity"] },
  });
  addLayer({
    id: ids.labels,
    type: "symbol",
    source: sourceId,
    filter: [
      "all",
      ["==", ["geometry-type"], "Point"],
      [">", ["get", "legendLabelSize"], 0],
    ],
    layout: {
      "text-field": ["get", "sourceLabel"],
      "text-size": ["*", ["get", "legendLabelSize"], 10],
      "text-offset": [0, 1.5],
      "text-padding": 8,
      "text-allow-overlap": false,
      "text-ignore-placement": false,
    },
    paint: {
      "text-color": ["get", "labelColor"],
      "text-opacity": ["get", "labelOpacity"],
      "text-halo-color": [
        "match",
        ["get", "labelColor"],
        "#ffffff",
        "#263238",
        "#ffffff",
      ],
      "text-halo-width": 1.5,
    },
  });
  return ids;
}

export function createNetworkAssetPopup() {
  return new Popup({
    maxWidth: "460px",
    closeButton: true,
    className: "analysis-asset-popup",
  });
}

export function findNetworkAssetAtPoint(
  map: MapLibreMap,
  point: { x: number; y: number },
  assetsById: ReadonlyMap<string, NetworkAsset>,
  layerIds: string[]
) {
  for (const layerId of layerIds) {
    const feature = map.queryRenderedFeatures([point.x, point.y], {
      layers: [layerId],
    })[0];
    const assetId = feature?.properties?.id;
    if (assetId != null) {
      const asset = assetsById.get(String(assetId));
      if (asset) {
        return asset;
      }
    }
  }
}

export function findNetworkAssetsAtPoint(
  map: MapLibreMap,
  point: { x: number; y: number },
  assetsById: ReadonlyMap<string, NetworkAsset>,
  iconLayerId: string
) {
  const features = map.queryRenderedFeatures([point.x, point.y], {
    layers: [iconLayerId],
  });
  const candidates = new Map<string, NetworkAsset & { geometry: GeoJSON.Point }>();
  for (const feature of features) {
    if (feature.geometry.type !== "Point") continue;
    const id = String(feature.properties?.id ?? feature.id ?? "");
    const asset = assetsById.get(id);
    if (id && asset?.geometry?.type === "Point") {
      candidates.set(id, { ...asset, geometry: asset.geometry });
    }
  }
  const sorted = [...candidates.values()].sort((a, b) => {
    const distance = (asset: NetworkAsset & { geometry: GeoJSON.Point }) => {
      const projected = map.project(asset.geometry.coordinates as [number, number]);
      return (projected.x - point.x) ** 2 + (projected.y - point.y) ** 2;
    };
    return distance(a) - distance(b);
  });
  const closest = sorted[0];
  if (!closest) return [];
  const projectedClosest = map.project(
    closest.geometry.coordinates as [number, number]
  );
  const overlapDistance =
    Math.hypot(projectedClosest.x - point.x, projectedClosest.y - point.y) + 6;
  return sorted.filter((asset) => {
    const projected = map.project(asset.geometry.coordinates as [number, number]);
    return Math.hypot(projected.x - point.x, projected.y - point.y) <= overlapDistance;
  });
}

export function createNetworkAssetChooserContent(
  assets: NetworkAsset[],
  onSelect: (asset: NetworkAsset) => void
) {
  const content = document.createElement("div");
  content.className = "analysis-asset-popup-body analysis-asset-chooser-content";
  const header = document.createElement("header");
  header.className = "map-asset-popup-header";
  const heading = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = "Pilih aset pada titik ini";
  const description = document.createElement("small");
  description.textContent = `${assets.length} aset bertumpuk di area klik.`;
  heading.append(title, description);
  header.append(heading);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "form-control form-control-sm map-asset-choice-search";
  search.placeholder = "Cari nama atau jenis aset";
  search.setAttribute("aria-label", "Cari aset di titik ini");
  const list = document.createElement("div");
  list.className = "map-asset-choice-list";
  const renderOptions = () => {
    const query = search.value.trim().toLocaleLowerCase("id-ID");
    const matching = assets.filter((asset) =>
      [asset.name, asset.area, assetIconCategory(asset)]
        .join(" ")
        .toLocaleLowerCase("id-ID")
        .includes(query)
    );
    list.replaceChildren();
    if (!matching.length) {
      const empty = document.createElement("p");
      empty.className = "map-asset-choice-empty";
      empty.textContent = "Tidak ada aset yang cocok dengan pencarian.";
      list.append(empty);
      return;
    }
    for (const asset of matching) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "map-asset-choice-option";
      option.setAttribute("aria-label", `Pilih ${assetIconCategory(asset)}, ${asset.name}`);
      const name = document.createElement("span");
      name.className = "map-asset-choice-name";
      name.textContent = asset.name;
      const category = document.createElement("small");
      category.textContent = `${assetIconCategory(asset)}${asset.area ? `, ${asset.area}` : ""}`;
      option.append(name, category);
      option.addEventListener("click", () => onSelect(asset));
      list.append(option);
    }
  };
  search.addEventListener("input", renderOptions);
  renderOptions();
  content.append(header, search, list);
  return content;
}

export function createNetworkAssetPopupContent(
  asset: NetworkAsset,
  options: {
    extraSummaryRows?: [string, string][];
    extraSectionTitle?: string;
    extraRows?: { label: string; value: unknown; className?: string }[];
  } = {}
) {
  const content = document.createElement("div");
  content.className = "analysis-asset-popup-body";
  const title = document.createElement("strong");
  title.textContent = assetDetailTitle(asset);
  content.append(title);

  const formatLength = (meters: number) =>
    meters >= 1000
      ? `${(meters / 1000).toLocaleString("id-ID", { maximumFractionDigits: 2 })} km (${meters.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m)`
      : `${meters.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m`;
  const cableLength = cableLengthMeters(asset.geometry);
  const summaryRows = [...(options.extraSummaryRows ?? [])];
  if (cableLength !== null) {
    summaryRows.unshift([
      "Panjang total kabel eksisting",
      formatLength(cableLength),
    ]);
  }
  if (summaryRows.length) {
    const summary = document.createElement("section");
    summary.className = "analysis-cable-length";
    summary.setAttribute("aria-label", "Panjang kabel");
    for (const [label, value] of summaryRows) {
      const row = document.createElement("div");
      const heading = document.createElement("small");
      const length = document.createElement("strong");
      heading.textContent = label;
      length.textContent = value;
      row.append(heading, length);
      summary.append(row);
    }
    const note = document.createElement("small");
    note.textContent =
      "Kabel eksisting dihitung dari geometri KMZ. Estimasi kabel baru mengikuti rute jalan dan belum termasuk cadangan/slack.";
    summary.append(note);
    content.append(summary);
  }

  const table = document.createElement("table");
  table.className = "table atlas-detail-table map-asset-popup-table";
  const body = document.createElement("tbody");
  const appendRow = (label: string, value: unknown, className = "") => {
    const row = document.createElement("tr");
    const heading = document.createElement("th");
    const cell = document.createElement("td");
    heading.scope = "row";
    heading.textContent = label;
    cell.className = `text-break ${className}`.trim();
    cell.textContent = String(value ?? "");
    row.append(heading, cell);
    body.append(row);
  };
  const saved = asset.attributes?.__kmlDetailFields;
  const rows: [string, unknown][] = Array.isArray(saved)
    ? saved.filter(
        (row): row is [string, unknown] =>
          Array.isArray(row) && row.length === 2 && typeof row[0] === "string"
      )
    : Object.entries(asset.attributes ?? {}).filter(
        ([key]) => !key.startsWith("__") && key !== "name"
      );
  for (const [label, value] of rows) {
    appendRow(label, value);
  }
  if (options.extraSectionTitle) {
    const heading = document.createElement("tr");
    const cell = document.createElement("th");
    cell.colSpan = 2;
    cell.textContent = options.extraSectionTitle;
    heading.append(cell);
    body.append(heading);
  }
  for (const row of options.extraRows ?? []) {
    appendRow(row.label, row.value, row.className);
  }
  table.append(body);
  content.append(table);
  return content;
}

export function loadNetworkMapIcons(
  instance: MapLibreMap,
  features: Feature<Geometry, Record<string, unknown>>[],
  onComplete?: () => void
) {
  let active = true;
  const icons = new Map<string, { url: string; color: string }>();

  for (const feature of features) {
    const fallbackId = String(feature.properties?.fallbackIconImageId ?? "");
    const fallbackUrl = String(feature.properties?.fallbackIconHref ?? "");
    if (fallbackId && fallbackUrl) {
      icons.set(fallbackId, {
        url: fallbackUrl,
        color: String(feature.properties?.fallbackIconTint ?? "#ffffff"),
      });
    }
    const id = String(feature.properties?.iconImageId ?? "");
    const url = String(feature.properties?.iconHref ?? "");
    if (id && url) {
      icons.set(id, {
        url,
        color: String(feature.properties?.iconTint ?? "#ffffff"),
      });
    }
  }
  let remaining = [...icons.keys()].filter(
    (id) => !instance.hasImage(id)
  ).length;
  let completed = false;
  const complete = () => {
    if (completed) {
      return;
    }
    completed = true;
    onComplete?.();
  };
  const settle = () => {
    remaining -= 1;
    if (remaining === 0) {
      complete();
    }
  };
  if (remaining === 0) {
    complete();
  }
  const addLoadedIcon = (
    id: string,
    data: HTMLImageElement | ImageBitmap | ImageData,
    color: string
  ) => {
    if (!active || instance.hasImage(id)) {
      return;
    }
    let image: HTMLImageElement | ImageBitmap | ImageData = data;
    if (!(data instanceof ImageData)) {
      try {
        image = tintKmlIcon(data, color);
      } catch {
        /* use the original Google Earth icon if canvas tinting is blocked */
      }
    }
    instance.addImage(id, image, {
      pixelRatio: Math.max(0.5, Math.max(data.width, data.height) / 32),
    });
  };
  for (const [id, { url, color }] of icons) {
    if (instance.hasImage(id)) {
      continue;
    }
    if (url.startsWith("atlas-kmz-icon:")) {
      const iconId = url.slice("atlas-kmz-icon:".length);
      void api<{ mimeType: string; data: string }>(
        `/assets/kml-icons/${iconId}`
      )
        .then(async ({ mimeType, data }) => {
          const binary = Uint8Array.from(atob(data), (character) =>
            character.charCodeAt(0)
          );
          const image = await createImageBitmap(
            new Blob([binary], { type: mimeType })
          );
          addLoadedIcon(id, image, color);
        })
        .catch(() => undefined)
        .finally(settle);
    } else {
      void instance
        .loadImage(url)
        .then(({ data }) => addLoadedIcon(id, data, color))
        .catch(() => undefined)
        .finally(settle);
    }
  }

  return () => {
    active = false;
    complete();
  };
}
