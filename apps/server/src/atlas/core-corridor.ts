import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { audit } from "../database/audit";
import { getCandidateRoutes } from "../booking/booking.service";
import { readTubeConfig } from "./tube-inventory";
import { mancorePortRecord, matchesMancoreCore, readPortDevice, validateFoCutJumper, validatePortAction, verifyCircuitId, type PortAction, type PortDevice } from "./core-port";
import { importMancoreUsage, mancoreUsageRows, recordMancoreSection } from "../network/mancore-usage";

type Reader = Pick<PoolClient, "query">;
type Direction = "toward_A" | "toward_B";
const closureActions = ["splice", "pass-through", "cut", "divert", "repair", "tap", "tap-cut", "jumper"] as const;
type ClosureAction = typeof closureActions[number];
type TerminationStatus = "termination" | "non-termination" | "needs-confirmation" | "unknown";
type Point = {
  key: string; id: string; name: string; meters: number; longitude: number; latitude: number; required: boolean;
  terminationStatus: TerminationStatus;
  attributes: { [key: string]: unknown }; source: string;
  portDevice?: PortDevice | null;
};
const isClosurePoint = (point: Point) => [point.attributes?.Perangkat, point.attributes?.assetKind]
  .some(value => typeof value === "string" && value.trim().toLowerCase() === "closure");
function deviceTerminationStatus(attributes: Point["attributes"] | null): TerminationStatus {
  for (const value of [attributes?.Tipe_Perangkat, attributes?.["Tipe Perangkat"]]) {
    if (typeof value !== "string") continue;
    switch (value.trim().replace(/\s+/gu, " ").toLowerCase()) {
      case "terminasi": return "termination";
      case "non terminasi": return "non-termination";
      case "terminasi (need confirm)": return "needs-confirmation";
    }
  }
  return "unknown";
}
type Record = {
  coreNumber: number; side: "A" | "B" | "R"; pointId: string; direction: Direction | null;
  groupId: string; type: string; peerName: string | null; peerNumber: number | null;
  peerId: string | null; confirmed: boolean; meters: number | null; peerDirection: Direction | null;
  peerSide: string | null; peerMeters: number | null; closureAction: ClosureAction | null;
  portReference: string | null;
  portPatch: { kind: string; port: string; outputPort: string; circuitId?: string } | null;
};

