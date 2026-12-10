import type { PoolClient } from "pg";
import { matchesMancoreCore, mancorePortRecord } from "../atlas/core-port";
import { readTubeConfig } from "../atlas/tube-inventory";
import type { TraceConnection } from "../atlas/core-trace";

const normal = (value: unknown) => typeof value === "string" && value.trim() !== "-" ? value.trim().toUpperCase() : "";
type Table = { kind: string; headers: string[]; rows: string[][] };
export type SplitterEvidenceCable = { code: string; odc: string; table: Table;
  geometry?: { type: "LineString"; coordinates: number[][] }; appearance?: MapAppearance;
  tapGeometry?: { type: "LineString"; coordinates: number[][] };
  tapEnds?: [number, number][];
  destinations?: { names: (string | null)[]; coordinates: [number, number]; nearCable: boolean; nearSelected?: boolean; appearance?: MapAppearance }[];
};
type MapAppearance = { name: string; totalCores: number; attributes: Record<string, unknown> };
export type SplitterInputCandidate = { closure: string; closureName: string; cable: string; cableName: string;
  odc: string; backboneGap: number; backboneEndGap: number; feederGap: number; odcGap: number;
  closureCoordinates: [number,number]; odcCoordinates: [number,number];
  feederGeometry: { type: "LineString"; coordinates: number[][] };
  feederAppearance?: MapAppearance; closureAppearance?: MapAppearance; odcAppearance?: MapAppearance;
  feederTable: Table; odcTable: Table };

export type BackboneInputCandidate = {
  source: string; name: string; cable: string; odc: string; table: Table; odcTable: Table;
  geometry: SplitterInputCandidate["feederGeometry"]; appearance: MapAppearance;
  entry: [number, number]; gap: number; odcGap: number;
};

export function kmzBackboneReference(remark?: string) {
  return normal(remark).match(/\bTAP DI KABEL INDUK (.+?) KE FDT\b/u)?.[1];
}

export function matchKmzBackboneInput(
  table: Pick<Table, "headers">, row: string[], candidates: BackboneInputCandidate[]
) {
  const record = (headers: string[], cells: string[]) =>
    new Map(headers.map((header, index) => [normal(header), normal(cells[index])]));
  const source = record(table.headers, row);
  const parent = kmzBackboneReference(source.get("REMARK"));
  const splitter = source.get("REMARK")?.match(/\bSPL-(\d+)\b/u)?.[1];
  const odc = source.get("ODC ID");
  if (!parent || !splitter || !odc) return;
  const keys = ["OLT", "PORT", "OTB TYPE", "OTB PORT", "TUBE", "CORE", "ODC ID"];
  const matchesCore = (peer: Map<string, string>) => keys.every(key => source.get(key) && source.get(key) === peer.get(key));
  const matches = candidates.filter(candidate => candidate.odc === odc && normal(candidate.name) === parent &&
    candidate.table.rows.some(cells => {
      const peer = record(candidate.table.headers, cells);
      return matchesCore(peer) && kmzBackboneReference(peer.get("REMARK")) === parent &&
        peer.get("REMARK")?.match(/\bSPL-(\d+)\b/u)?.[1] === splitter;
    })).flatMap(candidate => candidate.odcTable.rows.flatMap(cells => {
      const peer = record(candidate.odcTable.headers, cells);
      const port = peer.get("REMARK")?.match(/^PORT (\d+)\s*→\s*SPL-(\d+).*\bIN\b/u);
      return matchesCore(peer) && port?.[2] === splitter ? [{ ...candidate, port: Number(port[1]) }] : [];
    }));
  if (matches.length !== 1) return { state: matches.length ? "ambiguous" as const : "incomplete" as const };
  const { table: _table, odcTable: _odcTable, ...path } = matches[0];
  return { state: "matched" as const, ...path, tube: source.get("TUBE"), core: source.get("CORE") };
}

