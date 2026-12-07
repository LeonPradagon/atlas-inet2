import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit } from "../database/audit";
import type { Database } from "../database/database";

export const tubeColors = ["Biru", "Oranye", "Hijau", "Cokelat", "Abu-abu", "Putih", "Merah", "Hitam", "Kuning", "Ungu", "Merah muda", "Toska"];
export type TubeConfig = { coresPerTube: number; colors: string[]; confirmed: boolean };
export type CoreEditOptions = {
  expectedRevision?: number;
  finalize?: boolean;
  replaceGroupIds?: string[];
  peerRevisions?: Record<string, number>;
  reviewedEndpoints?: boolean;
  admin?: boolean;
};

export function readTubeConfig(attributes: Record<string, unknown>): TubeConfig {
  const saved = attributes.__tubeConfig as TubeConfig | undefined;
  if (saved && Number.isInteger(saved.coresPerTube) && saved.coresPerTube > 0 &&
      Array.isArray(saved.colors) && saved.colors.length && saved.colors.every(color => typeof color === "string" && color.trim())) {
    return saved;
  }
  return { coresPerTube: 12, colors: tubeColors, confirmed: false };
}

export function tubeReference(coreNumber: number, config: TubeConfig) {
  const index = Math.floor((coreNumber - 1) / config.coresPerTube);
  const group = Math.floor(index / config.colors.length) + 1;
  return {
    tube: index + 1,
    tubeColor: config.colors[index % config.colors.length],
    tubeGroup: group,
    coreInTube: (coreNumber - 1) % config.coresPerTube + 1,
    label: `Tube ${config.colors[index % config.colors.length]}${group > 1 ? ` · Kelompok ${group}` : ""} · Core ${(coreNumber - 1) % config.coresPerTube + 1}`,
  };
}

export async function inventory(client: PoolClient, assetId: string) {
  const { rows: globalRows } = await client.query("SELECT value FROM app_settings WHERE key='tube_config'");
  const globalConfig = (globalRows[0]?.value ?? { coresPerTube: 12, colors: tubeColors, confirmed: false }) as TubeConfig;
  const { rows } = await client.query(
    `SELECT id,name,total_cores AS "totalCores",attributes,core_revision AS revision,
      ST_AsGeoJSON(geometry)::json AS geometry,ST_Length(geometry::geography) AS "lengthMeters"
     FROM network_assets WHERE id=$1 AND asset_type='segment' FOR SHARE`, [assetId]);
  const asset = rows[0];
  if (!asset) throw new NotFoundException("Kabel tidak ditemukan.");
  const config = (asset.attributes?.__tubeConfig as TubeConfig | undefined) ?? globalConfig;
  const { rows: cores } = await client.query(
    `SELECT c.id,c.core_number AS "coreNumber",s.status,c.status AS "inventoryStatus",
      i.checked_at AS "checkedAt",i.checked_by AS "checkedBy",
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',e.id,'side',e.side,'nodeAssetId',e.node_asset_id,'nodeAssetName',n.name,
        'longitude',ST_X(n.geometry),'latitude',ST_Y(n.geometry),
        'routeMeasureM',e.route_measure_m,'routePhysicalSide',e.route_physical_side,
        'connectionType',e.connection_type,'portReference',e.port_reference,
        'connectionGroupId',e.connection_group_id,'verificationStatus',e.verification_status,
        'peerSegmentId',p.asset_id,'peerSegmentName',COALESCE(NULLIF(NULLIF(btrim(pa.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(pa.attributes->>'ID Aset'),''),'-'),pa.name),'peerCoreNumber',p.core_number,
        'peerSide',e.peer_side,'peerRouteMeasureM',e.peer_route_measure_m,
        'peerRoutePhysicalSide',e.peer_route_physical_side,
        'peerConfig',pa.attributes->'__tubeConfig',
        'peerStatus',(SELECT status FROM network_core_booking_status WHERE id=p.id),
        'peerBookings',COALESCE((SELECT jsonb_agg(booking) FROM (
          SELECT b.id AS "bookingId",b.customer,bs.status FROM booking_core_sections bs
            JOIN bookings b ON b.id=bs.booking_id WHERE bs.core_id=p.id AND bs.status IN ('Booked','Used')
          UNION SELECT b.id,b.customer,b.status FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
            WHERE bc.core_id=p.id AND b.status IN ('Booked','Used')) booking),'[]'::jsonb)
        ) ORDER BY e.side,e.route_measure_m,e.id)
        FROM network_core_end_connections e JOIN network_assets n ON n.id=e.node_asset_id
        LEFT JOIN network_cores p ON p.id=e.peer_core_id LEFT JOIN network_assets pa ON pa.id=p.asset_id
        WHERE e.core_id=c.id),'[]') AS connections,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'bookingId',b.id,'customer',COALESCE(b.customer,'Rute core'),'status',bs.status,
        'startMeters',bs.start_m,'endMeters',bs.end_m,
        'geometry',ST_AsGeoJSON(ST_LineSubstring(cable.geometry,
          LEAST(1,GREATEST(0,bs.start_m/NULLIF(ST_Length(cable.geometry::geography),0))),
          LEAST(1,GREATEST(0,bs.end_m/NULLIF(ST_Length(cable.geometry::geography),0)))))::json) ORDER BY bs.start_m)
        FROM network_core_section_usage bs LEFT JOIN bookings b ON b.id=bs.booking_id
        JOIN network_assets cable ON cable.id=c.asset_id
        WHERE bs.core_id=c.id AND bs.status IN ('Booked','Used')),'[]') AS allocations,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('bookingId',b.id,'customer',b.customer,'status',b.status))
        FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id WHERE bc.core_id=c.id AND b.status IN ('Booked','Used')),'[]') AS "legacyBookings"
     FROM network_cores c LEFT JOIN network_core_booking_status s ON s.id=c.id
     LEFT JOIN network_core_inspections i ON i.core_id=c.id
     WHERE c.asset_id=$1 ORDER BY c.core_number`, [assetId]);
  const { rows: endpoints } = await client.query(
    `SELECT e.side,e.node_asset_id AS "nodeAssetId",n.name,ST_X(n.geometry) AS longitude,
      ST_Y(n.geometry) AS latitude FROM network_segment_endpoints e
     JOIN network_assets n ON n.id=e.node_asset_id WHERE e.segment_id=$1 ORDER BY e.side`, [assetId]);
  return { ...asset, config, endpoints, cores: cores.map(core => ({
    ...core, ...tubeReference(core.coreNumber, config),
    connections: core.connections.map((entry: { peerCoreNumber?: number; peerConfig?: TubeConfig }) => ({
      ...entry,
      peerReference: entry.peerCoreNumber ? tubeReference(entry.peerCoreNumber, entry.peerConfig ?? readTubeConfig({})).label : null,
    })),
  })) };
}

