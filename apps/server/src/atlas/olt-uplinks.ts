import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { getCoreCorridor } from "./core-corridor";
import { mancorePortRecord, validatePortAction } from "./core-port";
import { readTubeConfig } from "./tube-inventory";
import { audit } from "../database/audit";

type Attributes = Record<string, unknown>;
export const uplinkAssetKey = (id: string, attributes: Attributes) => {
  const code = String(attributes.ID_Aset ?? attributes["ID Aset"] ?? "").trim().toUpperCase();
  return code && code !== "-" ? `kmz:${code}` : `asset:${id}`;
};
const projection = `cable_key AS "cableKey", core_number AS "coreNumber", side, otb_key AS "otbKey",
  otb_name AS "otbName", otb_port AS "otbPort", olt, pon, splitter, ratio, output, revision`;
type Uplink = { cableKey: string; coreNumber: number; side: "A" | "B"; otbKey: string; otbName: string;
  otbPort: string; olt: string; pon: string; splitter: string; ratio: number; output: number; revision: number };

export async function readOltUplink(client: PoolClient, cableKey: string, coreNumber: number) {
  const { rows: [link] } = await client.query<Uplink>(
    `SELECT ${projection} FROM network_olt_uplinks WHERE cable_key=$1 AND core_number=$2`, [cableKey, coreNumber]);
  if (!link) return null;
  const { rows: branches } = await client.query<Uplink & { assetId: string | null }>(
    `SELECT ${projection}, (SELECT a.id FROM network_assets a JOIN network_cores c ON c.asset_id=a.id
      WHERE a.attributes->'__mancore'->>'kind'='ftth' AND c.core_number=u.core_number AND
        (u.cable_key='asset:'||a.id OR u.cable_key='kmz:'||upper(btrim(COALESCE(a.attributes->>'ID_Aset',a.attributes->>'ID Aset'))))
      ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS "assetId"
      FROM network_olt_uplinks u WHERE olt=$1 AND pon=$2 ORDER BY splitter,output`,
    [link.olt, link.pon]);
  return { ...link, branches };
}

export async function getOltUplink(client: PoolClient, assetId: string, coreNumber: number) {
  if (!Number.isSafeInteger(coreNumber) || coreNumber < 1 || coreNumber > 2147483647)
    throw new BadRequestException("Nomor core FTTH tidak valid.");
  const { rows: [asset] } = await client.query<{ attributes: Attributes; config: unknown }>(
    `SELECT a.attributes, a.attributes->'__tubeConfig' AS config
      FROM network_assets a JOIN network_cores c ON c.asset_id=a.id
      WHERE a.id=$1 AND c.core_number=$2 AND a.attributes->'__mancore'->>'kind'='ftth'`, [assetId, coreNumber]);
  if (!asset) throw new NotFoundException("Core Mancore FTTH tidak ditemukan.");
  const reference = mancorePortRecord(asset.attributes, readTubeConfig({ __tubeConfig: asset.config }), coreNumber)?.reference;
  return { reference, link: await readOltUplink(client, uplinkAssetKey(assetId, asset.attributes), coreNumber) };
}

