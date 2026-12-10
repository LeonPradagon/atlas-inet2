import type { PoolClient } from "pg";
import { mancoreUsageRows, type MancoreStatus } from "../network/mancore-usage";

type Geometry = { type: "LineString" | "Point"; coordinates: number[] | number[][] };
type Asset = { id: string; name: string; totalCores: number; attributes: Record<string, unknown>; geometry: Geometry };
type Table = { headers: string[]; rows: string[][] };
const normalize = (value: unknown) => typeof value === "string" && value.trim() !== "-" ? value.trim().toUpperCase() : "";

export async function wholesaleKmzEvidence(client: PoolClient, importId: string, circuitId: string) {
  const circuit = normalize(circuitId);
  const { rows } = await client.query<Asset>(`
    SELECT id,name,total_cores AS "totalCores",attributes,ST_AsGeoJSON(geometry)::json AS geometry
    FROM network_assets
    WHERE source='kml' AND attributes->>'__atlasImportId'=$1
      AND GeometryType(geometry) IN ('LINESTRING','POINT') AND NOT ST_IsEmpty(geometry)
    ORDER BY id`, [importId]);
  const code = (asset: Asset) => normalize(asset.attributes.ID_Aset ?? asset.attributes["ID Aset"]);
  const fields = (table: Table, row: string[]) => {
    const headers = table.headers.map(normalize);
    return (key: string, outgoing = false) => normalize(row[outgoing ? headers.lastIndexOf(key) : headers.indexOf(key)]);
  };
  const closures = rows.flatMap(asset => {
    const table = asset.attributes.__mancore as (Table & { kind: string }) | undefined;
    if (asset.geometry.type !== "Point" || table?.kind !== "closure") return [];
    return table.rows.flatMap(row => {
      const get = fields(table, row);
      if (get("CIRCUIT ID") !== circuit || !["SPLICED", "PASS-THROUGH"].includes(get("CONNECTIVITY"))) return [];
      const side = (outgoing: boolean) => ({
        ref: get(outgoing ? "OUTGOING SEGMENT" : "INCOMING SEGMENT") || get(outgoing ? "OUTGOING CABLE" : "INCOMING CABLE"),
        tube: get("TUBE", outgoing), core: get("CORE", outgoing),
      });
      return [{ asset, incoming: side(false), outgoing: side(true),
        idleBranch: /ALOKASI CABANG\s+IDLE\b/u.test(get("REMARK")) }];
    });
  });
  const branchRefs = new Set(closures.filter(item => item.idleBranch && item.incoming.ref !== item.outgoing.ref)
    .map(item => item.outgoing.ref));
  const cables = rows.filter(asset => asset.geometry.type === "LineString").flatMap(asset => {
    const table = asset.attributes.__mancore as (Table & { kind: string }) | undefined;
    const refs = [asset.name, code(asset), asset.attributes["Name Old"], asset.attributes.Name_Old].map(normalize);
    const matching = table?.kind === "wholesale" ? table.rows.some(row => fields(table, row)("CIRCUIT ID") === circuit) : false;
    if (!matching && !refs.some(ref => branchRefs.has(ref))) return [];
    const usage = table?.kind === "wholesale" ? mancoreUsageRows(asset.attributes, "segment") : [];
    if (!matching) return closures.filter(item => item.idleBranch && refs.includes(item.outgoing.ref) &&
      item.incoming.ref !== item.outgoing.ref).map(item => {
        const row = usage.find(row => row.tube === item.outgoing.tube && row.core === item.outgoing.core);
        return { asset, refs, tube: item.outgoing.tube, core: item.outgoing.core,
          status: row?.status ?? "Idle", key: row?.key, branch: true };
      });
    return usage.flatMap(row => fields(table!, table!.rows[row.index])("CIRCUIT ID") === circuit ?
      [{ asset, refs: [...refs, row.segment], tube: row.tube, core: row.core,
        status: row.status, key: row.key, branch: false }] : []);
  });
  const uniqueCables = [...new Map(cables.map(cable =>
    [JSON.stringify([cable.asset.id, cable.tube, cable.core]), cable])).values()];
  const { rows: nearby } = closures.length && uniqueCables.length ? await client.query<{ point: string; cable: string; interior: boolean }>(`
    SELECT p.id AS point,c.id AS cable,
      ST_IsSimple(c.geometry) AND NOT ST_DWithin(ST_StartPoint(c.geometry)::geography,p.geometry::geography,5)
      AND NOT ST_DWithin(ST_EndPoint(c.geometry)::geography,p.geometry::geography,5) AS interior
    FROM network_assets p CROSS JOIN network_assets c
    WHERE p.id=ANY($1::text[]) AND c.id=ANY($2::text[])
      AND ST_DWithin(c.geometry::geography,p.geometry::geography,5)`,
    [closures.map(item => item.asset.id), uniqueCables.map(item => item.asset.id)]) : { rows: [] };
  const position = new Map(nearby.map(row => [JSON.stringify([row.point, row.cable]), row]));
  const keys = uniqueCables.flatMap(cable => cable.key ? [cable.key] : []);
  const { rows: usage } = keys.length ? await client.query<{ core_key: string; atlas_status: MancoreStatus }>(
    "SELECT core_key,atlas_status FROM mancore_usage WHERE core_key=ANY($1::text[])", [keys]) : { rows: [] };
  const statusByKey = new Map(usage.map(row => [row.core_key, row.atlas_status]));
  const display = (asset: Asset) => ({ ...asset, code: code(asset) || asset.name,
    attributes: Object.fromEntries(Object.entries(asset.attributes).filter(([key]) => !key.startsWith("__") || key === "__kmlStyle")) });
  const summary = (cable: typeof uniqueCables[number]) => ({
    id: cable.asset.id, code: code(cable.asset) || cable.asset.name, tube: cable.tube, core: cable.core,
    status: (cable.key && statusByKey.get(cable.key)) || cable.status, branch: cable.branch,
  });
  const splices = closures.map(({ asset, incoming, outgoing, idleBranch }) => {
    const candidates = (side: typeof incoming) => uniqueCables.filter(cable => side.ref && cable.refs.includes(side.ref) &&
      cable.tube === side.tube && cable.core === side.core && position.has(JSON.stringify([asset.id, cable.asset.id])));
    const pairs = new Map<string, { from: ReturnType<typeof summary>; to: ReturnType<typeof summary> }>();
    for (const from of candidates(incoming)) for (const to of candidates(outgoing)) {
      if (from.asset.id === to.asset.id && (incoming.ref !== outgoing.ref || from !== to ||
        !position.get(JSON.stringify([asset.id, from.asset.id]))?.interior)) continue;
      pairs.set([from.asset.id, to.asset.id].sort().join("|"), { from: summary(from), to: summary(to) });
    }
    const pair = pairs.size === 1 ? [...pairs.values()][0] : undefined;
    return { ...display(asset), incoming, outgoing, pair, idleBranch: idleBranch && incoming.ref !== outgoing.ref,
      state: pair ? "matched" : pairs.size > 1 ? "ambiguous" : "incomplete" };
  });
  const matchedIds = new Set(splices.flatMap(splice => splice.pair ? [splice.pair.from.id, splice.pair.to.id] : []));
  return { cables: uniqueCables.filter(cable => !cable.branch || matchedIds.has(cable.asset.id))
    .map(cable => ({ ...display(cable.asset), ...summary(cable) })), splices };
}

