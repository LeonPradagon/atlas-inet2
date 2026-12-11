import { createHash, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import ExcelJS from "exceljs";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { readKmzMancore } from "./kmz-mancore";
import { matchKmzDirectInput, type KmzDirectInputCandidate, kmzBackboneReference, matchKmzBackboneInput, type BackboneInputCandidate, type KmzOutputBranch, kmzFeederReference, matchKmzMancoreTopology, matchKmzBranchTap, matchKmzSplitterOutputs,
  type SplitterEvidenceCable, type SplitterInputCandidate } from "./kmz-mancore-topology";
import JSZip from "jszip";
import { Database } from "../database/database";
import { audit } from "../database/audit";
import { allocateWaiting } from "../booking/booking.service";
import { importMancoreUsage, mancoreUsageRows, readMancoreSections, resolveMancoreUsageRows } from "./mancore-usage";
import { matchesMancoreCore } from "../atlas/core-port";
import { readTubeConfig } from "../atlas/tube-inventory";
import { archiveImport, downloadImportArchive } from "./import-archive";

type KmlGeometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString"; coordinates: number[][] }
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "GeometryCollection"; geometries: KmlGeometry[] };

function importedCoreStatuses(attributes: Record<string, unknown>, total: number) {
  const table = attributes.__mancore as { rows: string[][]; statusColumn: number } | undefined;
  if (!table || !total || table.rows.length !== total) return null;
  const rows = mancoreUsageRows(attributes, "segment");
  if (rows.length !== total || rows.some((row) => !row.key ||
    !/^(idle|used)$/i.test(table.rows[row.index][table.statusColumn]?.trim() ?? ""))) return null;

  const config = readTubeConfig(attributes);
  const assigned = new Set<number>();
  const statuses = [];
  for (let number = 1; number <= total; number++) {
    const matches = rows.filter((row) => matchesMancoreCore(row, config, number));
    if (matches.length !== 1 || assigned.has(matches[0].index)) return null;
    assigned.add(matches[0].index);
    statuses.push(matches[0].status === "Used" ? "Used" : "Available");
  }
  return statuses;
}
type KmlStyle = {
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
type KmzIcon = { id: string; mimeType: string; content: Buffer };
type NetworkFeature = {
  id: string;
  name: string;
  assetType: "segment" | "asset";
  geometry: KmlGeometry;
  properties: Record<string, unknown>;
  style: KmlStyle;
  totalCores: number;
  fields?: Record<string, string | null>;
};

const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
});
const local = (key: string) =>
  key.includes(":") ? key.slice(key.lastIndexOf(":") + 1) : key;
const list = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const spreadsheetNamespace =
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function normalizeSpreadsheetXml(xml: string) {
  const root = xml.match(/<([A-Za-z_][\w.-]*):[A-Za-z_][\w.-]*\b[^>]*>/u);
  if (!root) {
    return xml;
  }
  const prefix = root[1].replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const namespaceDeclaration = new RegExp(
    `\\sxmlns:${prefix}=(['"])(.*?)\\1`
  ).exec(root[0]);
  if (namespaceDeclaration?.[2] !== spreadsheetNamespace) {
    return xml;
  }
  const normalized = xml.replace(
    new RegExp(`(<\\/?)(?:${prefix}):`, "gu"),
    "$1"
  );
  return normalized.replace(
    new RegExp(`\\sxmlns:${prefix}=(['"])${spreadsheetNamespace}\\1`),
    ` xmlns="${spreadsheetNamespace}"`
  );
}