export async function saveOltUplink(client: PoolClient, assetId: string, coreNumber: number, actor: string, value: unknown) {
  const input = (value ?? {}) as Record<string, unknown>;
  const ref = (field: string) => {
    const raw = input[field];
    if (typeof raw !== "string" || !raw.trim() || raw.trim() === "-" || raw.length > 100)
      throw new BadRequestException("Isi identitas OLT, PON, dan splitter.");
    return raw.trim().toUpperCase().replace(/\s+/gu, " ");
  };
  const olt = ref("olt"), pon = ref("pon"), splitter = ref("splitter");
  const ratio = Number(input.ratio), output = Number(input.output);
  if (!Number.isInteger(ratio) || ratio < 2 || ratio > 128 || !Number.isInteger(output) || output < 1 || output > ratio)
    throw new BadRequestException("Port keluar harus berada dalam kapasitas splitter 1:N.");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('atlas_olt_uplinks'))");
  await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE",
    [[assetId, typeof input.otbId === "string" ? input.otbId : ""]]);
  const data = await getOltUplink(client, assetId, coreNumber);
  if ((data.link?.revision ?? 0) !== input.expectedRevision) throw new ConflictException("Jalur hulu berubah. Muat ulang data.");
  if (data.link && input.confirmReplace !== true) throw new ConflictException("Konfirmasi penggantian jalur hulu lama.");
  const corridor = await getCoreCorridor(client, assetId);
  const point = corridor.points.find(item => item.key === input.pointKey && item.id === input.otbId && /^[AB](?::|$)/u.test(item.key));
  if (!point?.portDevice || point.portDevice.kind === "ODC") throw new BadRequestException("Pilih OTB atau POP pada ujung kabel.");
  const port = validatePortAction({ kind: "terminate", port: input.otbPort, capacity: input.capacity }, point.portDevice, false).port;
  const { rows: [asset] } = await client.query<{ attributes: Attributes }>("SELECT attributes FROM network_assets WHERE id=$1", [assetId]);
  const cableKey = uplinkAssetKey(assetId, asset.attributes), otbKey = uplinkAssetKey(point.id, point.attributes);
  const side = point.key[0];
  const occupied = await client.query(`SELECT 1 FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
    WHERE e.node_asset_id=$1 AND (
      (upper(btrim(COALESCE(e.port_patch->>'port',e.port_reference)))=$2 AND (c.asset_id,c.core_number,e.side)<>($3,$4,$5))
      OR ((c.asset_id,c.core_number,e.side)=($3,$4,$5) AND
        (e.connection_type<>'device_port' OR e.port_patch->>'kind' IS DISTINCT FROM 'terminate' OR e.port_reference IS DISTINCT FROM $2)))
    LIMIT 1`, [point.id, port, assetId, coreNumber, side]);
  if (occupied.rows.length) throw new ConflictException("Port OTB atau sisi core sudah memiliki sambungan.");
  const conflicts = await client.query<{ conflict: string }>(`SELECT CASE WHEN otb_key=$3 AND otb_port=$4 THEN 'OTB'
      WHEN ratio<>$8 THEN 'rasio' ELSE 'keluaran splitter' END AS conflict
    FROM network_olt_uplinks WHERE (cable_key,core_number)<>($1,$2) AND
      ((otb_key=$3 AND otb_port=$4) OR (olt=$5 AND pon=$6 AND splitter=$7 AND (ratio<>$8 OR output=$9))) LIMIT 1`,
    [cableKey, coreNumber, otbKey, port, olt, pon, splitter, ratio, output]);
  if (conflicts.rows.length) throw new ConflictException(`Konflik ${conflicts.rows[0].conflict}. Periksa pilihan port dan splitter.`);
  await client.query(`INSERT INTO network_olt_uplinks
    (cable_key,core_number,side,otb_key,otb_name,otb_port,olt,pon,splitter,ratio,output)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(cable_key,core_number) DO UPDATE SET side=EXCLUDED.side,otb_key=EXCLUDED.otb_key,
      otb_name=EXCLUDED.otb_name,otb_port=EXCLUDED.otb_port,olt=EXCLUDED.olt,pon=EXCLUDED.pon,
      splitter=EXCLUDED.splitter,ratio=EXCLUDED.ratio,output=EXCLUDED.output,revision=network_olt_uplinks.revision+1`,
    [cableKey, coreNumber, side, otbKey, point.name, port, olt, pon, splitter, ratio, output]);
  await audit(client, actor, "OLT_UPLINK_SAVED", "ASSET", assetId, { coreNumber, olt, pon, splitter, output, port });
  return getOltUplink(client, assetId, coreNumber);
}