export type KmzDirectInputCandidate = {
  odc: string; odcTable: Table; cable: string; cableName: string; cableTable: Table;
  closures: { name: string; table: Table }[]; geometryGap: number; endGap: number; tapCoordinates?: [number, number];
};

export function matchKmzDirectInput(table: Pick<Table, "headers">, row: string[], splitter: string,
  candidates: KmzDirectInputCandidate[]) {
  const fields = (headers: string[], cells: string[]) =>
    new Map(headers.map((header, index) => [normal(header), normal(cells[index])]));
  const source = fields(table.headers, row);
  const lineage = ["OLT", "PORT", "OTB TYPE", "OTB PORT", "ODC ID"];
  const sameLineage = (peer: Map<string, string>) => lineage.every(key => source.get(key) && source.get(key) === peer.get(key));
  const matches = candidates.filter(candidate => candidate.odc === source.get("ODC ID")).flatMap(candidate =>
    candidate.odcTable.rows.flatMap(cells => {
      const input = fields(candidate.odcTable.headers, cells);
      const port = input.get("REMARK")?.match(/^PORT (\d+)\s*→\s*(SPL-\d+)(?:\s*\(\s*1\s*:\s*\d+\s*\))?\s+IN\b/u);
      const cableName = input.get("CAPACITY CABLE")?.match(/\(([^()]+)\)\s*$/u)?.[1];
      const tube = input.get("TUBE"), core = input.get("CORE");
      if (!port || port[2] !== splitter || !sameLineage(input) || cableName !== normal(candidate.cableName) || !tube || !core) return [];
      const base = { cable: candidate.cable, tube, core, port: Number(port[1]), geometryGap: candidate.geometryGap };
      type Match = typeof base & { kind: "termination" | "tap" | "feeder" | "splice"; closureName?: string; tapCoordinates?: [number, number] };
      return candidate.cableTable.rows.flatMap<Match>(peerCells => {
        const peer = fields(candidate.cableTable.headers, peerCells);
        const remark = peer.get("REMARK") ?? "";
        if (!sameLineage(peer) || peer.get("TUBE") !== tube || peer.get("CORE") !== core ||
          remark.match(/\bSPL-\d+\b/u)?.[0] !== splitter) return [];
        const terminal = remark.match(/\bTERMINASI DI FDT \(UJUNG ([^()]+)\)/u);
        if (terminal?.[1] === cableName && candidate.endGap <= 5) return [{ ...base, kind: "termination" as const }];
        if (kmzBackboneReference(remark) === cableName) return [{ ...base, kind: "tap" as const, tapCoordinates: candidate.tapCoordinates }];
        const feeder = remark.match(/^DARI (.+?) T(\d+)\s*C(\d+) VIA (.+?)(?:\s*·|$)/u);
        if (feeder && /\bIN\b/u.test(remark)) return candidate.closures.filter(closure =>
          normal(closure.name) === feeder[4] && closure.table.rows.some(value => {
            const record = fields(closure.table.headers, value);
            const forward = kmzFeederReference(record.get("REMARK"));
            return sameLineage(record) && record.get("REMARK")?.match(/\bSPL-\d+\b/u)?.[0] === splitter &&
              Number.parseInt(record.get("TUBE") ?? "", 10) === Number(feeder[2]) &&
              Number.parseInt(record.get("CORE") ?? "", 10) === Number(feeder[3]) &&
              forward?.closure === feeder[4] && forward.feeder === cableName &&
              forward.tube === Number.parseInt(tube, 10) && forward.core === Number.parseInt(core, 10);
          })).map(closure => ({ ...base, kind: "feeder" as const, closureName: closure.name }));
        const splice = remark.match(/\bSPLICE DI (.+?) KE (.+)$/u);
        if (!splice || splice[2] !== input.get("ODC")) return [];
        return candidate.closures.filter(closure => normal(closure.name) === splice?.[1] &&
          closure.table.rows.some(value => {
            const record = fields(closure.table.headers, value);
            const note = record.get("REMARK") ?? "";
            const other = note.match(/\bSPLICE DI (.+?) KE (.+)$/u);
            return sameLineage(record) && record.get("TUBE") === tube && record.get("CORE") === core &&
              note.match(/\bSPL-\d+\b/u)?.[0] === splitter && other?.[1] === splice[1] && other[2] === splice[2];
          })).map(closure => ({ ...base, kind: "splice" as const, closureName: closure.name }));
      });
    }));
  if (matches.length !== 1) return { state: matches.length ? "ambiguous" as const : "incomplete" as const };
  return { state: "matched" as const, ...matches[0] };
}