export async function wholesaleKmzEndpoints(client: PoolClient, assetId: string, importId: string,
  endpoints: { nodeA?: string; nodeB?: string; otbA?: string; otbB?: string }) {
  const names = [normalize(endpoints.nodeA), normalize(endpoints.nodeB)];
  if (!names.some(Boolean)) return [];
  const { rows } = await client.query<Asset & { atStart: boolean; atEnd: boolean }>(`
    SELECT p.id,p.name,p.total_cores AS "totalCores",p.attributes,ST_AsGeoJSON(p.geometry)::json AS geometry,
      ST_DWithin(p.geometry::geography,ST_StartPoint(c.geometry)::geography,5) AS "atStart",
      ST_DWithin(p.geometry::geography,ST_EndPoint(c.geometry)::geography,5) AS "atEnd"
    FROM network_assets c JOIN network_assets p ON p.attributes->>'__atlasImportId'=$2
    WHERE c.id=$1 AND GeometryType(c.geometry)='LINESTRING'
      AND p.source='kml' AND GeometryType(p.geometry)='POINT'
      AND EXISTS (SELECT 1 FROM unnest(ARRAY[p.name,p.attributes->>'name',
        p.attributes->>'Name_Old',p.attributes->>'Name Old']) alias(name)
        WHERE upper(btrim(alias.name))=ANY($3::text[]))`,
    [assetId, importId, names.filter(Boolean)]);
  const matched = names.flatMap((name, index) => {
    if (!name) return [];
    const candidates = rows.filter(point => point.atStart !== point.atEnd &&
      [point.name, point.attributes.name, point.attributes.Name_Old, point.attributes["Name Old"]]
        .some(value => normalize(value) === name));
    if (candidates.length !== 1) return [];
    const { id, name: deviceName, totalCores, attributes, geometry, atStart } = candidates[0];
    const label = index === 0 ? endpoints.nodeA : endpoints.nodeB;
    return [{ id, name: label ?? deviceName, totalCores, geometry, atStart, side: index === 0 ? "A" : "B",
      port: index === 0 ? endpoints.otbA : endpoints.otbB,
      attributes: Object.fromEntries(Object.entries(attributes).filter(([key]) => !key.startsWith("__") || key === "__kmlStyle")) }];
  });
  return matched.length === 2 && matched[0].atStart === matched[1].atStart ? [] : matched;
}