export async function getCoreCorridor(client: Reader, assetId: string) {
  const { rows: [asset] } = await client.query<{ revision: number; length: number }>(
    `SELECT core_revision AS revision, ST_Length(geometry::geography) AS length
     FROM network_assets WHERE id=$1 AND asset_type='segment' AND GeometryType(geometry)='LINESTRING' FOR SHARE`, [assetId]);
  if (!asset) throw new NotFoundException("Kabel tidak ditemukan.");
  const { rows: records } = await client.query<Record>(
    `SELECT c.core_number AS "coreNumber", e.side, e.node_asset_id AS "pointId",
       e.route_physical_side AS direction, e.connection_group_id AS "groupId",
       e.connection_type AS type, e.closure_action AS "closureAction", e.port_reference AS "portReference",
       e.port_patch AS "portPatch", COALESCE(NULLIF(NULLIF(btrim(p.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(p.attributes->>'ID Aset'),''),'-'),p.name) AS "peerName", pc.core_number AS "peerNumber",
       pc.asset_id AS "peerId", e.verification_status='confirmed' AS confirmed,
       e.route_measure_m::float8 AS meters, e.peer_side AS "peerSide",
       e.peer_route_measure_m::float8 AS "peerMeters", e.peer_route_physical_side AS "peerDirection"
     FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
     LEFT JOIN network_cores pc ON pc.id=e.peer_core_id
     LEFT JOIN network_assets p ON p.id=pc.asset_id WHERE c.asset_id=$1`, [assetId]);
  const { rows: middle } = await client.query<Omit<Point, "key" | "required" | "terminationStatus"> & { nearA: boolean; nearB: boolean }>(
    `WITH cable AS (SELECT geometry FROM network_assets WHERE id=$1)
     SELECT point.id, point.name, point.source, point.attributes,
       ST_X(point.geometry) AS longitude, ST_Y(point.geometry) AS latitude,
       ST_DistanceSphere(point.geometry,ST_StartPoint(cable.geometry))<=25 AS "nearA",
       ST_DistanceSphere(point.geometry,ST_EndPoint(cable.geometry))<=25 AS "nearB",
       round((ST_LineLocatePoint(cable.geometry, point.geometry)*$2::float8)::numeric,2)::float8 AS meters
     FROM cable JOIN network_assets point ON point.asset_type='asset'
       AND GeometryType(point.geometry)='POINT' AND point.geometry && ST_Expand(cable.geometry,0.001)
     WHERE ST_DWithin(point.geometry::geography,cable.geometry::geography,25)
       AND (EXISTS (SELECT 1 FROM unnest(ARRAY[point.attributes->>'Perangkat',point.attributes->>'assetKind',
           point.attributes->>'Tipe_Perangkat',point.attributes->>'Tipe Perangkat']) AS t(value)
           WHERE upper(regexp_replace(btrim(value),'[[:space:]]+',' ','g')) IN
             ('OLT','POP','OTB','ODC','ODP','FAT','CLOSURE','SLACK','SLACK / COIL','TIANG','POLE',
              'TERMINASI','NON TERMINASI','TERMINASI (NEED CONFIRM)'))
         OR point.id=ANY($3::text[]))
     ORDER BY meters,point.id`, [assetId, asset.length, records.map(record => record.pointId)]);
  const { rows: ends } = await client.query<Omit<Point, "required" | "terminationStatus">>(
    `SELECT e.side AS key,n.id,n.name,n.source,n.attributes,ST_X(n.geometry) AS longitude,ST_Y(n.geometry) AS latitude,
       CASE e.side WHEN 'A' THEN 0 ELSE $2::float8 END AS meters
     FROM network_segment_endpoints e JOIN network_assets n ON n.id=e.node_asset_id
     WHERE e.segment_id=$1`, [assetId, asset.length]);
  const { rows: cores } = await client.query<{ number: number; available: boolean }>(
    `SELECT c.core_number AS number,c.status='Available' AND NOT EXISTS (
       SELECT 1 FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
       WHERE bc.core_id=c.id AND b.status IN ('Booked','Used')
     ) AS available FROM network_cores c WHERE c.asset_id=$1 ORDER BY c.core_number`, [assetId]);
  const { rows: allocations } = await client.query<{ number: number; start: number; end: number }>(
    `SELECT c.core_number AS number,b.start_m::float8 AS start,b.end_m::float8 AS "end"
      FROM network_core_section_usage b JOIN network_cores c ON c.id=b.core_id
      WHERE c.asset_id=$1 AND b.status IN ('Booked','Used')`, [assetId]);
  const requiredIds = new Set(records.filter(record => record.side === "R").map(record => record.pointId));
  const points: Point[] = [...ends.map(point => ({ ...point, terminationStatus: deviceTerminationStatus(point.attributes), required: false })),
    ...middle.flatMap(point => {
      if (ends.some(end => end.id === point.id)) return [];
      const terminationStatus = deviceTerminationStatus(point.attributes);
      const recorded = requiredIds.has(point.id);
      if (recorded || (point.meters > 25 && point.meters < asset.length - 25)) {
        return [{ ...point, key: `R:${point.id}`, terminationStatus, required: recorded || terminationStatus === "termination" }];
      }
      if (point.nearA && !ends.some(end => end.key === "A")) return [{ ...point, key: `A:${point.id}`, meters: 0, terminationStatus, required: false }];
      if (point.nearB && !ends.some(end => end.key === "B")) return [{ ...point, key: `B:${point.id}`, meters: asset.length, terminationStatus, required: false }];
      return [];
    })];
  return { ...asset, points: points.map(point => ({ ...point, portDevice: readPortDevice(point.attributes, point.name) })), cores, allocations, records };
}

export function corridorPoints(points: Point[], from: string, to: string) {
  const start = points.find(point => point.key === from);
  const end = points.find(point => point.key === to);
  if (!start || !end || Math.abs(start.meters - end.meters) < 0.1) {
    throw new BadRequestException("Pilih dua posisi berbeda pada kabel yang sama.");
  }
  const low = Math.min(start.meters, end.meters);
  const high = Math.max(start.meters, end.meters);
  const stops = points.filter(point => point.required && point.meters > low && point.meters < high)
    .sort((a, b) => (a.meters - b.meters) * Math.sign(end.meters - start.meters));
  const route = [start, ...stops, end];
  if (route.some((point, index) => index > 0 && Math.abs(point.meters - route[index - 1].meters) < 0.1)) {
    throw new ConflictException("Ada titik wajib yang bertumpuk pada posisi yang sama. Periksa data kabel.");
  }
  return route;
}