async function prepareSpreadsheetForExcelJs(buffer: Buffer) {
  const archive = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const [path, entry] of Object.entries(archive.files)) {
    const worksheetRels =
      path.startsWith("xl/worksheets/_rels/") && path.endsWith(".xml.rels");
    if (
      entry.dir ||
      !path.startsWith("xl/") ||
      !(path.endsWith(".xml") || worksheetRels)
    ) {
      continue;
    }
    const xml = await entry.async("string");
    const normalized = path.endsWith(".xml")
      ? normalizeSpreadsheetXml(xml)
      : xml;
    // ponytail: ignore cell notes because import and analysis consume values only.
    const prepared = worksheetRels
      ? normalized.replace(
          /<(?:[\w.-]+:)?Relationship\b[^>]*\/>/gu,
          (relationship) =>
            /\bType\s*=\s*(["'])[^"']*\/comments\1/u.test(relationship)
              ? ""
              : relationship
        )
      : normalized;
    if (prepared !== xml) {
      archive.file(path, prepared);
      changed = true;
    }
  }
  return changed ? archive.generateAsync({ type: "nodebuffer" }) : buffer;
}

function descendants(value: unknown, tag: string): unknown[] {
  if (!value || typeof value !== "object") {
    return [];
  }
  const found: unknown[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (local(key) === tag) {
      found.push(...list(child));
    } else if (child && typeof child === "object") {
      found.push(...descendants(child, tag));
    }
  }
  return found;
}

function text(value: unknown, tag: string): string | undefined {
  const entry = descendants(value, tag)[0];
  if (typeof entry === "string") {
    return entry;
  }
  if (
    entry &&
    typeof entry === "object" &&
    typeof (entry as Record<string, unknown>)["#text"] === "string"
  ) {
    return String((entry as Record<string, unknown>)["#text"]);
  }
  return undefined;
}

function coordinates(value: unknown): number[][] {
  const points = String(value ?? "")
    .trim()
    .split(/\s+/u)
    .map((tuple) => tuple.split(",").map(Number));
  if (
    points.length < 1 ||
    points.some(
      ([lon, lat, ...altitude]) =>
        !(Number.isFinite(lon) && Number.isFinite(lat)) ||
        Math.abs(lon) > 180 ||
        Math.abs(lat) > 90 ||
        altitude.some((height) => !Number.isFinite(height))
    )
  ) {
    throw new BadRequestException({
      message: "KML berisi koordinat yang tidak valid.",
    });
  }
  return points;
}

function parseGeometry(node: unknown, tag: string): KmlGeometry {
  if (tag === "Point") {
    return {
      coordinates: coordinates(text(node, "coordinates"))[0],
      type: "Point",
    };
  }
  if (tag === "LineString") {
    const points = coordinates(text(node, "coordinates"));
    if (points.length < 2) {
      throw new BadRequestException({
        message: "Garis pada KML harus memiliki minimal dua titik.",
      });
    }
    return { coordinates: points, type: "LineString" };
  }
  const rings = descendants(node, "coordinates").map((value) =>
    coordinates(value)
  );
  if (!rings.length || rings.some((ring) => ring.length < 4)) {
    throw new BadRequestException({
      message: "Poligon pada KML memiliki ring yang tidak valid.",
    });
  }
  return { coordinates: rings, type: "Polygon" };
}

function geometries(node: unknown): KmlGeometry[] {
  if (!node || typeof node !== "object") {
    return [];
  }
  const output: KmlGeometry[] = [];
  for (const [key, child] of Object.entries(node)) {
    const tag = local(key);
    if (tag === "Point" || tag === "LineString" || tag === "Polygon") {
      for (const item of list(child)) {
        output.push(parseGeometry(item, tag));
      }
    } else if (child && typeof child === "object") {
      output.push(...geometries(child));
    }
  }
  return output;
}

function placemarks(
  node: unknown,
  folders: string[] = []
): { node: unknown; folders: string[] }[] {
  if (!node || typeof node !== "object") {
    return [];
  }
  const found: { node: unknown; folders: string[] }[] = [];
  for (const [key, child] of Object.entries(node)) {
    const tag = local(key);
    if (tag === "Placemark") {
      found.push(...list(child).map((item) => ({ folders, node: item })));
    } else if (child && typeof child === "object") {
      if (tag === "Folder") {
        for (const folder of list(child)) {
          const name = text(folder, "name")?.replace(/\s+/gu, " ").trim();
          found.push(
            ...placemarks(folder, name ? [...folders, name] : folders)
          );
        }
      } else {
        found.push(...placemarks(child, folders));
      }
    }
  }
  return found;
}

function kmlColor(
  value: string | undefined
): { color: string; opacity: number } | undefined {
  const match = value?.trim().match(/^[\da-f]{8}$/iu);
  if (!match) {
    return undefined;
  }
  const [alpha, blue, green, red] = [0, 2, 4, 6].map((index) =>
    Number.parseInt(match[0].slice(index, index + 2), 16)
  );
  return {
    color: `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`,
    opacity: alpha / 255,
  };
}

function featureFields(properties: Record<string, unknown>) {
  const value = (pattern: RegExp) => {
    const entry = Object.entries(properties).find(([key]) =>
      pattern.test(key)
    )?.[1];
    return entry === undefined ? "" : String(entry).trim();
  };
  const installationText = value(
    /installation|metode.?instalasi|metode.?pasang/iu
  ).toLowerCase();
  const sideText = value(
    /road.?side|sisi.?jalan|posisi.?kabel/iu
  ).toLowerCase();
  const heightText = value(/pole.?height|tinggi.?tiang/iu);
  const height = heightText.match(/(?:^|\D)(7|9)(?:\s?m(?:eter)?\b|$)/iu)?.[1];
  return {
    area: value(/^area$|wilayah|kota/iu),
    cableType: value(/cable.?type|tipe.?kabel|jenis.?kabel/iu),
    installation: /burial|underground|tanam|bawah.?tanah/u.test(
      installationText
    )
      ? "Burial"
      : /aerial|overhead|udara|tiang/u.test(installationText)
        ? "Aerial"
        : null,
    odc: value(/^odc$|odc.?name/iu),
    odp: value(/^odp$|odp.?name/iu),
    pole: value(/^pole$|nomor.?tiang|id.?tiang/iu),
    poleHeight: height ? `${height} m` : null,
    side: /kanan|right/u.test(sideText)
      ? "Kanan"
      : /kiri|left/u.test(sideText)
        ? "Kiri"
        : null,
  };
}

function validateGeoJsonGeometry(
  value: unknown
): value is { type: string; coordinates?: unknown; geometries?: unknown } {
  if (!value || typeof value !== "object") {
    return false;
  }
  const geometry = value as {
    type?: unknown;
    coordinates?: unknown;
    geometries?: unknown;
  };
  const position = (entry: unknown): entry is number[] =>
    Array.isArray(entry) &&
    entry.length >= 2 &&
    entry.every((part) => typeof part === "number" && Number.isFinite(part)) &&
    Math.abs(entry[0]) <= 180 &&
    Math.abs(entry[1]) <= 90;
  const line = (entry: unknown): entry is number[][] =>
    Array.isArray(entry) && entry.length >= 2 && entry.every(position);
  const ring = (entry: unknown): entry is number[][] =>
    Array.isArray(entry) &&
    entry.length >= 4 &&
    entry.every(position) &&
    JSON.stringify(entry[0]) === JSON.stringify(entry.at(-1));
  if (geometry.type === "GeometryCollection") {
    return (
      Array.isArray(geometry.geometries) &&
      geometry.geometries.length > 0 &&
      geometry.geometries.every(validateGeoJsonGeometry)
    );
  }
  if (geometry.type === "Point") {
    return position(geometry.coordinates);
  }
  if (geometry.type === "MultiPoint") {
    return (
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length > 0 &&
      geometry.coordinates.every(position)
    );
  }
  if (geometry.type === "LineString") {
    return line(geometry.coordinates);
  }
  if (geometry.type === "MultiLineString") {
    return (
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length > 0 &&
      geometry.coordinates.every(line)
    );
  }
  if (geometry.type === "Polygon") {
    return (
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length > 0 &&
      geometry.coordinates.every(ring)
    );
  }
  if (geometry.type === "MultiPolygon") {
    return (
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length > 0 &&
      geometry.coordinates.every(
        (polygon) =>
          Array.isArray(polygon) && polygon.length > 0 && polygon.every(ring)
      )
    );
  }
  return false;
}

function styleFrom(
  node: unknown,
  resolveIcon?: (href: string) => string | undefined
): KmlStyle {
  const style: KmlStyle = {};
  const line = descendants(node, "LineStyle")[0];
  const lineColor = kmlColor(text(line, "color"));
  if (lineColor) {
    style.lineColor = lineColor.color;
    style.lineOpacity = lineColor.opacity;
  }
  const lineWidth = Number(text(line, "width"));
  if (Number.isFinite(lineWidth) && lineWidth > 0) {
    style.lineWidth = lineWidth;
  }

  const fill = descendants(node, "PolyStyle")[0];
  const fillColor = kmlColor(text(fill, "color"));
  if (fillColor) {
    style.fillColor = fillColor.color;
    style.fillOpacity = fillColor.opacity;
  }
  const fillEnabled = text(fill, "fill");
  const outlineEnabled = text(fill, "outline");
  if (fillEnabled !== undefined) {
    style.fillEnabled = fillEnabled !== "0";
  }
  if (outlineEnabled !== undefined) {
    style.outlineEnabled = outlineEnabled !== "0";
  }

  const label = descendants(node, "LabelStyle")[0];
  const labelColor = kmlColor(text(label, "color"));
  if (labelColor) {
    style.labelColor = labelColor.color;
    style.labelOpacity = labelColor.opacity;
  }
  const labelScale = text(label, "scale");
  if (
    labelScale !== undefined &&
    Number.isFinite(Number(labelScale)) &&
    Number(labelScale) >= 0
  ) {
    style.labelScale = Number(labelScale);
  }
  const icon = descendants(node, "IconStyle")[0];
  const iconColor = kmlColor(text(icon, "color"));
  if (iconColor) {
    style.iconColor = iconColor.color;
    style.iconOpacity = iconColor.opacity;
  }
  const iconScale = Number(text(icon, "scale"));
  if (Number.isFinite(iconScale) && iconScale >= 0) {
    style.iconScale = iconScale;
  }
  const iconHref = text(icon, "href");
  if (iconHref) {
    style.iconHref = resolveIcon?.(iconHref) ?? iconHref;
  }
  const hotspot = descendants(icon, "hotSpot")[0];
  if (hotspot && typeof hotspot === "object") {
    const attrs = hotspot as Record<string, unknown>;
    const x = Number(attrs["@_x"]);
    const y = Number(attrs["@_y"]);
    const xUnits = String(attrs["@_xunits"] ?? "");
    const yUnits = String(attrs["@_yunits"] ?? "");
    if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      xUnits === "fraction" &&
      yUnits === "fraction"
    ) {
      if (x === 0.5 && y === 0) {
        style.iconAnchor = "bottom";
      }
    } else if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      xUnits === "pixels" &&
      yUnits === "pixels"
    ) {
      // ponytail: Standard Google Earth pushpins are 32px; use actual image dimensions for arbitrary pixel hotspots.
      style.iconAnchor = "bottom-right";
      style.iconOffset = [(32 - x) / 32, y / 32];
    }
  }
  return style;
}