export async function configureTubes(db: Database, assetId: string, input: Record<string, unknown>, userId: string) {
  const colors = input.colors;
  const coresPerTube = Number(input.coresPerTube);
  if (!Number.isInteger(coresPerTube) || coresPerTube < 1 || coresPerTube > 144 ||
      !Array.isArray(colors) || !colors.length || colors.length > 144 ||
      colors.some(color => typeof color !== "string" || !color.trim() || color.length > 40) ||
      new Set(colors.map(color => color.trim().toLowerCase())).size !== colors.length ||
      input.confirmed !== true || input.mappingConfirmed !== true) {
    throw new BadRequestException("Periksa susunan tube dan konfirmasi pratinjau pemetaan serat.");
  }
  return db.transaction(async client => {
    const { rows } = await client.query("SELECT core_revision AS revision FROM network_assets WHERE id=$1 AND asset_type='segment' FOR UPDATE", [assetId]);
    if (!rows[0] || rows[0].revision !== input.expectedRevision) throw new ConflictException("Data kabel berubah. Muat ulang dan tinjau kembali pemetaan.");
    const config = { coresPerTube, colors: colors.map(color => color.trim()), confirmed: true };
    await client.query(`UPDATE network_assets SET attributes=jsonb_set(COALESCE(attributes,'{}'),'{__tubeConfig}',$2::jsonb),
      core_revision=core_revision+1,updated_at=now() WHERE id=$1`, [assetId, JSON.stringify(config)]);
    await audit(client, userId, "CABLE_TUBES_CONFIGURED", "ASSET", assetId, config);
    return { saved: true };
  });
}

export async function configureGlobalTubes(db: Database, input: Record<string, unknown>, userId: string) {
  const colors = input.colors;
  const coresPerTube = Number(input.coresPerTube);
  if (!Number.isInteger(coresPerTube) || coresPerTube < 1 || coresPerTube > 144 ||
      !Array.isArray(colors) || !colors.length || colors.length > 144 ||
      colors.some(color => typeof color !== "string" || !color.trim() || color.length > 40) ||
      new Set(colors.map(color => color.trim().toLowerCase())).size !== colors.length ||
      input.confirmed !== true) throw new BadRequestException("Periksa susunan tube global.");
  const config = { coresPerTube, colors: colors.map(color => color.trim()), confirmed: true };
  await db.transaction(async client => {
    await client.query(`INSERT INTO app_settings(key,value) VALUES('tube_config',$1::jsonb)
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(config)]);
    await audit(client, userId, "GLOBAL_TUBE_CONFIGURED", "SETTING", "tube_config", config);
  });
  return config;
}

export async function markInspected(db: Database, assetId: string, input: { coreNumbers?: number[]; expectedRevision?: number }, userId: string) {
  if (!Array.isArray(input.coreNumbers) || !input.coreNumbers.length || input.coreNumbers.length > 4096 ||
      input.coreNumbers.some(number => !Number.isInteger(number) || number < 1) ||
      new Set(input.coreNumbers).size !== input.coreNumbers.length) throw new BadRequestException("Pilih core yang sudah diperiksa.");
  const numbers = input.coreNumbers;
  return db.transaction(async client => {
    const { rows } = await client.query("SELECT core_revision AS revision FROM network_assets WHERE id=$1 FOR UPDATE", [assetId]);
    if (!rows[0] || rows[0].revision !== input.expectedRevision) throw new ConflictException("Data kabel berubah. Muat ulang sebelum menandai pemeriksaan.");
    const result = await client.query(`INSERT INTO network_core_inspections(core_id,checked_by)
      SELECT id,$3 FROM network_cores WHERE asset_id=$1 AND core_number=ANY($2::int[])
      ON CONFLICT(core_id) DO UPDATE SET checked_by=EXCLUDED.checked_by,checked_at=now() RETURNING core_id`,
      [assetId, input.coreNumbers, userId]);
    if (result.rowCount !== numbers.length) throw new BadRequestException("Sebagian core tidak ditemukan.");
    await client.query("UPDATE network_assets SET core_revision=core_revision+1 WHERE id=$1", [assetId]);
    await audit(client, userId, "CORES_INSPECTED", "ASSET", assetId, { coreNumbers: input.coreNumbers });
    return { checked: result.rowCount };
  });
}