export async function planCoreCorridor(client: Reader, assetId: string, from: string, destinationId: string, to: string) {
  const origin = await getCoreCorridor(client, assetId);
  const destination = assetId === destinationId ? origin : await getCoreCorridor(client, destinationId);
  const start = origin.points.find(point => point.key === from);
  const end = destination.points.find(point => point.key === to);
  if (!start || !end) throw new BadRequestException("Pilih titik awal dan akhir yang valid.");
  // A single shared point is edited by the existing point splice editor.
  if (start.id === end.id) return [];
  const candidates = assetId === destinationId
    ? [{ cableIds: [assetId], junctionIds: [] }]
    : await getCandidateRoutes(client, start.id, end.id, 1, [], {
      firstCable: assetId, lastCable: destinationId, startMeters: start.meters, endMeters: end.meters,
    });
  const plans = [];
  const dataByCable = new Map([[assetId, origin], [destinationId, destination]]);
  for (const candidate of candidates) {
    if (candidate.cableIds.length > 20 || new Set(candidate.cableIds).size !== candidate.cableIds.length) continue;
    const nodeIds = [start.id, ...candidate.junctionIds, end.id];
    const spans = [];
    const cables: (Awaited<ReturnType<typeof getCoreCorridor>> & {
      id: string; name: string; geometry: { type: "LineString"; coordinates: number[][] };
      config: ReturnType<typeof readTubeConfig>;
      mancoreKind?: string;
      portReferences: { coreNumber: number; olt?: string; ratio?: string; pon?: string; otbType?: string; otbPort?: string }[];
    })[] = [];
    for (const [index, cableId] of candidate.cableIds.entries()) {
      let data = dataByCable.get(cableId);
      if (!data) { data = await getCoreCorridor(client, cableId); dataByCable.set(cableId, data); }
      const a = index === 0 ? start : data.points.find(point => point.id === nodeIds[index]);
      const b = index === candidate.cableIds.length - 1 ? end : data.points.find(point => point.id === nodeIds[index + 1]);
      if (!a || !b || Math.abs(a.meters - b.meters) < 0.1) break;
      const { rows: [cable] } = await client.query(
        `SELECT COALESCE(NULLIF(NULLIF(btrim(attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(attributes->>'ID Aset'),''),'-'),name) AS name,ST_AsGeoJSON(geometry)::json AS geometry,
          attributes->'__tubeConfig' AS config,
          attributes->'__mancore' AS mancore
          FROM network_assets WHERE id=$1`, [cableId]);
      const points = corridorPoints(data.points, a.key, b.key);
      const { mancore, ...geometryAndName } = cable;
      const config = cable.config ?? readTubeConfig({});
      const portReferences = mancore?.kind === "ftth" ? data.cores.flatMap(core => {
        const record = mancorePortRecord({ __mancore: mancore }, config, core.number);
        return record ? [{ coreNumber: core.number, ...record.reference }] : [];
      }) : [];
      cables.push({ id: cableId, ...geometryAndName, ...data, config, mancoreKind: mancore?.kind, portReferences });
      for (let i = 1; i < points.length; i++) spans.push({ cableId, from: points[i - 1], to: points[i] });
    }
    if (cables.length === candidate.cableIds.length && spans.length <= 128) {
      plans.push({ id: JSON.stringify([candidate.cableIds, nodeIds]), cables, spans });
    }
  }
  return [...new Map(plans.map(plan => [plan.id, plan])).values()];
}