function normalizeArchivePath(value: string) {
  const parts: string[] = [];
  for (const part of value.replace(/\\/gu, "/").split("/")) {
    if (!part || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/").toLocaleLowerCase("en-US");
}

function archiveIconMimeType(path: string) {
  const extension = path.toLowerCase().split(".").at(-1);
  return (
    {
      gif: "image/gif",
      jpeg: "image/jpeg",
      jpg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
    } as Record<string, string>
  )[extension ?? ""];
}

function relativeArchiveIconPath(kmlDirectory: string, href: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(href)) {
    return "";
  }
  let decoded = href.split(/[?#]/u, 1)[0];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    /* keep literal archive path */
  }
  return normalizeArchivePath(`${kmlDirectory}/${decoded}`);
}

export function parseKml(
  xml: string,
  file: string,
  resolveIcon?: (href: string) => string | undefined,
  reportMancore?: (result: { matched: number; issues: ReturnType<typeof readKmzMancore>["issues"] }) => void
): NetworkFeature[] {
  if (XMLValidator.validate(xml) !== true) {
    throw new BadRequestException({ message: "Isi KML tidak valid." });
  }
  const document = parser.parse(xml);
  const styles = new Map<string, KmlStyle>();
  for (const style of descendants(document, "Style")) {
    if (style && typeof style === "object") {
      const id = String((style as Record<string, unknown>)["@_id"] ?? "");
      if (id) {
        styles.set(`#${id}`, styleFrom(style, resolveIcon));
      }
    }
  }
  const styleMaps = new Map<string, string>();
  for (const styleMap of descendants(document, "StyleMap")) {
    if (!styleMap || typeof styleMap !== "object") {
      continue;
    }
    const id = String((styleMap as Record<string, unknown>)["@_id"] ?? "");
    const normal = descendants(styleMap, "Pair").find(
      (pair) => text(pair, "key") === "normal"
    );
    const reference = text(normal, "styleUrl");
    if (id && reference) {
      styleMaps.set(`#${id}`, reference);
    }
  }

  const features: NetworkFeature[] = [];
  const entries = placemarks(document);
  const metadata = entries.map(({ node, folders }) => {
    const values = new Map(descendants(node, "Data").flatMap(data => {
      if (!data || typeof data !== "object") return [];
      const name = String((data as Record<string, unknown>)["@_name"] ?? "");
      return [[name, text(data, "value")] as const];
    }));
    const balloon = descendants(node, "BalloonStyle")[0];
    return {
      id: String((node as Record<string, unknown>)["@_id"] ?? ""),
      assetId: values.get("ID_Aset") || values.get("ID Aset"),
      idle: values.get("Idle_Core") ?? values.get("Idle Core"),
      balloon: text(balloon, "text") ?? text(node, "description") ?? "",
      inMancoreFolder: folders.some(folder => folder.trim().toUpperCase() === "MANCORE"),
    };
  });
  const mancore = readKmzMancore(metadata);
  reportMancore?.({ matched: mancore.tables.size, issues: mancore.issues });
  for (const [index, entry] of entries.entries()) {
    if (mancore.details.has(metadata[index])) continue;
    const placemark = entry.node;
    const parts = geometries(placemark);
    if (!parts.length) {
      continue;
    }
    const geometry =
      parts.length === 1
        ? parts[0]
        : { geometries: parts, type: "GeometryCollection" as const };
    const properties: Record<string, unknown> = {};
    const detailFields: Array<[string, string]> = [];
    for (const key of ["name", "description", "styleUrl"]) {
      const value = text(placemark, key);
      if (value) {
        properties[key] = value;
      }
    }
    for (const data of descendants(placemark, "Data")) {
      if (!data || typeof data !== "object") {
        continue;
      }
      const key = String((data as Record<string, unknown>)["@_name"] ?? "");
      const value = text(data, "value");
      if (key && value !== undefined) {
        properties[key] = value;
        detailFields.push([text(data, "displayName") ?? key, value]);
      }
    }
    for (const data of descendants(placemark, "SimpleData")) {
      if (!data || typeof data !== "object") {
        continue;
      }
      const key = String((data as Record<string, unknown>)["@_name"] ?? "");
      const value =
        (data as Record<string, unknown>)["#text"] ??
        Object.values(data as Record<string, unknown>).find(
          (candidate) => typeof candidate === "string"
        );
      if (key && value !== undefined) {
        properties[key] = String(value);
        detailFields.push([key, String(value)]);
      }
    }

    if (detailFields.length) {
      properties.__kmlDetailFields = detailFields;
    }
    let styleUrl = String(properties.styleUrl ?? "");
    if (styleMaps.has(styleUrl)) {
      styleUrl = styleMaps.get(styleUrl)!;
    }
    const inlineStyle = descendants(placemark, "Style")[0];
    const style = {
      ...(styles.get(styleUrl) ?? {}),
      ...(inlineStyle ? styleFrom(inlineStyle, resolveIcon) : {}),
    };
    const rawName = String(properties.name ?? "")
      .replace(/\s+/gu, " ")
      .trim();
    const folderPath = entry.folders.slice(-2);
    const typeName = parts.some((part) => part.type === "LineString")
      ? "Segmen"
      : parts.some((part) => part.type === "Polygon")
        ? "Area"
        : "Aset";
    const label =
      rawName && !/^\d+$/u.test(rawName)
        ? rawName
        : `${typeName} ${rawName || index + 1}`;
    const name =
      [...folderPath, label].filter(Boolean).join(" · ") ||
      `${file} · Aset ${index + 1}`;
    const totalCores = Number(
      Object.entries(properties).find(([key]) =>
        /total.?cores|jumlah.?core/iu.test(key)
      )?.[1] ?? 0
    );
    const hasLine = parts.some(
      (part) =>
        part.type === "LineString" ||
        (part.type === "GeometryCollection" &&
          part.geometries.some((item) => item.type === "LineString"))
    );
    const mancoreTable = mancore.tables.get(metadata[index]);
    if (mancoreTable) {
      properties.__mancore = mancoreTable;
      properties.__mancoreSummary = { total: mancoreTable.total, idle: mancoreTable.idle };
    }
    features.push({
      assetType: hasLine ? "segment" : "asset",
      fields: featureFields(properties),
      geometry,
      id: randomUUID(),
      name,
      properties: {
        ...properties,
        __kmlStyle: style,
        folderPath: entry.folders.join(" / "),
      },
      style,
      totalCores:
        Number.isInteger(totalCores) && totalCores > 0 && totalCores <= 4096
          ? totalCores
          : 0,
    });
  }
  if (!features.length) {
    throw new BadRequestException({
      message: "Tidak ditemukan geometri yang didukung pada KML/KMZ.",
    });
  }
  return features;
}

function kmzFolderPaths(features: NetworkFeature[]) {
  const folders = new Set<string>();
  for (const feature of features) {
    const path = String(feature.properties.folderPath ?? "")
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);
    for (let index = 0; index < path.length; index += 1) {
      folders.add(path.slice(0, index + 1).join(" / "));
    }
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

const countFtthFolders = (features: NetworkFeature[]) =>
  kmzFolderPaths(features).filter((path) =>
    /ftth/iu.test(path.split(" / ")[path.split(" / ").length - 1] ?? "")
  ).length;

@Injectable()
export class NetworkImportService {
  constructor(@Inject(Database) private readonly db: Database) {}

  async getMancoreUsage(assetId: string) {
    const { rows: [asset] } = await this.db.query<{ attributes: Record<string, unknown>; asset_type: string }>(
      "SELECT attributes, asset_type FROM network_assets WHERE id=$1 AND source='kml'", [assetId]
    );
    if (!asset) throw new NotFoundException("Aset KMZ tidak ditemukan.");
    const entries = await resolveMancoreUsageRows(this.db, asset.attributes, asset.asset_type);
    const { rows } = await this.db.query<{
      core_key: string; initial_status: string; kmz_status: string; atlas_status: string;
    }>("SELECT * FROM mancore_usage WHERE core_key=ANY($1::text[])", [entries.flatMap(row => row.key ? [row.key] : [])]);
    const byKey = new Map(rows.map(row => [row.core_key, row]));
    const sections = await readMancoreSections(this.db, [...byKey.keys()]);
    const ftth = (asset.attributes.__mancore as { kind?: string } | undefined)?.kind === "ftth" && asset.asset_type === "segment";
    const { rows: notes } = ftth ? await this.db.query<{ number: number; remark: string }>(`
      SELECT core.core_number AS number, CASE
        WHEN e.closure_action='cut' THEN 'Core diputus · ' || node.name ||
          CASE e.route_physical_side WHEN 'toward_A' THEN ' · sisi A' WHEN 'toward_B' THEN ' · sisi B' ELSE '' END
        ELSE CASE e.side WHEN 'R' THEN 'Tap ke ' ELSE 'Tap dari ' END ||
          COALESCE(NULLIF(peer.attributes->>'ID_Aset',''),NULLIF(peer.attributes->>'ID Aset',''),peer.name) ||
          ' · Core ' || peer_core.core_number || ' · ' || node.name END AS remark
      FROM network_core_end_connections e JOIN network_cores core ON core.id=e.core_id
      JOIN network_assets node ON node.id=e.node_asset_id
      LEFT JOIN network_cores peer_core ON peer_core.id=e.peer_core_id
      LEFT JOIN network_assets peer ON peer.id=peer_core.asset_id
      WHERE core.asset_id=$1 AND e.closure_action IN ('tap','tap-cut','cut')
      ORDER BY e.id`, [assetId]) : { rows: [] };
    const config = readTubeConfig(asset.attributes);
    const importedMatches = asset.attributes.__mancoreMatches as Record<number,{ state: string; span?: string }> | undefined;
    const ftthTable = ftth ? asset.attributes.__mancore as { headers: string[]; rows: string[][] } : undefined;
    const odcColumn = ftthTable?.headers.findIndex(header => header.trim().toUpperCase() === "ODC ID") ?? -1;
    const targets = ftthTable?.rows.map(row => row[odcColumn]?.trim().toUpperCase()) ?? [];
    const targetIds = [...new Set(targets.filter(id => id && id !== "-"))];
    const { rows: locations } = targetIds.length ? await this.db.query<{ code: string; meters: number | null; coordinates: [number, number]; appearance: NonNullable<SplitterInputCandidate["odcAppearance"]> }>(`
      SELECT upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))) AS code,
        CASE WHEN ST_IsSimple(c.geometry) AND ST_DWithin(c.geometry::geography,n.geometry::geography,5)
          THEN round(ST_LineLocatePoint(c.geometry,n.geometry)*ST_Length(c.geometry::geography)) END AS meters,
        jsonb_build_array(ST_X(n.geometry), ST_Y(n.geometry)) AS coordinates,
        jsonb_build_object('name',n.name,'totalCores',n.total_cores,'attributes',
          n.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS appearance
      FROM network_assets c JOIN network_assets n
        ON n.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
      WHERE c.id=$1 AND GeometryType(c.geometry)='LINESTRING' AND GeometryType(n.geometry)='POINT'
        AND upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset')))=ANY($2::text[])`,
    [assetId,targetIds]) : { rows: [] };
    const uniqueTargets = targetIds.filter(id => locations.filter(location => location.code === id).length === 1);
    const { rows: outputCables } = uniqueTargets.length ? await this.db.query<SplitterEvidenceCable>(`
      SELECT upper(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset'))) AS code,
        upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))) AS odc,
        d.attributes->'__mancore' AS "table",
        ST_AsGeoJSON(d.geometry)::jsonb AS geometry,
        jsonb_build_object('name',d.name,'totalCores',d.total_cores,'attributes',
          d.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS appearance,
        CASE WHEN ST_IsSimple(d.geometry) AND measures.odc <> measures.tap AND
          (ST_DWithin(d.geometry::geography,ST_StartPoint(c.geometry)::geography,5) <>
           ST_DWithin(d.geometry::geography,ST_EndPoint(c.geometry)::geography,5))
          THEN ST_AsGeoJSON(ST_LineSubstring(d.geometry,LEAST(measures.odc,measures.tap),
            GREATEST(measures.odc,measures.tap)))::jsonb END AS "tapGeometry",
        ARRAY(SELECT jsonb_build_array(ST_X(endpoint.point),ST_Y(endpoint.point))
          FROM (VALUES (ST_StartPoint(c.geometry)),(ST_EndPoint(c.geometry))) AS endpoint(point)
          WHERE ST_DWithin(d.geometry::geography,endpoint.point::geography,5)) AS "tapEnds",
        ARRAY(SELECT jsonb_build_object('names',ARRAY[p.name,p.odp,p.attributes->>'Name Old',p.attributes->>'Name_Old',
          p.attributes->>'ID Aset',p.attributes->>'ID_Aset'],
          'coordinates',jsonb_build_array(ST_X(p.geometry),ST_Y(p.geometry)),
          'nearSelected',ST_DWithin(c.geometry::geography,p.geometry::geography,5),
          'nearCable',ST_DWithin(d.geometry::geography,p.geometry::geography,10),
          'appearance',jsonb_build_object('name',p.name,'totalCores',p.total_cores,'attributes',
            p.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges'))
          FROM network_assets p WHERE p.attributes->>'__atlasImportId'=d.attributes->>'__atlasImportId'
          AND GeometryType(p.geometry)='POINT'
          AND concat_ws(' ',p.name,p.odp,p.attributes->>'Perangkat',p.attributes->>'folderPath') ILIKE '%ODP%'
          AND lower(COALESCE(p.attributes->>'styleUrl','')) <> '#s_mancore_hidden') AS destinations
      FROM network_assets c
      JOIN network_assets n ON n.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId' AND GeometryType(n.geometry)='POINT'
      JOIN network_assets d ON d.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND d.asset_type='segment' AND d.attributes->'__mancore'->>'kind'='ftth'
      CROSS JOIN LATERAL (SELECT ST_LineLocatePoint(d.geometry,n.geometry) AS odc,
        ST_LineLocatePoint(d.geometry,CASE WHEN ST_DWithin(d.geometry::geography,ST_StartPoint(c.geometry)::geography,5)
          THEN ST_StartPoint(c.geometry) ELSE ST_EndPoint(c.geometry) END) AS tap
        WHERE GeometryType(d.geometry)='LINESTRING') measures
      WHERE c.id=$1 AND upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset')))=ANY($2::text[])
        AND GeometryType(d.geometry)='LINESTRING'
        AND ST_DWithin(d.geometry::geography,n.geometry::geography,5)
        AND (ST_DWithin(ST_StartPoint(d.geometry)::geography,n.geometry::geography,5) <>
             ST_DWithin(ST_EndPoint(d.geometry)::geography,n.geometry::geography,5))
        AND NULLIF(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset')),'') NOT IN ('-')`,
    [assetId,uniqueTargets]) : { rows: [] };
    const outputIds = [...new Set(outputCables.map(cable => cable.code))];
    const { rows: outputBranches } = outputIds.length ? await this.db.query<KmzOutputBranch>(`
      SELECT upper(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset'))) AS parent,
        upper(btrim(COALESCE(b.attributes->>'ID_Aset',b.attributes->>'ID Aset'))) AS code,
        COALESCE(b.attributes->>'Name_Old',b.attributes->>'Name Old',b.name) AS name,
        b.attributes->'__mancore' AS "table", ST_AsGeoJSON(b.geometry)::jsonb AS geometry,
        jsonb_build_object('name',b.name,'totalCores',b.total_cores,'attributes',
          b.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS appearance,
        ARRAY(SELECT jsonb_build_array(ST_X(endpoint.point),ST_Y(endpoint.point))
          FROM (VALUES (ST_StartPoint(b.geometry)),(ST_EndPoint(b.geometry))) AS endpoint(point)
          WHERE ST_DWithin(d.geometry::geography,endpoint.point::geography,5)) AS "tapEnds",
        ARRAY(SELECT jsonb_build_object(
          'names',ARRAY[p.name,p.odp,p.attributes->>'Name Old',p.attributes->>'Name_Old'],
          'coordinates',jsonb_build_array(ST_X(p.geometry),ST_Y(p.geometry)),
          'nearSelected',true,
          'appearance',jsonb_build_object('name',p.name,'totalCores',p.total_cores,'attributes',
            p.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges'))
          FROM network_assets p WHERE p.attributes->>'__atlasImportId'=b.attributes->>'__atlasImportId'
          AND GeometryType(p.geometry)='POINT'
          AND concat_ws(' ',p.name,p.odp,p.attributes->>'Perangkat',p.attributes->>'folderPath') ILIKE '%ODP%'
          AND lower(COALESCE(p.attributes->>'styleUrl','')) <> '#s_mancore_hidden'
          AND ST_DWithin(b.geometry::geography,p.geometry::geography,5)) AS destinations
      FROM network_assets c
      JOIN network_assets d ON d.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND GeometryType(d.geometry)='LINESTRING'
      JOIN network_assets b ON b.id<>d.id AND b.attributes->>'__atlasImportId'=d.attributes->>'__atlasImportId'
        AND GeometryType(b.geometry)='LINESTRING' AND b.attributes->'__mancore'->>'kind'='ftth'
      WHERE c.id=$1 AND upper(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset')))=ANY($2::text[])
        AND NULLIF(btrim(COALESCE(b.attributes->>'ID_Aset',b.attributes->>'ID Aset')),'') NOT IN ('-')
        AND (b.attributes->'__mancore'->'rows')::text ILIKE '%tap dari%'
    `, [assetId, outputIds]) : { rows: [] };
    const remarkColumn = ftthTable?.headers.findIndex(header => header.trim().toUpperCase() === "REMARK") ?? -1;
    const refs = ftthTable?.rows.flatMap(row => {
      const ref = kmzFeederReference(row[remarkColumn]?.trim().toUpperCase());
      return ref ? [ref] : [];
    }) ?? [];
    const { rows: inputCandidates } = refs.length && uniqueTargets.length ? await this.db.query<SplitterInputCandidate>(`
      SELECT j.attributes->>'ID_Aset' AS closure,
        COALESCE(j.attributes->>'Name_Old',j.attributes->>'Name Old',j.name) AS "closureName",
        d.attributes->>'ID_Aset' AS cable, COALESCE(d.attributes->>'Name_Old',d.attributes->>'Name Old',d.name) AS "cableName",
        upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))) AS odc,
        d.attributes->'__mancore' AS "feederTable", n.attributes->'__mancore' AS "odcTable",
        jsonb_build_array(ST_X(j.geometry),ST_Y(j.geometry)) AS "closureCoordinates",
        jsonb_build_array(ST_X(n.geometry),ST_Y(n.geometry)) AS "odcCoordinates",
        ST_AsGeoJSON(d.geometry)::jsonb AS "feederGeometry",
        jsonb_build_object('name',d.name,'totalCores',d.total_cores,'attributes',d.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS "feederAppearance",
        jsonb_build_object('name',j.name,'totalCores',j.total_cores,'attributes',j.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS "closureAppearance",
        jsonb_build_object('name',n.name,'totalCores',n.total_cores,'attributes',n.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS "odcAppearance",
        ST_Distance(c.geometry::geography,j.geometry::geography) AS "backboneGap",
        LEAST(ST_Distance(ST_StartPoint(c.geometry)::geography,j.geometry::geography),
          ST_Distance(ST_EndPoint(c.geometry)::geography,j.geometry::geography)) AS "backboneEndGap",
        LEAST(dist.ja,dist.jb) AS "feederGap", LEAST(dist.na,dist.nb) AS "odcGap"
      FROM network_assets c
      JOIN network_assets j ON j.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND GeometryType(j.geometry)='POINT'
        AND upper(btrim(COALESCE(j.attributes->>'Name_Old',j.attributes->>'Name Old',j.name)))=ANY($2::text[])
      JOIN network_assets n ON n.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND GeometryType(n.geometry)='POINT' AND n.attributes->'__mancore'->>'kind'='ftth'
        AND upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset')))=ANY($3::text[])
      JOIN network_assets d ON d.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND d.id<>c.id AND d.asset_type='segment' AND GeometryType(d.geometry)='LINESTRING'
        AND d.attributes->'__mancore'->>'kind'='ftth'
        AND upper(btrim(COALESCE(d.attributes->>'Name_Old',d.attributes->>'Name Old',d.name)))=ANY($4::text[])
      CROSS JOIN LATERAL (SELECT
        ST_Distance(ST_StartPoint(d.geometry)::geography,j.geometry::geography) AS ja,
        ST_Distance(ST_EndPoint(d.geometry)::geography,j.geometry::geography) AS jb,
        ST_Distance(ST_StartPoint(d.geometry)::geography,n.geometry::geography) AS na,
        ST_Distance(ST_EndPoint(d.geometry)::geography,n.geometry::geography) AS nb) dist
      WHERE c.id=$1 AND GeometryType(c.geometry)='LINESTRING'
        AND NULLIF(btrim(d.attributes->>'ID_Aset'),'') IS NOT NULL
        AND abs(dist.ja-dist.jb)>0.1 AND abs(dist.na-dist.nb)>0.1
        AND (dist.ja<dist.jb)<>(dist.na<dist.nb)`,
    [assetId,[...new Set(refs.map(ref=>ref.closure))],uniqueTargets,[...new Set(refs.map(ref=>ref.feeder))]]) : { rows: [] };
    const backboneNames = [...new Set(ftthTable?.rows.flatMap(row => {
      const name = kmzBackboneReference(row[remarkColumn]);
      return name ? [name] : [];
    }) ?? [])];
    const { rows: backboneCandidates } = backboneNames.length && uniqueTargets.length
      ? await this.db.query<BackboneInputCandidate>(`
        SELECT COALESCE(c.attributes->>'ID_Aset',c.attributes->>'ID Aset') AS source,
          COALESCE(d.attributes->>'Name_Old',d.attributes->>'Name Old',d.name) AS name,
          COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset') AS cable,
          upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))) AS odc,
          d.attributes->'__mancore' AS "table", n.attributes->'__mancore' AS "odcTable",
          ST_AsGeoJSON(ST_LineSubstring(d.geometry, LEAST(entry.measure, target.measure),
            GREATEST(entry.measure, target.measure)))::jsonb AS geometry,
          jsonb_build_object('name',d.name,'totalCores',d.total_cores,'attributes',
            d.attributes - '__mancore' - '__mancoreMatches' - '__mancoreImportedEdges') AS appearance,
          jsonb_build_array(ST_X(entry.point), ST_Y(entry.point)) AS entry,
          entry.gap, ST_Distance(d.geometry::geography,n.geometry::geography) AS "odcGap"
        FROM network_assets c
        JOIN network_assets d ON d.id<>c.id AND d.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
          AND GeometryType(d.geometry)='LINESTRING' AND d.attributes->'__mancore'->>'kind'='ftth'
        JOIN network_assets n ON n.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
          AND GeometryType(n.geometry)='POINT' AND n.attributes->'__mancore'->>'kind'='ftth'
        CROSS JOIN LATERAL (
          SELECT q.point, ST_Distance(d.geometry::geography,q.point::geography) AS gap,
            ST_LineLocatePoint(d.geometry,q.point) AS measure, count(*) OVER () AS candidates
          FROM (VALUES (ST_StartPoint(c.geometry)),(ST_EndPoint(c.geometry))) AS q(point)
          WHERE ST_DWithin(d.geometry::geography,q.point::geography,10)
        ) entry
        CROSS JOIN LATERAL (SELECT ST_LineLocatePoint(d.geometry,n.geometry) AS measure) target
        WHERE c.id=$1 AND GeometryType(c.geometry)='LINESTRING' AND ST_IsSimple(d.geometry)
          AND upper(btrim(COALESCE(d.attributes->>'Name_Old',d.attributes->>'Name Old',d.name)))=ANY($2::text[])
          AND upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset')))=ANY($3::text[])
          AND entry.candidates=1 AND entry.measure<>target.measure
          AND ST_DWithin(d.geometry::geography,n.geometry::geography,10)
      `, [assetId, backboneNames, uniqueTargets]) : { rows: [] };
    const { rows: directCandidates } = uniqueTargets.length ? await this.db.query<KmzDirectInputCandidate>(`
      SELECT upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))) AS odc,
        n.attributes->'__mancore' AS "odcTable",
        upper(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset'))) AS cable,
        COALESCE(d.attributes->>'Name_Old',d.attributes->>'Name Old',d.name) AS "cableName",
        d.attributes->'__mancore' AS "cableTable",
        ARRAY(SELECT jsonb_build_object('name',COALESCE(j.attributes->>'Name_Old',j.attributes->>'Name Old',j.name),
          'table',j.attributes->'__mancore')
          FROM network_assets j WHERE j.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
          AND GeometryType(j.geometry)='POINT' AND j.attributes->'__mancore'->>'kind'='ftth'
          AND (j.attributes->'__mancore'->'rows')::text ILIKE '%splice di%') AS closures,
        ST_Distance(d.geometry::geography,n.geometry::geography) AS "geometryGap",
        ST_AsGeoJSON(ST_ClosestPoint(d.geometry,n.geometry))::json->'coordinates' AS "tapCoordinates",
        LEAST(ST_Distance(ST_StartPoint(d.geometry)::geography,n.geometry::geography),
          ST_Distance(ST_EndPoint(d.geometry)::geography,n.geometry::geography)) AS "endGap"
      FROM network_assets c
      JOIN network_assets n ON n.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND GeometryType(n.geometry)='POINT' AND n.attributes->'__mancore'->>'kind'='ftth'
      JOIN network_assets d ON d.attributes->>'__atlasImportId'=c.attributes->>'__atlasImportId'
        AND GeometryType(d.geometry)='LINESTRING' AND d.attributes->'__mancore'->>'kind'='ftth'
      WHERE c.id=$1 AND upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset')))=ANY($2::text[])
        AND NULLIF(btrim(COALESCE(d.attributes->>'ID_Aset',d.attributes->>'ID Aset')),'') NOT IN ('-')
        AND ST_DWithin(d.geometry::geography,n.geometry::geography,10)
    `, [assetId, uniqueTargets]) : { rows: [] };
    return entries.flatMap(({ key, index, status, tube, core, span }) => {
      const saved = key ? byKey.get(key) : undefined;
      const resolvedSpan = span ?? importedMatches?.[index]?.span;
      const target = targets[index];
      const candidates = target && target !== "-" ? locations.filter(location => location.code === target) : [];
      const locationHint = resolvedSpan ? undefined
        : candidates.length > 1 ? `Ada beberapa aset untuk tujuan ODC ${target}`
        : candidates[0]?.meters != null ? `ODC ${target} dekat jalur pada ±${candidates[0].meters} m dari ujung A. Batas ruas belum tercatat.`
        : candidates.length === 1 ? `ODC ${target} ditemukan di KMZ. Jalur dari core ini ke ODC belum lengkap.`
        : target && target !== "-" ? `ODC ${target} tercatat di Mancore. Aset tujuan belum ditemukan di paket ini.`
        : undefined;
      const tap = ftthTable && matchKmzBranchTap(ftthTable, ftthTable.rows[index], outputCables,
        String(asset.attributes.Name_Old ?? asset.attributes["Name Old"] ?? ""));
      const parent = tap?.state === "matched" ? outputCables.find(cable => cable.code === tap.parent && cable.odc === target) : undefined;
      const parentRows = parent?.table.rows.filter(cells => {
        const fields = new Map(parent.table.headers.map((header, i) => [header.trim().toUpperCase(), cells[i]?.trim().toUpperCase()]));
        return fields.get("ODP 1") === (tap?.state === "matched" ? tap.odp : undefined) &&
          Number.parseInt(fields.get("TUBE") ?? "", 10) === (tap?.state === "matched" ? tap.parentTube : undefined) &&
          Number.parseInt(fields.get("CORE") ?? "", 10) === (tap?.state === "matched" ? tap.parentCore : undefined);
      }) ?? [];
      const sourceTable = parent && parentRows.length === 1 ? parent.table : ftthTable;
      const sourceRow = parent && parentRows.length === 1 ? parentRows[0] : ftthTable?.rows[index];
      const evidence = sourceTable && sourceRow && candidates.length === 1
        ? matchKmzSplitterOutputs(sourceTable, sourceRow, outputCables, inputCandidates,
          String(asset.attributes.Name_Old ?? asset.attributes["Name Old"] ?? ""), outputBranches,
          parent && parentRows.length === 1 ? parent.code
            : String(asset.attributes.ID_Aset ?? asset.attributes["ID Aset"] ?? "").trim().toUpperCase())
        : undefined;
      const backboneInput = evidence && ftthTable &&
        matchKmzBackboneInput(ftthTable, ftthTable.rows[index], backboneCandidates);
      const directInput = evidence && sourceTable && sourceRow &&
        matchKmzDirectInput(sourceTable, sourceRow, evidence.splitter, directCandidates);
      const row = {
        index,
        tapEvidence: tap?.state === "matched" && candidates.length === 1 ? {
          ...tap, odc: { code: target, coordinates: candidates[0].coordinates, appearance: candidates[0].appearance },
        } : tap,
        tube,
        core,
        span: resolvedSpan,
        locationHint: tap ? tap.state === "matched"
          ? tap.tap ? "Tap ke kabel distribusi cocok dari KMZ." : tap.positionAmbiguous
            ? "Pasangan core cocok. Ada beberapa kandidat posisi tap." : "Pasangan core cocok. Posisi tap belum pasti."
          : tap.state === "ambiguous" ? "Ada beberapa kandidat pasangan tap." : "Pasangan tap belum diketahui."
          : evidence?.input.state === "matched" ? "Jalur ke ODC lewat feeder cocok dari Mancore KMZ."
          : backboneInput?.state === "matched" ? "Jalur ke ODC lewat backbone induk cocok dari Mancore KMZ."
          : backboneInput?.state === "ambiguous" ? "Ada beberapa kandidat backbone induk dari KMZ."
          : importedMatches?.[index]?.state === "ambiguous" ? "Ada beberapa kandidat pasangan atau ruas dari KMZ." : locationHint,
        splitterEvidence: evidence ? {
          ...evidence,
          backboneInput,
          directInput,
          odcLocation: { coordinates: candidates[0].coordinates, appearance: candidates[0].appearance },
        } : undefined,
        remarks: notes.filter(note => matchesMancoreCore({ tube, core }, config, note.number)).map(note => note.remark),
        reviewRequired: !span && !importedMatches?.[index]?.span,
        canEdit: Boolean(key),
        initialStatus: saved?.initial_status ?? status,
        kmzStatus: saved?.kmz_status ?? status,
        atlasStatus: saved?.atlas_status ?? status,
      };
      const parts = sections.filter(part => part.core_key === key);
      return parts.length ? parts.map(part => ({ ...row, span: part.span_label, section: part.usage_key, locationHint: undefined,
        startMeters: part.start_m, endMeters: part.end_m,
        reviewRequired: false, atlasStatus: part.atlas_status, disconnected: part.disconnected })) : [row];
    });
  }

  async setMancoreUsage(assetId: string, index: number, status: unknown, expectedStatus: unknown, actorId: string, section?: unknown) {
    if (!Number.isInteger(index) || index < 0 || (status !== "Used" && status !== "Idle") ||
      (section !== undefined && (typeof section !== "string" || section.length > 1024))) {
      throw new BadRequestException("Baris dan status Mancore tidak valid.");
    }
    await this.db.transaction(async client => {
      const { rows: [asset] } = await client.query<{ attributes: Record<string, unknown>; asset_type: string }>(
        "SELECT attributes, asset_type FROM network_assets WHERE id=$1 AND source='kml' FOR SHARE", [assetId]
      );
      if (!asset) throw new NotFoundException("Aset KMZ tidak ditemukan.");
      const entry = (await resolveMancoreUsageRows(client, asset.attributes, asset.asset_type))[index];
      if (!entry?.key) throw new ConflictException("Identitas core atau ruas perlu ditinjau.");
      await client.query(
        `INSERT INTO mancore_usage(core_key,initial_status,kmz_status,atlas_status)
         VALUES($1,$2,$2,$2) ON CONFLICT(core_key) DO NOTHING`, [entry.key, entry.status]
      );
      await client.query("SELECT core_key FROM mancore_usage WHERE core_key=$1 FOR UPDATE", [entry.key]);
      const sections = await readMancoreSections(client, [entry.key]);
      const selected = sections.find(part => part.usage_key === section);
      if (!selected && (section !== undefined || sections.length)) throw new ConflictException("Pilih ruas terbaru sebelum mencatat pemakaian.");
      const key = selected?.usage_key ?? entry.key;
      const { rows: [current] } = await client.query<{ atlas_status: string }>(
        "SELECT atlas_status FROM mancore_usage WHERE core_key=$1 FOR UPDATE", [key]
      );
      if (current.atlas_status !== expectedStatus) throw new ConflictException("Status Mancore sudah berubah. Muat ulang sebelum menyimpan.");
      if (current.atlas_status === status) return;
      await client.query("UPDATE mancore_usage SET atlas_status=$2 WHERE core_key=$1", [key, status]);
      await audit(client, actorId, "MANCORE_USAGE_CHANGED", "MANCORE", assetId, {
        coreKey: key, previous: current.atlas_status, status,
      });
      if (status === "Idle" && asset.asset_type === "segment") {
        await allocateWaiting(client, assetId, actorId);
      }
    });
    return this.getMancoreUsage(assetId);
  }

  async listImportHistory() {
    const { rows } = await this.db.query(`SELECT l.entity_id AS id,
      COALESCE(l.details->>'fileName', 'Paket jaringan') AS name,
      COALESCE((l.details->>'importedCount')::int, 0) AS "importedCount",
      COALESCE((l.details->>'segmentCount')::int, 0) AS "segmentCount",
      COALESCE(l.details->'folderPaths', '[]'::jsonb) AS "folderPaths",
      (l.details->>'archiveKey' IS NOT NULL) AS "hasOriginal",
      l.created_at AS "createdAt", u.name AS "actorName", u.email AS "actorEmail"
      FROM audit_logs l LEFT JOIN "user" u ON u.id=l.actor_id
      WHERE l.action='NETWORK_IMPORTED' AND l.entity_type='NETWORK_IMPORT'
        AND l.entity_id IS NOT NULL
      ORDER BY l.created_at DESC, l.id DESC LIMIT 50`);
    return rows;
  }

  async downloadOriginal(id: string) {
    const { rows: [entry] } = await this.db.query<{ fileName: string; archiveKey: string }>(
      `SELECT details->>'fileName' AS "fileName", details->>'archiveKey' AS "archiveKey"
      FROM audit_logs WHERE action='NETWORK_IMPORTED' AND entity_type='NETWORK_IMPORT'
        AND entity_id=$1 AND details->>'archiveKey' IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`, [id]
    );
    if (!entry) throw new NotFoundException("Arsip file asli tidak tersedia.");
    return downloadImportArchive(entry.archiveKey, entry.fileName || "file-impor");
  }

  async importNetwork(
    file: { originalname: string; buffer: Buffer },
    replaceExistingKml = false,
    actorId?: string
  ) {
    if (!(file && /\.(kml|kmz)$/iu.test(file.originalname))) {
      throw new BadRequestException({ message: "Pilih file KML atau KMZ." });
    }
    if (file.buffer.length > 50 * 1024 * 1024) {
      throw new BadRequestException({ message: "Ukuran file maksimal 50 MB." });
    }
    let xml: string;
    const kmzIcons = new Map<string, KmzIcon>();
    let resolveKmzIcon: ((href: string) => string | undefined) | undefined;
    if (/\.kmz$/iu.test(file.originalname)) {
      try {
        const archive = await JSZip.loadAsync(file.buffer);
        const expandedBytes = Object.values(archive.files).reduce(
          (total, item) =>
            total +
            ((item as typeof item & { _data?: { uncompressedSize?: number } })
              ._data?.uncompressedSize ?? 0),
          0
        );
        if (expandedBytes > 100 * 1024 * 1024) {
          throw new BadRequestException({
            message: "Isi arsip KMZ melebihi batas ekstraksi 100 MB.",
          });
        }
        const entry = Object.values(archive.files).find(
          (item) => !item.dir && item.name.toLowerCase().endsWith(".kml")
        );
        if (!entry) {
          throw new BadRequestException({
            message: "Arsip KMZ tidak berisi file KML.",
          });
        }
        xml = await entry.async("text");
        const kmlDirectory = entry.name.split("/").slice(0, -1).join("/");
        const iconPaths = new Map<string, string>();
        let totalIconBytes = 0;
        for (const image of Object.values(archive.files)) {
          if (image.dir) {
            continue;
          }
          const mimeType = archiveIconMimeType(image.name);
          if (!mimeType) {
            continue;
          }
          const uncompressedSize =
            (image as typeof image & { _data?: { uncompressedSize?: number } })
              ._data?.uncompressedSize ?? 0;
          if (
            uncompressedSize > 1_000_000 ||
            totalIconBytes + uncompressedSize > 15_000_000
          ) {
            continue;
          }
          const content = await image.async("nodebuffer");
          totalIconBytes += content.length;
          const id = createHash("sha256").update(content).digest("hex");
          kmzIcons.set(id, { content, id, mimeType });
          iconPaths.set(normalizeArchivePath(image.name), id);
        }
        resolveKmzIcon = (href) => {
          const iconId = iconPaths.get(
            relativeArchiveIconPath(kmlDirectory, href)
          );
          return iconId ? `atlas-kmz-icon:${iconId}` : undefined;
        };
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
        throw new BadRequestException({
          message: "Arsip KMZ rusak atau tidak dapat dibaca.",
        });
      }
    } else {
      xml = file.buffer.toString("utf8");
    }

    let mancoreReport = { matched: 0, issues: [] as ReturnType<typeof readKmzMancore>["issues"],
      topology: undefined as Awaited<ReturnType<typeof matchKmzMancoreTopology>> | undefined };
    const features = parseKml(
      xml,
      file.originalname.replace(/\.(kml|kmz)$/iu, ""),
      resolveKmzIcon,
      result => { Object.assign(mancoreReport,result); }
    );
    const importId = randomUUID();
    const archiveKey = await archiveImport(importId, file.buffer);
    const batchSize = 250;
    await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('atlas_kmz_import'))");
      if (replaceExistingKml) {
        const { rows: mancoreAssets } = await client.query(
          "SELECT 1 FROM network_assets WHERE source='kml' AND attributes ? '__mancore' LIMIT 1"
        );
        if (mancoreAssets.length) throw new ConflictException("Gunakan impor tambahan untuk mempertahankan aset dan catatan Mancore lama.");
        const { rows: mappings } = await client.query(`SELECT m.id FROM network_core_mappings m JOIN network_assets n ON n.id=m.node_asset_id JOIN network_cores a ON a.id=m.core_a_id JOIN network_assets ca ON ca.id=a.asset_id LEFT JOIN network_cores b ON b.id=m.core_b_id LEFT JOIN network_assets cb ON cb.id=b.asset_id WHERE n.source='kml' OR ca.source='kml' OR cb.source='kml' LIMIT 1`);
        if (mappings.length) throw new ConflictException({ message: "Data KMZ tidak dapat diganti karena masih memiliki catatan sambungan core. Tinjau dan hapus catatan terkait terlebih dahulu." });
        await client.query("DELETE FROM network_assets WHERE source='kml'");
        await client.query("DELETE FROM network_kml_icons");
      }
      const incomingUsage = features.flatMap(feature => mancoreUsageRows(feature.properties, feature.assetType));
      if (incomingUsage.some(entry => entry.key || entry.pendingKey)) {
        const assetCodes = [...new Set(features.flatMap(feature => {
          const code = feature.properties.ID_Aset ?? feature.properties["ID Aset"];
          return feature.properties.__mancore && typeof code === "string" ? [code.trim().toUpperCase()] : [];
        }))];
        const { rows: existing } = await client.query<{ attributes: Record<string, unknown>; asset_type: string }>(
          `SELECT attributes, asset_type FROM network_assets
           WHERE source='kml' AND attributes ? '__mancore'
             AND upper(trim(coalesce(attributes->>'ID_Aset',attributes->>'ID Aset')))=ANY($1::text[])
           ORDER BY created_at DESC, id DESC`, [assetCodes]
        );
        await importMancoreUsage(client, existing.flatMap(asset => mancoreUsageRows(asset.attributes, asset.asset_type)), true);
      }
      for (const icon of kmzIcons.values()) {
        await client.query(
          "INSERT INTO network_kml_icons(id,mime_type,content) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING",
          [icon.id, icon.mimeType, icon.content]
        );
      }
      for (let offset = 0; offset < features.length; offset += batchSize) {
        const batch = features.slice(offset, offset + batchSize);
        const payload = JSON.stringify(
          batch.map((feature) => {
            const coreStatuses = feature.assetType === "segment"
              ? importedCoreStatuses(feature.properties, feature.totalCores)
              : null;
            return {
              area: feature.fields?.area,
              asset_type: feature.assetType,
              attributes: { ...feature.properties, __atlasImportId: importId,
                ...(coreStatuses && { __coreUsageVerification: { verified: true, source: "kmz_mancore" } }) },
              core_statuses: coreStatuses,
              cable_type: feature.fields?.cableType,
              geometry: feature.geometry,
              id: feature.id,
              installation: feature.fields?.installation,
              name: feature.name,
              odc: feature.fields?.odc,
              odp: feature.fields?.odp,
              pole: feature.fields?.pole,
              pole_height: feature.fields?.poleHeight,
              road_side: feature.fields?.side,
              total_cores: feature.totalCores,
            };
          })
        );
        // Preserve the original 3D GeoJSON; spatial queries use its 2D projection.
        await client.query(
          `WITH imported AS (
          SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(
            id text, name text, asset_type text, total_cores integer, attributes jsonb, geometry jsonb, area text,
            cable_type text, installation text, road_side text, pole text, pole_height text, odc text, odp text
          )
        )
        INSERT INTO network_assets(id,name,asset_type,source,total_cores,attributes,geometry,source_geometry,area,cable_type,installation,road_side,pole,pole_height,odc,odp)
        SELECT id,name,asset_type,'kml',total_cores,attributes,
          ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(geometry::text),4326)),geometry,COALESCE(area,''),COALESCE(cable_type,'Fiber Optic'),
          COALESCE(installation,'Aerial'),COALESCE(road_side,'Kiri'),COALESCE(pole,''),pole_height,COALESCE(odc,''),COALESCE(odp,'')
        FROM imported`,
          [payload]
        );
        await client.query(
          `INSERT INTO network_cores(asset_id,core_number,status)
          SELECT id, n, COALESCE(core_statuses->>(n-1),'Available')
          FROM jsonb_to_recordset($1::jsonb) AS row(id text, total_cores integer, core_statuses jsonb)
          CROSS JOIN LATERAL generate_series(1,total_cores) n WHERE total_cores > 0`,
          [payload]
        );
      }
      await importMancoreUsage(client, incomingUsage);
      if (mancoreReport.matched) mancoreReport.topology = await matchKmzMancoreTopology(client,importId);
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES($1,'NETWORK_IMPORTED','NETWORK_IMPORT',$2,$3::jsonb)`,
        [
          actorId ?? null,
          importId,
          JSON.stringify({
            fileName: file.originalname,
            archiveKey,
            folderPaths: kmzFolderPaths(features),
            ftthFolderCount: countFtthFolders(features),
            importedCount: features.length,
            replacesExisting: replaceExistingKml,
            mancore: mancoreReport,
            segmentCount: features.filter(
              (feature) => feature.assetType === "segment"
            ).length,
            source: "kml/kmz",
          }),
        ]
      );
    });
    const { rows: boundsRows } = features.length
      ? await this.db.query<{
          west: number | null;
          south: number | null;
          east: number | null;
          north: number | null;
        }>(
          `SELECT
      ST_XMin(extent)::float AS west,ST_YMin(extent)::float AS south,ST_XMax(extent)::float AS east,ST_YMax(extent)::float AS north
      FROM (SELECT ST_Extent(geometry) AS extent FROM network_assets WHERE attributes->>'__atlasImportId'=$1) assets`,
          [importId]
        )
      : { rows: [] };
    const bounds =
      boundsRows[0]?.west == null
        ? null
        : ([
            boundsRows[0].west,
            boundsRows[0].south!,
            boundsRows[0].east!,
            boundsRows[0].north!,
          ] as [number, number, number, number]);
    return {
      bounds,
      firstId: features[0]?.id,
      folderPaths: kmzFolderPaths(features),
      ftthFolderCount: countFtthFolders(features),
      importedCount: features.length,
      importId,
      mancore: mancoreReport,
      segmentCount: features.filter(
        (feature) => feature.assetType === "segment"
      ).length,
    };
  }

  async importNetworkWorkbook(
    buffer: Buffer,
    actorId?: string,
    fileName = "network.xlsx"
  ) {
    if (buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException({ message: "Ukuran file maksimal 10 MB." });
    }
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        (await prepareSpreadsheetForExcelJs(buffer)) as never
      );
    } catch {
      throw new BadRequestException({
        message: "File XLSX jaringan tidak dapat dibaca.",
      });
    }
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount < 2) {
      throw new BadRequestException({
        message: "Sheet pertama harus berisi header dan minimal satu aset.",
      });
    }
    if (sheet.rowCount > 10_001) {
      throw new BadRequestException({
        message: "Maksimal 10.000 aset per file XLSX.",
      });
    }
    const headers: string[] = [];
    sheet.getRow(1).eachCell((cell, columnNumber) => {
      headers[columnNumber - 1] = cell.text.trim().toLowerCase();
    });
    const column = (pattern: RegExp) =>
      headers.findIndex((header) => pattern.test(header));
    const columns = {
      area: column(/^area$/u),
      cableType: column(/^(tipe kabel|jenis kabel|cable type)$/u),
      cores: column(/^(jumlah core|total cores|cores)$/u),
      geometry: column(/^(geometry geojson|geojson|geometri)$/u),
      installation: column(/^(metode instalasi|installation)$/u),
      name: column(/^(nama|name|nama kabel|nama aset)$/u),
      odc: column(/^odc$/u),
      odp: column(/^odp$/u),
      pole: column(/^(nomor tiang|tiang|pole)$/u),
      poleHeight: column(/^(tinggi tiang|pole height)$/u),
      side: column(/^(sisi jalan|road side|side)$/u),
      type: column(/^(tipe aset|asset type|type)$/u),
    };
    if (columns.name < 0 || columns.geometry < 0) {
      throw new BadRequestException({
        message:
          "Kolom wajib: Nama dan Geometry GeoJSON. Unduh template impor jaringan untuk format lengkap.",
      });
    }
    const assets: {
      id: string;
      name: string;
      type: string;
      area: string;
      cableType: string;
      cores: number;
      installation: string | null;
      side: string | null;
      pole: string;
      poleHeight: string | null;
      odc: string;
      odp: string;
      geometry: unknown;
    }[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const value = (index: number) =>
        index < 0 ? "" : String(row.getCell(index + 1).text ?? "").trim();
      const name = value(columns.name),
        rawGeometry = value(columns.geometry);
      if (!(name || rawGeometry)) {
        continue;
      }
      if (!(name && rawGeometry)) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Nama dan Geometry GeoJSON wajib diisi.`,
        });
      }
      let geometry: unknown;
      try {
        geometry = JSON.parse(rawGeometry);
      } catch {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Geometry GeoJSON tidak valid.`,
        });
      }
      if (!validateGeoJsonGeometry(geometry)) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: geometri tidak didukung atau koordinatnya tidak valid.`,
        });
      }
      const assetType = value(columns.type).toLowerCase();
      const inferredSegment = ["LineString", "MultiLineString"].includes(
        String((geometry as { type: string }).type)
      );
      const isSegment = ["segment", "segmen", "kabel", "cable"].includes(
        assetType
      );
      const isAsset = ["asset", "aset", "point", "titik"].includes(assetType);
      if (assetType && !isSegment && !isAsset) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Tipe Aset harus Segmen atau Aset.`,
        });
      }
      const type =
        isSegment || (!assetType && inferredSegment) ? "segment" : "asset";
      if (type === "segment" && !inferredSegment) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Segmen harus memakai geometri LineString atau MultiLineString.`,
        });
      }
      const coreText = value(columns.cores),
        cores = coreText ? Number(coreText) : 0;
      if (!Number.isInteger(cores) || cores < 0 || cores > 4096) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Jumlah Core harus bilangan bulat 0–4096.`,
        });
      }
      const installationText = value(columns.installation).toLowerCase();
      const installation = /^(aerial|udara|overhead)$/u.test(installationText)
        ? "Aerial"
        : /^(burial|tanam|bawah tanah)$/u.test(installationText)
          ? "Burial"
          : null;
      if (installationText && !installation) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Metode Instalasi harus Aerial atau Burial.`,
        });
      }
      const sideText = value(columns.side).toLowerCase();
      const side = /^(kiri|left)$/u.test(sideText)
        ? "Kiri"
        : /^(kanan|right)$/u.test(sideText)
          ? "Kanan"
          : null;
      if (sideText && !side) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Sisi Jalan harus Kiri atau Kanan.`,
        });
      }
      const heightText = value(columns.poleHeight)
        .toLowerCase()
        .replace(/meter/u, "m");
      const poleHeight = heightText
        ? /^(7|9)\s?m$/u.test(heightText)
          ? `${heightText[0]} m`
          : null
        : null;
      if (heightText && !poleHeight) {
        throw new BadRequestException({
          message: `Baris ${rowNumber}: Tinggi Tiang harus 7 m atau 9 m.`,
        });
      }
      assets.push({
        area: value(columns.area),
        cableType: value(columns.cableType) || "Fiber Optic",
        cores,
        geometry,
        id: randomUUID(),
        installation,
        name,
        odc: value(columns.odc),
        odp: value(columns.odp),
        pole: value(columns.pole),
        poleHeight,
        side,
        type,
      });
      if (assets.length > 10_000) {
        throw new BadRequestException({
          message: "Maksimal 10.000 aset per file XLSX.",
        });
      }
    }
    if (!assets.length) {
      throw new BadRequestException({
        message: "Tidak ada baris aset pada file.",
      });
    }
    const importId = randomUUID();
    const archiveKey = await archiveImport(importId, buffer);
    await this.db.transaction(async (client) => {
      const payload = JSON.stringify(
        assets.map((asset) => ({
          area: asset.area,
          attributes: { importSource: "xlsx" },
          cable_type: asset.cableType,
          geometry: asset.geometry,
          id: asset.id,
          installation: asset.installation,
          name: asset.name,
          odc: asset.odc,
          odp: asset.odp,
          pole: asset.pole,
          pole_height: asset.poleHeight,
          road_side: asset.side,
          total_cores: asset.cores,
          type: asset.type,
        }))
      );
      await client.query(
        `WITH imported AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(
          id text,name text,type text,area text,cable_type text,total_cores integer,installation text,road_side text,pole text,pole_height text,odc text,odp text,geometry jsonb,attributes jsonb
        )
      )
      INSERT INTO network_assets(id,name,asset_type,source,area,cable_type,total_cores,installation,road_side,pole,pole_height,odc,odp,attributes,geometry,source_geometry)
      SELECT id,name,type,'xlsx',COALESCE(area,''),COALESCE(cable_type,'Fiber Optic'),COALESCE(total_cores,0),COALESCE(installation,'Aerial'),COALESCE(road_side,'Kiri'),COALESCE(pole,''),pole_height,COALESCE(odc,''),COALESCE(odp,''),attributes,
        ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(geometry::text),4326)),geometry FROM imported`,
        [payload]
      );
      await client.query(
        `INSERT INTO network_cores(asset_id,core_number)
        SELECT id,n FROM jsonb_to_recordset($1::jsonb) AS row(id text,total_cores integer)
        CROSS JOIN LATERAL generate_series(1,total_cores) n WHERE total_cores > 0`,
        [payload]
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES($1,'NETWORK_IMPORTED','NETWORK_IMPORT',$2,$3::jsonb)`,
        [
          actorId ?? null,
          importId,
          JSON.stringify({
            fileName,
            archiveKey,
            importedCount: assets.length,
            segmentCount: assets.filter((asset) => asset.type === "segment")
              .length,
            source: "xlsx",
          }),
        ]
      );
    });
    return {
      importedCount: assets.length,
      segmentCount: assets.filter((asset) => asset.type === "segment").length,
    };
  }

  async analyzeWorkbook(
    buffer: Buffer,
    options: {
      maxBytes?: number;
      maxRows?: number;
      validateRegions?: boolean;
    } = {}
  ) {
    const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
    const maxRows = options.maxRows ?? 500;
    if (buffer.length > maxBytes) {
      throw new BadRequestException({
        message: `Ukuran file maksimal ${Math.round(maxBytes / 1024 / 1024)} MB.`,
      });
    }
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        (await prepareSpreadsheetForExcelJs(buffer)) as never
      );
    } catch {
      throw new BadRequestException({
        message: "File XLSX tidak dapat dibaca.",
      });
    }
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount < 2) {
      throw new BadRequestException({
        message:
          "Sheet pertama harus memiliki header dan minimal satu baris lokasi.",
      });
    }
    const headers: string[] = [];
    sheet.getRow(1).eachCell((cell, columnNumber) => {
      headers[columnNumber - 1] = cell.text.trim();
    });
    const addressIndex = headers.findIndex((value) =>
      /alamat|address/iu.test(value)
    );
    const latIndex = headers.findIndex((value) =>
      /^lat|latitude$/iu.test(value)
    );
    const lonIndex = headers.findIndex((value) =>
      /^(lon|lng|longitude)$/iu.test(value)
    );
    if (addressIndex < 0 && (latIndex < 0 || lonIndex < 0)) {
      throw new BadRequestException({
        message: "Kolom wajib: Alamat atau pasangan Latitude dan Longitude.",
      });
    }
    const column = (pattern: RegExp) =>
      headers.findIndex((value) => pattern.test(value));
    const indexes = {
      city: column(/^(kabupaten|kabupaten\/kota|kota|city)$/iu),
      district: column(/^(kecamatan|district)$/iu),
      number: column(/^(nomor rumah|no rumah|house number)$/iu),
      postal: column(/^(kode pos|postal code|postcode)$/iu),
      province: column(/^(provinsi|province)$/iu),
      village: column(/^(kelurahan|kelurahan\/desa|desa|village)$/iu),
    };
    const rows: {
      row: number;
      address: string;
      latitude: number | null;
      longitude: number | null;
      structured?: Record<string, string>;
      inputError?: string;
    }[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const value = (index: number) =>
        index < 0 ? "" : String(row.getCell(index + 1).text ?? "").trim();
      const address = value(addressIndex);
      const latitudeText = value(latIndex),
        longitudeText = value(lonIndex);
      const blankCoordinates = !(latitudeText || longitudeText);
      if (!address && blankCoordinates) {
        continue;
      }
      const latitude = latitudeText ? Number(latitudeText) : null;
      const longitude = longitudeText ? Number(longitudeText) : null;
      const structured = Object.fromEntries(
        Object.entries({
          city: value(indexes.city),
          district: value(indexes.district),
          number: value(indexes.number),
          postalCode: value(indexes.postal),
          province: value(indexes.province),
          street: address,
          subdistrict: value(indexes.village),
        }).filter(([, field]) => field)
      );
      let inputError: string | undefined;
      if (
        (latitudeText && !longitudeText) ||
        (!latitudeText && longitudeText)
      ) {
        inputError = "Latitude dan Longitude harus diisi berpasangan.";
      } else if (
        latitudeText &&
        longitudeText &&
        (!(Number.isFinite(latitude) && Number.isFinite(longitude)) ||
          Math.abs(latitude!) > 90 ||
          Math.abs(longitude!) > 180)
      ) {
        inputError = "Koordinat tidak valid.";
      } else if (
        blankCoordinates &&
        !(
          address &&
          structured.province &&
          structured.city &&
          structured.district
        )
      ) {
        inputError =
          "Alamat tanpa koordinat wajib memiliki Alamat, Provinsi, Kabupaten/Kota, dan Kecamatan.";
      }
      rows.push({
        address: address || `${latitudeText}, ${longitudeText}`,
        latitude,
        longitude,
        row: rowNumber,
        ...(Object.keys(structured).length ? { structured } : {}),
        ...(inputError ? { inputError } : {}),
      });
    }
    if (!rows.length) {
      throw new BadRequestException({
        message: "Tidak ada baris lokasi pada file.",
      });
    }
    if (rows.length > maxRows) {
      throw new BadRequestException({
        message: `Maksimal ${maxRows.toLocaleString("id-ID")} lokasi per file XLSX.`,
      });
    }
    if (
      options.validateRegions &&
      !["province", "city", "district"].every(
        (field) => indexes[field as keyof typeof indexes] >= 0
      )
    ) {
      throw new BadRequestException({
        message:
          "Template alamat harus menyediakan kolom Provinsi, Kabupaten/Kota, dan Kecamatan.",
      });
    }
    return rows;
  }
}