export function kmzFeederReference(remark: string | undefined) {
  const match = remark?.match(/\bSPLICE DI (.+?) KE (.+?) T(\d+)\s*C(\d+)\b/u);
  return match ? { closure:match[1], feeder:match[2], tube:Number(match[3]), core:Number(match[4]) } : undefined;
}

export function matchKmzBranchTap(
  table: Pick<Table, "headers">, row: string[], cables: SplitterEvidenceCable[], branchName: string
) {
  const fields = (headers: string[], cells: string[]) =>
    new Map(headers.map((header, index) => [normal(header), normal(cells[index])]));
  const branch = fields(table.headers, row);
  const from = branch.get("REMARK")?.match(/\bTAP DARI (.+?) T(\d+)\s*C(\d+)\b/u);
  if (!from) return;
  const odp = branch.get("ODP 1");
  const target = branch.get("ODC ID");
  const ordinal = (value?: string) => Number(value?.match(/^\d+/u)?.[0]);
  const branchTube = ordinal(branch.get("TUBE"));
  const branchCore = ordinal(branch.get("CORE"));
  const lineage = ["OLT", "PORT", "OTB TYPE", "OTB PORT"];
  const matches = cables.filter(cable => cable.odc === target && normal(
    cable.appearance?.attributes.Name_Old ?? cable.appearance?.attributes["Name Old"] ?? cable.appearance?.name
  ) === from[1]).flatMap(cable => cable.table.rows.flatMap(cells => {
    const parent = fields(cable.table.headers, cells);
    const to = parent.get("REMARK")?.match(/\bTAP KE (.+?) T(\d+)\s*C(\d+)\b/u);
    const out = parent.get("REMARK")?.match(/\b(SPL-\d+) OUT\s*(\d+)\b/u);
    if (!to || !out || !odp || !target || parent.get("ODC ID") !== target || parent.get("ODP 1") !== odp ||
      ordinal(parent.get("TUBE")) !== Number(from[2]) || ordinal(parent.get("CORE")) !== Number(from[3]) ||
      to[1] !== normal(branchName) || Number(to[2]) !== branchTube || Number(to[3]) !== branchCore ||
      lineage.some(key => !branch.get(key) || branch.get(key) !== parent.get(key))) return [];
    return [{ cable, splitter: out[1], port: Number(out[2]) }];
  }));
  if (matches.length !== 1) return {
    state: matches.length ? "ambiguous" as const : "incomplete" as const,
    candidates: [...new Set(matches.map(match => match.cable.code))],
  };
  const { cable, splitter, port } = matches[0];
  const points = cable.destinations?.filter(point => point.nearSelected &&
    point.names.some(name => normal(name) === odp || normal(name).endsWith(`-${odp}`))) ?? [];
  return {
    state: "matched" as const, splitter, port, parent: cable.code, parentTube: Number(from[2]), parentCore: Number(from[3]),
    geometry: cable.tapGeometry ?? undefined, appearance: cable.appearance, odp,
    tap: cable.tapEnds?.length === 1 ? cable.tapEnds[0] : undefined,
    positionAmbiguous: (cable.tapEnds?.length ?? 0) > 1,
    odpCoordinates: points.length === 1 ? points[0].coordinates : undefined,
    odpAppearance: points.length === 1 ? points[0].appearance : undefined,
    odpAmbiguous: points.length > 1,
  };
}