export async function saveCoreCorridor(client: PoolClient, assetId: string, actorId: string, body: unknown) {
  const input = (body ?? {}) as { from?: unknown; to?: unknown; revision?: unknown; cores?: unknown; replaceGroups?: unknown; destinationId?: string; routeId?: string; revisions?: { [id: string]: number }; closureActions?: unknown; downstreamId?: string; portActions?: { junctions?: unknown; end?: unknown } };
  if (typeof input.from !== "string" || typeof input.to !== "string" || (!input.destinationId && !Number.isSafeInteger(input.revision)) ||
    !Array.isArray(input.cores) || !input.cores.length || input.cores.length > 128 ||
    !input.cores.every(span => Array.isArray(span) && span.length > 0 && span.length <= 288 &&
      span.every(Number.isSafeInteger) && new Set(span).size === span.length) ||
    !Array.isArray(input.replaceGroups) || input.replaceGroups.length > 4096 ||
    !input.replaceGroups.every(group => typeof group === "string" && /^[0-9a-f-]{36}$/i.test(group)) ||
    input.cores.flat().length > 4096) {
    throw new BadRequestException("Pilihan ruas atau core tidak valid.");
  }
  const destinationId = input.destinationId ?? assetId;
  const revisions = input.revisions ?? { [assetId]: input.revision };
  const ids = Object.keys(revisions);
  if (typeof destinationId !== "string" || ids.length > 20 || !ids.includes(assetId) ||
    !ids.includes(destinationId) || ids.some(id => !Number.isSafeInteger(revisions[id]))) {
    throw new BadRequestException("Revisi rute tidak valid.");
  }
  await client.query(`SELECT id FROM network_assets WHERE id=ANY($1::text[]) OR id IN (
    SELECT p.asset_id FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
    JOIN network_cores p ON p.id=e.peer_core_id WHERE c.asset_id=ANY($1::text[])
  ) ORDER BY id FOR UPDATE`, [ids]);
  const plans = await planCoreCorridor(client, assetId, input.from, destinationId, input.to);
  const plan = input.routeId ? plans.find(candidate => candidate.id === input.routeId) : plans[0];
  if (!plan || plan.cables.some(cable => revisions[cable.id] !== cable.revision)) {
    throw new ConflictException("Data kabel atau rute berubah. Muat ulang dan tinjau kembali rute.");
  }
  const spans = input.cores as number[][];
  const lanes = spans[0].length;
  if (spans.length !== plan.spans.length || spans.some(span => span.length !== lanes)) {
    throw new BadRequestException("Lengkapi jumlah core yang sama pada semua ruas.");
  }
  const closure = input.closureActions !== undefined;
  const ports = input.portActions;
  const physicalOnly = closure || ports !== undefined;
  if (ports !== undefined && (!ports || closure || !Array.isArray(ports.junctions) || !Array.isArray(ports.end) ||
    ports.junctions.length !== spans.length - 1 || ports.end.length !== lanes ||
    !ports.junctions.every(row => Array.isArray(row) && row.length === lanes) ||
    ![...ports.junctions.flat(), ...ports.end].some(value => value != null))) {
    throw new BadRequestException("Lengkapi tindakan port pada rute.");
  }
  if (closure && (!Array.isArray(input.closureActions) || input.closureActions.length !== spans.length - 1 ||
    !input.closureActions.length || !input.closureActions.every(row => Array.isArray(row) && row.length === lanes &&
      row.every(action => action === null || closureActions.includes(action))) || !input.closureActions.flat().some(Boolean))) {
    throw new BadRequestException("Lengkapi tindakan closure untuk setiap pasangan core.");
  }
  const actions = input.closureActions as (ClosureAction | null)[][] | undefined;
  const downstreamId = input.downstreamId;
  if (downstreamId !== undefined && (!actions?.some(row => row.includes("divert") || row.includes("tap-cut")) ||
    !ids.includes(downstreamId) || plan.cables.some(cable => cable.id === downstreamId))) {
    throw new BadRequestException("Pilih kabel hilir yang terpisah dari rute pengalihan.");
  }
  const downstreamData = downstreamId ? await getCoreCorridor(client, downstreamId) : undefined;
  if (downstreamData && downstreamData.revision !== revisions[downstreamId!]) {
    throw new ConflictException("Data kabel hilir berubah. Muat ulang pilihan.");
  }
  const { rows: cores } = await client.query<{ id: string; cableId: string; number: number }>(
    `SELECT c.id,c.asset_id AS "cableId", c.core_number AS number
      FROM network_cores c WHERE c.asset_id=ANY($1::text[]) AND c.core_number=ANY($2::int[]) ORDER BY c.id FOR UPDATE OF c`,
    [ids, [...new Set(spans.flat())]]);
  const coreByNumber = new Map(cores.map(core => [`${core.cableId}:${core.number}`, core]));
  const cables = new Map(plan.cables.map(cable => [cable.id, cable]));
  const special = actions?.flat().some(action => action === "tap" || action === "tap-cut" || action === "jumper");
  const { rows: specialAssets } = special ? await client.query<{ id: string; attributes: { [key: string]: unknown } }>(
    "SELECT id, attributes FROM network_assets WHERE id=ANY($1::text[])", [ids]
  ) : { rows: [] };
  const attributesByCable = new Map(specialAssets.map(asset => [asset.id, asset.attributes]));
  const usageKeys = specialAssets.flatMap(asset => mancoreUsageRows(asset.attributes, "segment").flatMap(row => row.key ? [row.key] : []));
  const { rows: statuses } = usageKeys.length ? await client.query<{ core_key: string; atlas_status: string }>(
    "SELECT core_key, atlas_status FROM mancore_usage WHERE core_key=ANY($1::text[]) FOR SHARE", [usageKeys]
  ) : { rows: [] };
  const atlasStatus = new Map(statuses.map(row => [row.core_key, row.atlas_status]));
  const mancoreKind = (id: string) => (attributesByCable.get(id)?.__mancore as { kind?: string } | undefined)?.kind;
  type End = { cable: string; number: number; id: string; point: Point; side: string; meters: number | null; direction: Direction | null };
  const endFor = (index: number, number: number, incoming: boolean): End => {
    const span = plan.spans[index];
    const point = incoming ? span.to : span.from;
    const side = point.key.split(":")[0];
    const forward = span.from.meters < span.to.meters;
    return { cable: span.cableId, number, id: coreByNumber.get(`${span.cableId}:${number}`)!.id, point, side,
      meters: side === "R" ? point.meters : null,
      direction: side === "R" ? (forward === incoming ? "toward_A" : "toward_B") : null };
  };
  for (const [index, numbers] of spans.entries()) {
    const span = plan.spans[index];
    const data = cables.get(span.cableId)!;
    const low = Math.min(span.from.meters, span.to.meters);
    const high = Math.max(span.from.meters, span.to.meters);
    for (const number of numbers) {
      if (!coreByNumber.has(`${span.cableId}:${number}`) ||
        (!physicalOnly && (!data.cores.some(core => core.number === number && core.available) ||
        data.allocations.some(item => item.number === number && item.start < high && low < item.end)))) {
        throw new ConflictException(`Ruas ${index + 1}: Core ${number} tidak tersedia.`);
      }
      if (data.records.some(record => record.coreNumber === number && record.side === "R" &&
        record.meters !== null && record.meters > low + 0.1 && record.meters < high - 0.1)) {
        throw new ConflictException(`Ruas ${index + 1}: Core ${number} punya titik putus di dalam ruas. Periksa data kabel.`);
      }
    }
  }
  const groups = new Set<string>();
  const splices: { a: End; b: End; action?: ClosureAction; port?: PortAction }[] = [];
  const deviceEnds: { end: End; port: PortAction }[] = [];
  const cuts: End[] = [];
  const idleDownstream: End[] = [];
  const relabels = new Map<string, ClosureAction>();
  const retainedPortGroups = new Set<string>();
  const recordsAt = (end: End) => (cables.get(end.cable)?.records ?? downstreamData?.records ?? []).filter(record =>
    record.coreNumber === end.number && record.side === end.side && record.pointId === end.point.id &&
    (!record.direction || record.direction === end.direction));
  const matches = (record: Record, end: End, peer: End) =>
    record.direction === end.direction && record.meters === end.meters &&
    record.peerId === peer.cable && record.peerNumber === peer.number && record.peerSide === peer.side &&
    record.peerMeters === peer.meters && record.peerDirection === peer.direction;
  spans.slice(0, -1).forEach((numbers, index) => numbers.forEach((number, lane) => {
    const a = endFor(index, number, true);
    const b = endFor(index + 1, spans[index + 1][lane], false);
    const action = actions?.[index][lane] ?? undefined;
    const rawPort = (ports?.junctions as unknown[][] | undefined)?.[index][lane];
    if (ports && rawPort == null && a.point.portDevice) return;
    const port = rawPort == null ? undefined : validatePortAction(rawPort, a.point.portDevice ?? null, true);
    if (port && (a.cable === b.cable || a.side === "R" || b.side === "R" || a.point.id !== b.point.id)) {
      throw new BadRequestException("Patch memerlukan dua ujung kabel berbeda pada perangkat yang sama.");
    }
    const isClosure = isClosurePoint(a.point);
    const isTap = action === "tap" || action === "tap-cut";
    if (action && !isTap && !isClosure) {
      throw new BadRequestException("Tindakan closure hanya dapat dicatat pada aset Closure.");
    }
    if (isTap && (isClosure || a.point.id !== b.point.id || a.cable === b.cable || a.side !== "R" || b.side === "R" ||
      mancoreKind(a.cable) !== "ftth" || mancoreKind(b.cable) !== "ftth" ||
      (action === "tap-cut" && downstreamId && mancoreKind(downstreamId) !== "ftth"))) {
      throw new BadRequestException("Tap FTTH memerlukan titik tengah kabel induk dan ujung kabel cabang pada titik yang sama di luar closure.");
    }
    if (action === "jumper") {
      if (a.cable === b.cable || a.point.id !== b.point.id || a.side === "R" || b.side === "R" ||
        mancoreKind(a.cable) !== "wholesale" || mancoreKind(b.cable) !== "wholesale") {
        throw new BadRequestException("Jumper FO Cut memerlukan ujung dua aset Wholesale pada closure yang sama.");
      }
      const first = mancorePortRecord(attributesByCable.get(a.cable)!, cables.get(a.cable)!.config, a.number);
      const second = mancorePortRecord(attributesByCable.get(b.cable)!, cables.get(b.cable)!.config, b.number);
      if (!first?.key || !second?.key) throw new ConflictException("Identitas Mancore kedua core jumper perlu ditinjau.");
      validateFoCutJumper(
        { ...first, number: a.number, status: atlasStatus.get(first.key) ?? first.status },
        { ...second, number: b.number, status: atlasStatus.get(second.key) ?? second.status },
      );
    }
    if ((action === "repair" || action === "pass-through" || action === "cut") &&
      (a.cable !== b.cable || a.id !== b.id || a.side !== "R" || b.side !== "R" || a.direction === b.direction)) {
      throw new BadRequestException("Perbaikan, pass-through, dan cut memerlukan core yang sama pada dua sisi kabel di closure.");
    }
    if (action === "divert" || action === "tap-cut") {
      if (a.cable === b.cable) throw new BadRequestException("Pilih kabel feeder yang berbeda dari kabel asal.");
      const point = downstreamData?.points.find(item => item.id === a.point.id && /^[AB](?::|$)/u.test(item.key));
      const downstreamCore = downstreamId && coreByNumber.get(`${downstreamId}:${number}`);
      let downstream: End;
      if (downstreamId) {
        if (!point || !downstreamCore) throw new BadRequestException("Core hilir harus berada pada ujung kabel di closure yang sama.");
        downstream = { cable: downstreamId, number, id: downstreamCore.id, point, side: point.key[0], meters: null, direction: null };
      } else {
        if (a.side !== "R" || !a.direction) throw new BadRequestException("Pilih kabel hilir atau gunakan titik tengah kabel asal.");
        downstream = { ...a, direction: a.direction === "toward_A" ? "toward_B" : "toward_A" };
      }
      const downstreamRecords = recordsAt(downstream);
      idleDownstream.push(downstream);
      if (!(downstreamRecords.length === 1 && downstreamRecords[0].closureAction === "cut")) {
        downstreamRecords.forEach(record => groups.add(record.groupId));
        cuts.push(downstream);
      }
    }
    const oldA = recordsAt(a);
    const oldB = recordsAt(b);
    const samePort = !port || (oldA[0]?.portPatch?.kind === port.kind && oldA[0].portPatch.port === port.port &&
      oldA[0].portPatch.outputPort === port.outputPort && oldA[0].portPatch.circuitId === port.circuitId);
    if (action !== "cut" && samePort && oldA.length === 1 && oldB.length === 1 && oldA[0].groupId === oldB[0].groupId &&
      matches(oldA[0], a, b) && matches(oldB[0], b, a)) {
      if (action && oldA[0].closureAction !== action) relabels.set(oldA[0].groupId, action);
      return;
    }
    [...oldA, ...oldB].forEach(record => groups.add(record.groupId));
    if (port) {
      for (const [records, ref] of [[oldA, port.port], [oldB, port.outputPort]] as const) {
        if (records.length === 1 && records[0].type === "device_port" && records[0].portReference === ref) {
          retainedPortGroups.add(records[0].groupId);
        }
      }
    }
    if (action === "cut") { cuts.push(a, b); idleDownstream.push(b); }
    else splices.push({ a, b, action, port });
  }));
  const endPorts = ports?.end as unknown[] | undefined;
  for (const [lane, raw] of endPorts?.entries() ?? []) {
    if (raw == null) continue;
    const last = spans.length - 1;
    const end = endFor(last, spans[last][lane], true);
    if (end.side === "R") throw new BadRequestException("Terminasi port harus berada di ujung kabel.");
    const port = validatePortAction(raw, end.point.portDevice ?? null, false);
    const old = recordsAt(end);
    if (old.length === 1 && old[0].type === "device_port" && old[0].portReference === port.port &&
      old[0].portPatch?.kind === port.kind) continue;
    old.forEach(record => groups.add(record.groupId));
    deviceEnds.push({ end, port });
  }
  const changedEnds = [
      ...deviceEnds.map(({ end }) => end),
      ...splices.flatMap(({ a,b }) => [a,b]),
      ...cuts,
  ];
  if (changedEnds.length) {
    const { rows: odpConflict } = await client.query(`
      SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS checked(core_id bigint,node_id text)
      JOIN network_odp_splitters s ON s.odp_asset_id=checked.node_id AND s.input_core_id=checked.core_id LIMIT 1
    `, [JSON.stringify(changedEnds.map(end => ({core_id:end.id,node_id:end.point.id})))]);
    if (odpConflict.length) throw new ConflictException("Core ini sudah tercatat sebagai input splitter ODP.");
  }
  if (ports) {
    const portEnds = [...deviceEnds.map(({ end }) => end),...splices.flatMap(({ a,b,port }) => port ? [a,b] : [])];
    const { rows: splitterConflict } = await client.query(`
      SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS checked(core_id bigint,node_id text)
      JOIN network_odc_splitters s ON s.odc_asset_id=checked.node_id
      LEFT JOIN network_odc_splitter_outputs o ON o.splitter_id=s.id
      WHERE checked.core_id IN (s.feeder_core_id,o.distribution_core_id) LIMIT 1
    `, [JSON.stringify(portEnds.map(end => ({core_id:end.id,node_id:end.point.id})))]);
    if (splitterConflict.length) throw new ConflictException("Core ini sudah menjadi bagian dari splitter ODC.");
    const pendingPorts = [
      ...deviceEnds.map(({ end, port }) => ({ node: end.point.id, refs: [port.port] })),
      ...splices.flatMap(({ a, port }) => port ? [{ node: a.point.id, refs: [...new Set([port.port, port.outputPort!])] }] : []),
    ];
    const nodes = [...new Set(pendingPorts.map(row => row.node))];
    await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE", [nodes]);
    const { rows: upstreamPorts } = await client.query<{ node: string; port: string }>(`
      SELECT n.id AS node,u.otb_port AS port FROM network_assets n JOIN network_olt_uplinks u ON u.otb_key=
        COALESCE('kmz:'||NULLIF(NULLIF(upper(btrim(COALESCE(n.attributes->>'ID_Aset',n.attributes->>'ID Aset'))),''),'-'),'asset:'||n.id)
      WHERE n.id=ANY($1::text[])`, [nodes]);
    const reserved = new Set(upstreamPorts.map(row => JSON.stringify([row.node, row.port])));
    const { rows: occupied } = await client.query<{ node: string; port: string }>(`
      SELECT node_asset_id AS node, upper(btrim(COALESCE(port_patch->>'port', port_reference))) AS port
      FROM network_core_end_connections
      WHERE node_asset_id=ANY($1::text[]) AND NOT (connection_group_id=ANY($2::uuid[]))
        AND COALESCE(port_patch->>'port', port_reference) IS NOT NULL`, [nodes, [...groups]]);
    const usedPorts = new Set(occupied.map(row => JSON.stringify([row.node, row.port])));
    for (const row of pendingPorts) for (const ref of row.refs) {
      const key = JSON.stringify([row.node, ref]);
      if (reserved.has(key) || usedPorts.has(key)) throw new ConflictException(`Port ${ref} sudah dipakai pada perangkat ini.`);
      usedPorts.add(key);
    }
    const { rows: portAssets } = await client.query<{ id: string; attributes: { [key: string]: unknown } }>(
      "SELECT id, attributes FROM network_assets WHERE id=ANY($1::text[])", [ids]
    );
    const attrs = new Map(portAssets.map(row => [row.id, row.attributes]));
    const mancore = (end: End) => mancorePortRecord(attrs.get(end.cable) ?? {}, cables.get(end.cable)!.config, end.number);
    for (const { a, b, port } of splices) {
      if (port?.kind !== "wholesale") continue;
      const { rows: recorded } = await client.query<{ circuit: string }>(
        "SELECT DISTINCT port_patch->>'circuitId' AS circuit FROM network_core_end_connections WHERE core_id=ANY($1::bigint[]) AND port_patch ? 'circuitId'", [[a.id, b.id]]
      );
      verifyCircuitId(port.circuitId!, [mancore(a)?.circuitId, mancore(b)?.circuitId, ...recorded.map(row => row.circuit)]);
    }
    for (const { end, port } of deviceEnds) {
      if (port.kind !== "spare") continue;
      const row = mancore(end);
      const { rows: [status] } = await client.query<{ status: string }>(
      "SELECT status FROM network_core_booking_status WHERE id=$1", [end.id]
      );
      const { rows: [usage] } = row?.key
        ? await client.query<{ atlas_status: string }>("SELECT atlas_status FROM mancore_usage WHERE core_key=$1", [row.key])
        : { rows: [] };
      if (status?.status !== "Available" || (usage?.atlas_status ?? row?.status) === "Used") {
        throw new ConflictException("Core yang masih dipakai tidak dapat dicatat sebagai spare ODC.");
      }
    }
  }
  if (cuts.length) {
    const cutIds = [...new Set(cuts.map(cut => cut.id))];
    const { rows: busy } = await client.query(
      "SELECT 1 FROM network_core_booking_status WHERE id=ANY($1::bigint[]) AND status IN ('Booked','Used') LIMIT 1", [cutIds]
    );
    if (busy.length) throw new ConflictException("Core yang akan diputus masih memiliki pemakaian atau booking aktif.");
  }
  const confirmedGroups = new Set(input.replaceGroups as string[]);
  if (groups.size !== confirmedGroups.size || [...groups].some(group => !confirmedGroups.has(group))) {
    throw new ConflictException("Daftar sambungan lama berubah. Tinjau dan konfirmasi kembali penggantian.");
  }
  const { rows: affected } = await client.query<{ id: string; asset_id: string; retained: boolean }>(
    `SELECT c.id,c.asset_id,bool_and(e.connection_group_id=ANY($2::uuid[])) AS retained
       FROM network_core_end_connections e JOIN network_cores c
       ON c.id IN (e.core_id,e.peer_core_id) WHERE e.connection_group_id=ANY($1::uuid[])
       GROUP BY c.id,c.asset_id`, [[...groups], [...retainedPortGroups]]);
  if (affected.length) {
    const { rows: busy } = await client.query(
      `SELECT 1 FROM network_core_booking_status WHERE id=ANY($1::bigint[]) AND status IN ('Booked','Used')
       UNION ALL SELECT 1 FROM network_cores WHERE id=ANY($2::bigint[]) AND status='Booked'
       UNION ALL SELECT 1 FROM booking_core_sections WHERE core_id=ANY($2::bigint[]) AND status IN ('Booked','Used')
       UNION ALL SELECT 1 FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
        WHERE bc.core_id=ANY($2::bigint[]) AND b.status IN ('Booked','Used')
       LIMIT 1`,
      [affected.filter(core => !core.retained).map(core => core.id), affected.filter(core => core.retained).map(core => core.id)]);
    if (busy.length) throw new ConflictException("Sambungan lama memiliki booking aktif dan tidak dapat diganti dari editor ini.");
    const { rows: previous } = await client.query(
      "SELECT * FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [[...groups]]);
    await audit(client, actorId, "CORE_CONNECTIONS_PREVIOUS", "ASSET", assetId, { connections: previous });
    await client.query("DELETE FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [[...groups]]);
  }
  for (const [group, action] of relabels) {
    await client.query("UPDATE network_core_end_connections SET closure_action=$2 WHERE connection_group_id=$1", [group, action]);
  }
  for (const end of [...splices.flatMap(({ a, b }) => [a, b]), ...deviceEnds.map(item => item.end)]) {
      if (end.side === "R") continue;
      const endpoint = await client.query(`INSERT INTO network_segment_endpoints
        (segment_id,side,node_asset_id,verification_status,source,created_by)
        VALUES ($1,$2,$3,'confirmed','Data operasional',$4)
        ON CONFLICT(segment_id,side) DO UPDATE SET updated_at=now()
        WHERE network_segment_endpoints.node_asset_id=EXCLUDED.node_asset_id RETURNING segment_id`,
      [end.cable, end.side, end.point.id, actorId]);
      if (!endpoint.rowCount) throw new ConflictException("Ujung kabel tercatat pada aset lain. Muat ulang pilihan.");
  }
  for (const { a, b, action, port } of splices) {
    await client.query(`INSERT INTO network_core_end_connections
      (connection_group_id,connection_type,core_id,side,node_asset_id,route_measure_m,peer_core_id,peer_side,
       peer_route_measure_m,verification_status,source,created_by,route_physical_side,peer_route_physical_side,closure_action,port_patch)
      VALUES ($1,'splice',$2,$4,$6,$7,$3,$5,$8,'confirmed','Editor ruas core',$9,$10,$11,$12,$13),
             ($1,'splice',$3,$5,$6,$8,$2,$4,$7,'confirmed','Editor ruas core',$9,$11,$10,$12,$14)`,
    [randomUUID(), a.id, b.id, a.side, b.side, a.point.id, a.meters, b.meters, actorId, a.direction, b.direction,
      action ?? null, port ?? null, port ? {
        ...port, port: port.outputPort, outputPort: port.port, capacity: port.outputCapacity, outputCapacity: port.capacity,
      } : null]);
  }
  for (const { end, port } of deviceEnds) {
    await client.query(`INSERT INTO network_core_end_connections
      (connection_group_id,connection_type,core_id,side,node_asset_id,port_reference,source,created_by,port_patch)
      VALUES ($1,'device_port',$2,$3,$4,$5,'Editor ruas core',$6,$7)`,
    [randomUUID(), end.id, end.side, end.point.id, port.port, actorId, port]);
  }
  for (const cut of cuts) {
    await client.query(`INSERT INTO network_core_end_connections
      (connection_group_id,connection_type,core_id,side,node_asset_id,route_measure_m,
       verification_status,source,created_by,route_physical_side,closure_action)
      VALUES ($1,'termination',$2,$3,$4,$5,'confirmed','Editor ruas core',$6,$7,'cut')`,
    [randomUUID(), cut.id, cut.side, cut.point.id, cut.meters, actorId, cut.direction]);
  }
  const { rows: ftthAssets } = await client.query<{ id: string; attributes: { [key: string]: unknown }; config: unknown }>(
    `SELECT id,attributes,attributes->'__tubeConfig' AS config
    FROM network_assets WHERE id=ANY($1::text[]) AND source='kml' AND attributes->'__mancore'->>'kind'='ftth'`,
    [ids]
  );
  for (const asset of ftthAssets) {
    const config = readTubeConfig({ __tubeConfig: asset.config });
    const entries = mancoreUsageRows(asset.attributes, "segment");
    const connection = cables.get(asset.id) ?? downstreamData;
    if (!connection) continue;
    const saveSection = async (number: number, start: number, end: number, label: string, cut = false) => {
      const matches = entries.filter(row => matchesMancoreCore(row, config, number));
      const row = matches.length === 1 ? matches[0] : undefined;
      const key = row?.key ?? row?.pendingKey;
      if (!row || !key) return;
      await importMancoreUsage(client, [{ key, status: row.status }], true);
      await recordMancoreSection(client, key, start, end, label, cut);
    };
    const selected = plan.spans.flatMap((span, index) => span.cableId === asset.id ? spans[index].map(number => ({ span, number })) : []);
    for (const { span, number } of selected) {
      const [a,b] = [span.from, span.to].sort((a, b) => a.meters - b.meters);
      await saveSection(number,a.meters,b.meters,`${a.name} → ${b.name}`);
    }
    for (const cut of idleDownstream.filter(end => end.cable === asset.id)) {
      const towardA = cut.side === "B" || cut.direction === "toward_A";
      const position = cut.point.meters;
      const neighbor = connection.points.filter(point => point.required &&
        (towardA ? point.meters < position - 0.1 : point.meters > position + 0.1))
        .sort((a,b) => Math.abs(a.meters-position)-Math.abs(b.meters-position))[0];
      const edge = neighbor?.meters ?? (towardA ? 0 : connection.length);
      await saveSection(cut.number,Math.min(position,edge),Math.max(position,edge),
        `${cut.point.name} → ${neighbor?.name ?? (towardA ? "Ujung A" : "Ujung B")}`,true);
    }
  }
  if (splices.length) {
    const ids = [...new Set([...splices.flatMap(splice => [splice.a.id, splice.b.id]), ...affected.map(core => core.id)])];
    await client.query("DELETE FROM network_core_inspections WHERE core_id=ANY($1::bigint[])", [ids]);
    await client.query(`UPDATE network_assets SET core_revision=core_revision+1,updated_at=now(),
      attributes=COALESCE(attributes,'{}') || jsonb_build_object('__coreUsageVerified',false,
        '__coreUsageVerification',COALESCE(attributes->'__coreUsageVerification','{}') ||
        '{"verified":false,"reviewRequired":true}'::jsonb)
      WHERE id=ANY($1::text[])`, [[...new Set([...plan.cables.map(cable => cable.id), ...cuts.map(cut => cut.cable), ...affected.map(core => core.asset_id)])]]);
  } else {
    await client.query(`UPDATE network_assets SET core_revision=core_revision+1,updated_at=now()
      WHERE id=ANY($1::text[])`, [[...new Set([...plan.cables.map(cable => cable.id), ...cuts.map(cut => cut.cable)])]]);
  }
  await audit(client, actorId, "CORE_CORRIDOR_SAVED", "ASSET", assetId, {
    route: plan.spans.map(span => ({ cableId: span.cableId, from: span.from.key, to: span.to.key })), spans, closureActions: actions, portActions: ports, replacedGroups: [...groups],
  });
  return { saved: true, allocations: 0, splices: splices.length, cuts: cuts.length };
}