export type KmzOutputBranch = {
  parent: string; code: string; name: string; table: Table;
  geometry: NonNullable<SplitterEvidenceCable["geometry"]>; appearance: MapAppearance;
  tapEnds: [number, number][]; destinations: NonNullable<SplitterEvidenceCable["destinations"]>;
};

export function matchKmzSplitterOutputs(table: Pick<Table,"headers">, row: string[], cables: SplitterEvidenceCable[],
  inputCandidates: SplitterInputCandidate[] = [], backboneName = "", branches: KmzOutputBranch[] = [], sourceCable?: string) {
  const fields = (headers: string[], cells: string[]) => new Map(headers.map((header, index) => [normal(header),normal(cells[index])]));
  const source = fields(table.headers,row);
  const remark = source.get("REMARK");
  const splitter = remark?.match(/\bSPL[-\s]*(\d+)\s*\(\s*1\s*:\s*(\d+)\s*\)/u);
  const directOut = remark?.match(/\bSPL[-\s]*(\d+)\s+OUT\s*[-:]?\s*(\d+)\b/u);
  const splitterNumber = splitter?.[1] ?? directOut?.[1];
  const odc = source.get("ODC ID");
  const lineage = ["OLT","PORT","OTB TYPE","OTB PORT"];
  if (!splitterNumber || !odc || lineage.some(key => !source.get(key))) return;
  const ratio = splitter ? Number(splitter[2]) : undefined;
  if (ratio != null && (ratio < 2 || ratio > 128)) return;
  const destinations = (record: Map<string,string>) => [...new Set([...record].flatMap(([key,value]) =>
    /^ODP \d+$/u.test(key) && value ? [value] : []))];
  const expected = destinations(source);
  if (!expected.length) return;
  const options = cables.filter(cable => cable.odc === odc && (!directOut || cable.code === sourceCable)).flatMap(cable => cable.table.rows.flatMap(cells => {
    const candidate = fields(cable.table.headers,cells);
    const out = candidate.get("REMARK")?.match(/\bSPL[-\s]*(\d+)\s+OUT\s*[-:]?\s*(\d+)\b/u);
    if (!out || Number(out[1]) !== Number(splitterNumber) || candidate.get("ODC ID") !== odc ||
      lineage.some(key => candidate.get(key) !== source.get(key))) return [];
    const port = Number(out[2]);
    const odp = destinations(candidate);
    const tube = candidate.get("TUBE"), core = candidate.get("CORE");
    if (directOut && (port !== Number(directOut[2]) || tube !== source.get("TUBE") || core !== source.get("CORE"))) return [];
    return port >= 1 && port <= (ratio ?? 128) && odp.length === 1 && tube && core
      ? [{ port, odp:odp[0], cable:cable.code, tube, core, tap: /\bTAP KE\b/u.test(candidate.get("REMARK") ?? "") }] : [];
  }));
  const outputs = expected.map(odp => {
    const matching = options.filter(option => option.odp === odp);
    if (matching.length !== 1 || options.filter(option => option.port === matching[0].port).length !== 1)
      return { odp, state:matching.length ? "ambiguous" as const : "incomplete" as const };
    const output = matching[0];
    const cable = cables.filter(item => item.odc === odc && item.code === output.cable);
    const mapCable = cable.length === 1 ? cable[0] : undefined;
    if (output.tap) {
      const candidates = mapCable ? branches.filter(branch => branch.parent === output.cable)
        .flatMap(branch => branch.table.rows.flatMap(cells => {
          const result = matchKmzBranchTap(branch.table, cells, [{
            ...mapCable, tapEnds: branch.tapEnds, destinations: branch.destinations,
          }], branch.name);
          if (result?.state !== "matched" || result.odp !== odp || result.port !== output.port ||
            result.parentTube !== Number.parseInt(output.tube, 10) || result.parentCore !== Number.parseInt(output.core, 10)) return [];
          const peer = fields(branch.table.headers, cells);
          return [{ code: branch.code, geometry: branch.geometry, appearance: branch.appearance,
            tube: peer.get("TUBE"), core: peer.get("CORE"), tap: result.tap,
            positionAmbiguous: result.positionAmbiguous, coordinates: result.odpCoordinates,
            odpAppearance: result.odpAppearance, odpAmbiguous: result.odpAmbiguous }];
        })) : [];
      const branch = candidates.length === 1 ? candidates[0] : undefined;
      return { ...output, state: "matched" as const, geometry: mapCable?.geometry, appearance: mapCable?.appearance,
        branch, tapState: branch ? "matched" as const : candidates.length ? "ambiguous" as const : "incomplete" as const,
        coordinates: branch?.coordinates, odpAppearance: branch?.odpAppearance };
    }
    const points = mapCable?.destinations ?? [];
    const exact = /^[A-Z]+\d+$/u.test(odp) ? [] : points.filter(point => point.names.some(name => normal(name) === odp));
    const nearby = exact.length ? exact : points.filter(point => point.nearCable &&
      point.names.some(name => normal(name) === odp || normal(name).endsWith(`-${odp}`)));
    const destination = nearby.length === 1 ? nearby[0] : undefined;
    return { ...output, state:"matched" as const, geometry:mapCable?.geometry,
      appearance:mapCable?.appearance, coordinates:destination?.coordinates, odpAppearance:destination?.appearance };
  });
  const reference = kmzFeederReference(source.get("REMARK"));
  const ordinal = (value?: string) => Number(value?.match(/^\d+/u)?.[0]);
  const sameLineage = (candidate: Map<string,string>) =>
    candidate.get("ODC ID") === odc && lineage.every(key => candidate.get(key) === source.get(key));
  const isInput = (value?: string) => Number(value?.match(/\bSPL[-\s]*(\d+)(?:\s*\(\s*1\s*:\s*\d+\s*\))?\s+IN\b/u)?.[1]) === Number(splitterNumber);
  const inputMatches = reference ? inputCandidates.flatMap(candidate => {
    if (candidate.odc !== odc || normal(candidate.closureName) !== reference.closure ||
      normal(candidate.cableName) !== reference.feeder) return [];
    const feederMatches = candidate.feederTable.rows.filter(cells => {
      const record = fields(candidate.feederTable.headers,cells);
      const remark = record.get("REMARK");
      const back = remark?.match(/\bDARI (.+?) T(\d+)\s*C(\d+) VIA (.+?)(?:\s*·|$)/u);
      return sameLineage(record) && isInput(remark) && back?.[1] === normal(backboneName) &&
        Number(back?.[2]) === ordinal(source.get("TUBE")) && Number(back?.[3]) === ordinal(source.get("CORE")) &&
        back?.[4].trim() === reference.closure &&
        ordinal(record.get("TUBE")) === reference.tube && ordinal(record.get("CORE")) === reference.core;
    });
    const ports = candidate.odcTable.rows.flatMap(cells => {
      const record = fields(candidate.odcTable.headers,cells);
      const remark = record.get("REMARK");
      const port = Number(remark?.match(/^PORT (\d+)\b/u)?.[1]);
      return sameLineage(record) && isInput(remark) && port > 0 ? [port] : [];
    });
    return feederMatches.flatMap(() => ports.map(port => ({
      closure:candidate.closure, closureName:candidate.closureName, feeder:candidate.cable,
      tube:reference.tube, core:reference.core, port,
      geometryGap:Math.max(candidate.backboneGap,candidate.feederGap,candidate.odcGap),
      backboneEndGap:candidate.backboneEndGap,
      closureCoordinates:candidate.closureCoordinates, odcCoordinates:candidate.odcCoordinates,
      feederGeometry:candidate.feederGeometry, feederAppearance:candidate.feederAppearance,
      closureAppearance:candidate.closureAppearance, odcAppearance:candidate.odcAppearance,
    })));
  }) : [];
  const input = inputMatches.length === 1 ? { state:"matched" as const,...inputMatches[0] }
    : { state:inputMatches.length > 1 ? "ambiguous" as const : "incomplete" as const,
      candidates:inputMatches.length > 1 ? inputMatches : undefined };
  return { odc, name:source.get("ODC") || odc, splitter:`SPL-${splitterNumber}`, ratio, outputs,input };
}
type Asset = { id: string; name: string; attributes: Record<string, unknown>; kind: "segment" | "asset";
  cores: number; length: number; longitude: number; latitude: number };
type Match = { state: "matched" | "ambiguous" | "incomplete" | "atlas"; span?: string };
type ImportedEdge = TraceConnection & { number: number; loss?: number };
type Link = { cable: Asset; number: number; side: "A" | "B" | "R"; meters?: number;
  direction?: "toward_A" | "toward_B" };

function aliases(asset: Asset) {
  const fields = ["ID_Aset","ID Aset","ID_Segmen","ID Segmen","ID_Segment","ID Segment","Name Old","Name_Old"];
  return new Set([normal(asset.name), ...fields.map(field => normal(asset.attributes[field]))].filter(Boolean));
}

export async function matchKmzMancoreTopology(client: PoolClient, importId: string) {
  const { rows: assets } = await client.query<Asset>(`
    SELECT id,name,attributes,asset_type AS kind,total_cores AS cores,
      CASE WHEN GeometryType(geometry)='LINESTRING' THEN ST_Length(geometry::geography) END AS length,
      CASE WHEN GeometryType(geometry)='POINT' THEN ST_X(geometry) END AS longitude,
      CASE WHEN GeometryType(geometry)='POINT' THEN ST_Y(geometry) END AS latitude
    FROM network_assets WHERE attributes->>'__atlasImportId'=$1
      AND GeometryType(geometry) IN ('LINESTRING','POINT') ORDER BY id`, [importId]);
  const cables = assets.filter(asset => asset.kind === "segment" && asset.length > 0 && asset.cores > 0);
  const points = assets.filter(asset => asset.longitude != null);
  const codes = new Map(assets.map(asset => [asset.id,aliases(asset)]));
  const table = (asset: Asset) => asset.attributes.__mancore as Table | undefined;
  const config = (asset: Asset) => readTubeConfig(asset.attributes);
  const { rows: protectedCores } = await client.query<{ code: string; number: number }>(`
    SELECT DISTINCT upper(btrim(COALESCE(a.attributes->>'ID_Aset',a.attributes->>'ID Aset'))) AS code,c.core_number AS number
    FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id JOIN network_assets a ON a.id=c.asset_id
    WHERE a.source='kml' AND a.attributes->>'__atlasImportId' IS DISTINCT FROM $1`, [importId]);
  const protectedKeys = new Set(protectedCores.map(core => JSON.stringify([core.code,core.number])));
  const manual = (link: Link) => protectedKeys.has(JSON.stringify([
    normal(link.cable.attributes.ID_Aset ?? link.cable.attributes["ID Aset"]), link.number]));
  const positionCache = new Map<string, Promise<{ a: boolean; b: boolean; meters: number; simple: boolean } | undefined>>();
  const position = (cable: Asset, point: Asset) => {
    const key = JSON.stringify([cable.id,point.id]);
    if (!positionCache.has(key)) positionCache.set(key,client.query<{ a: boolean; b: boolean; meters: number; simple: boolean }>(`
      SELECT ST_DWithin(ST_StartPoint(c.geometry)::geography,p.geometry::geography,5) AS a,
        ST_DWithin(ST_EndPoint(c.geometry)::geography,p.geometry::geography,5) AS b,
        round((ST_LineLocatePoint(c.geometry,p.geometry)*$3::float8)::numeric,2)::float8 AS meters,
        ST_IsSimple(c.geometry) AS simple
      FROM network_assets c,network_assets p WHERE c.id=$1 AND p.id=$2
        AND ST_DWithin(c.geometry::geography,p.geometry::geography,5)`, [cable.id,point.id,cable.length]).then(result => result.rows[0]));
    return positionCache.get(key)!;
  };
  const matches = new Map<string, Record<number,Match>>();
  const edges = new Map<string, ImportedEdge[]>();
  const annotate = (asset: Asset, index: number, result: Match) => {
    const entries = matches.get(asset.id) ?? {};
    entries[index] = result;
    matches.set(asset.id,entries);
  };
  const read = (t: Table, row: string[], name: string, last = false) => {
    const headers = t.headers.map(normal);
    return normal(row[last ? headers.lastIndexOf(name) : headers.indexOf(name)]);
  };
  const endpoint = async (cable: Asset, ref: string) => {
    const candidates = ref ? points.filter(point => codes.get(point.id)?.has(ref)) : [];
    const located = [];
    for (const point of candidates) {
      const location = await position(cable,point);
      if (location && location.a !== location.b) located.push({ point,side:location.a ? "A" : "B" });
    }
    return located;
  };
  for (const cable of cables) {
    const t = table(cable);
    if (!t || !["ftth","wholesale"].includes(t.kind)) continue;
    for (const [index,row] of t.rows.entries()) {
      const aRef = read(t,row,t.kind === "wholesale" ? "NODE A" : "OLT");
      const bRef = read(t,row,t.kind === "wholesale" ? "NODE B" : "ODC ID");
      const [a,b] = await Promise.all([endpoint(cable,aRef),endpoint(cable,bRef)]);
      if (a.length === 1 && b.length === 1 && a[0].side !== b[0].side) {
        annotate(cable,index,{ state:"matched",span:`${a[0].point.name} → ${b[0].point.name}` });
      } else {
        annotate(cable,index,{ state:a.length > 1 || b.length > 1 || (a.length && b.length) ? "ambiguous" : "incomplete" });
      }
    }
  }
  const proposals: { point: Asset; index: number; a: Link; b: Link; loss?: number; action: string }[] = [];
  for (const point of points) {
    const t = table(point);
    if (t?.kind !== "closure") continue;
    for (const [index,row] of t.rows.entries()) {
      const action = read(t,row,"SPLICE TYPE");
      if (!["SPLICE","PASS-THROUGH"].includes(action) || !["SPLICED","PASS-THROUGH"].includes(read(t,row,"CONNECTIVITY"))) {
        annotate(point,index,{ state:"incomplete" }); continue;
      }
      const circuit = read(t,row,"CIRCUIT ID");
      const candidates = async (outgoing: boolean) => {
        const ref = read(t,row,outgoing ? "OUTGOING SEGMENT" : "INCOMING SEGMENT") ||
          read(t,row,outgoing ? "OUTGOING CABLE" : "INCOMING CABLE");
        const fiber = { tube:read(t,row,"TUBE",outgoing),core:read(t,row,"CORE",outgoing) };
        const result: Link[] = [];
        for (const cable of cables) {
          if (!ref || !codes.get(cable.id)?.has(ref)) continue;
          const loc = await position(cable,point);
          if (!loc || (loc.a && loc.b)) continue;
          const template = config(cable);
          for (let number = 1; number <= cable.cores; number++) {
            if (!matchesMancoreCore(fiber,template,number)) continue;
            if (circuit && normal(mancorePortRecord(cable.attributes,template,number)?.circuitId) !== circuit) continue;
            if (loc.a || loc.b) result.push({ cable,number,side:loc.a ? "A" : "B" });
            else if (loc.simple && loc.meters > 5 && cable.length-loc.meters > 5) {
              result.push({ cable,number,side:"R",meters:loc.meters,direction:"toward_A" },
                { cable,number,side:"R",meters:loc.meters,direction:"toward_B" });
            }
          }
        }
        return result;
      };
      const [left,right] = await Promise.all([candidates(false),candidates(true)]);
      const pairs = new Map<string,{a:Link;b:Link}>();
      const key = (link: Link) => JSON.stringify([link.cable.id,link.number,link.side,link.direction]);
      for (const a of left) for (const b of right) {
        if (key(a) === key(b)) continue;
        if (a.cable.id === b.cable.id && (a.side !== "R" || b.side !== "R" || a.direction === b.direction)) continue;
        if (action === "PASS-THROUGH" && (a.cable.id !== b.cable.id || a.number !== b.number)) continue;
        pairs.set(JSON.stringify([key(a),key(b)].sort()),{a,b});
      }
      if (pairs.size !== 1) { annotate(point,index,{state:pairs.size > 1 ? "ambiguous" : "incomplete"}); continue; }
      const pair = [...pairs.values()][0];
      if (manual(pair.a) || manual(pair.b)) { annotate(point,index,{ state:"atlas" }); continue; }
      const loss = read(t,row,"SPLICE LOSS (DB)");
      proposals.push({ point,index,...pair,action:action === "PASS-THROUGH" ? "pass-through" : "splice",
        loss:/^\d+(?:[.,]\d+)?$/u.test(loss) ? Number(loss.replace(",",".")) : undefined });
    }
  }
  const counts = new Map<string,number>();
  const slot = (link: Link, point: Asset) => JSON.stringify([link.cable.id,link.number,link.side,
    link.side === "R" ? point.id : null,link.direction]);
  for (const proposal of proposals) for (const side of [proposal.a,proposal.b]) {
    const key = slot(side,proposal.point);
    counts.set(key,(counts.get(key) ?? 0)+1);
  }
  for (const {point,index,a,b,action,loss} of proposals) {
    if ([a,b].some(side => counts.get(slot(side,point))! > 1)) { annotate(point,index,{state:"ambiguous"}); continue; }
    const group = `kmz:${point.id}:${index}`;
    for (const [from,to] of [[a,b],[b,a]]) {
      const list = edges.get(from.cable.id) ?? [];
      list.push({ id:`${group}:${slot(from,point)}`,connectionGroupId:group, number:from.number,
        side:from.side,routeMeasureM:from.meters,routePhysicalSide:from.direction,
        peerAssetId:to.cable.id,peerAssetName:to.cable.name,peerCoreNumber:to.number,peerSide:to.side,
        peerRouteMeasureM:to.meters,peerRoutePhysicalSide:to.direction,connectionType:"splice",
        nodeAssetId:point.id,nodeAssetName:point.name,longitude:point.longitude,latitude:point.latitude,
        closureAction:action,verificationStatus:"confirmed",reciprocalRecorded:true,spliceLoss:loss });
      edges.set(from.cable.id,list);
    }
    annotate(point,index,{state:"matched"});
  }
  const payload = assets.flatMap(asset => matches.has(asset.id) || edges.has(asset.id)
    ? [{id:asset.id, matches:matches.get(asset.id) ?? {}, edges:edges.get(asset.id) ?? []}] : []);
  if (payload.length) await client.query(`
    UPDATE network_assets a SET attributes=a.attributes || jsonb_build_object('__mancoreMatches',r.matches,'__mancoreImportedEdges',r.edges)
    FROM jsonb_to_recordset($1::jsonb) AS r(id text,matches jsonb,edges jsonb) WHERE a.id=r.id`,[JSON.stringify(payload)]);
  const results = payload.flatMap(row => Object.values(row.matches));
  return { matched:results.filter(row => row.state === "matched").length,
    ambiguous:results.filter(row => row.state === "ambiguous").length,
    incomplete:results.filter(row => row.state === "incomplete").length,
    preserved:results.filter(row => row.state === "atlas").length };
}
