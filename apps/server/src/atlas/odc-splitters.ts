import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit } from "../database/audit";
import { readTubeConfig } from "./tube-inventory";

type Reader = Pick<PoolClient, "query">;
type Output = { port: number; cableId: string; core: number; odpId: string };
type Splitter = { number: number; ratio: number; feederCore: number; outputs: Output[] };
const ratios = [2, 4, 8, 16, 32, 64];
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function feederInputs(available: number[], count: number, perTube: number) {
  if (count < 1) return [];
  const numbers = [...new Set(available)].sort((a, b) => a - b);
  if (count <= perTube) {
    const tubes = new Map<number, number[]>();
    for (const number of numbers) {
      const tube = Math.floor((number - 1) / perTube);
      const entries = tubes.get(tube) ?? [];
      entries.push(number);
      if (entries.length === count) return entries;
      tubes.set(tube, entries);
    }
    return [];
  }
  const free = new Set(numbers);
  for (const first of numbers) {
    if ((first - 1) % perTube !== 0) continue;
    const block = Array.from({ length: count }, (_, index) => first + index);
    if (block.every(number => free.has(number))) return block;
  }
  return [];
}

export function splitterLine(attributes: { [key: string]: unknown }, name: string) {
  const path = String(attributes.folderPath ?? "").split("/").map(part => part.trim());
  const index = path.map(part => /^line[ _-]+[\da-z]+$/iu.test(part)).lastIndexOf(true);
  if (index >= 0) return path.slice(0, index + 1).join("/").toUpperCase();
  const line = attributes.Line ?? name.match(/^Line[ _-]+[\da-z]+(?=\s|$)/iu)?.[0];
  return typeof line === "string" && line.trim() && line.trim() !== "-" ? line.trim().toUpperCase() : null;
}

function validateSplitters(value: unknown): Splitter[] {
  if (!Array.isArray(value) || value.length > 288) throw new BadRequestException("Daftar splitter tidak valid.");
  const numbers = new Set<number>();
  const inputs = new Set<number>();
  const fibers = new Set<string>();
  const destinations = new Set<string>();
  for (const entry of value) {
    if (!entry || !positive(entry.number) || entry.number > 4096 || !positive(entry.feederCore) ||
      !ratios.includes(entry.ratio) || !Array.isArray(entry.outputs) || entry.outputs.length > entry.ratio) {
      throw new BadRequestException("Nomor splitter, rasio, atau core feeder tidak valid.");
    }
    if (numbers.has(entry.number) || inputs.has(entry.feederCore)) {
      throw new BadRequestException("Nomor splitter dan core feeder harus unik.");
    }
    numbers.add(entry.number);
    inputs.add(entry.feederCore);
    const ports = new Set<number>();
    for (const row of entry.outputs) {
      if (!row || !positive(row.port) || row.port > entry.ratio || !positive(row.core) ||
        typeof row.cableId !== "string" || !row.cableId || typeof row.odpId !== "string" || !row.odpId) {
        throw new BadRequestException("Lengkapi kabel distribusi, core, dan ODP pada setiap port yang dipakai.");
      }
      const fiber = JSON.stringify([row.cableId, row.core]);
      if (ports.has(row.port) || fibers.has(fiber) || destinations.has(row.odpId)) {
        throw new BadRequestException("Port keluar, core distribusi, atau ODP sudah dipilih.");
      }
      ports.add(row.port);
      fibers.add(fiber);
      destinations.add(row.odpId);
    }
  }
  return value as Splitter[];
}

export async function getOdcSplitters(client: Reader, feederId: string, odcId: string) {
  const { rows: [device] } = await client.query<{ revision: number; config: ReturnType<typeof readTubeConfig> | null }>(`
    SELECT odc.core_revision AS revision,
      feeder.attributes->'__tubeConfig' AS config
    FROM network_assets odc JOIN network_assets feeder ON feeder.id=$1 AND feeder.asset_type='segment'
    WHERE odc.id=$2 AND odc.asset_type='asset' AND upper(trim(COALESCE(odc.attributes->>'Perangkat',odc.attributes->>'assetKind','')))='ODC'
      AND ST_DWithin(feeder.geometry::geography,odc.geometry::geography,25)
      AND (odc.attributes->>'__atlasImportId' IS NOT DISTINCT FROM feeder.attributes->>'__atlasImportId')
  `, [feederId, odcId]);
  if (!device) throw new NotFoundException("ODC tidak ditemukan pada kabel feeder yang dipilih.");
  const config = device.config ?? readTubeConfig({});
  const { rows: splitters } = await client.query<Splitter>(`
    SELECT s.splitter_no AS number,s.ratio,fc.core_number AS "feederCore",
      COALESCE(jsonb_agg(jsonb_build_object('port',o.port_no,'cableId',dc.asset_id,'core',dc.core_number,'odpId',o.odp_asset_id)
        ORDER BY o.port_no) FILTER (WHERE o.port_no IS NOT NULL),'[]'::jsonb) AS outputs
    FROM network_odc_splitters s JOIN network_cores fc ON fc.id=s.feeder_core_id
    LEFT JOIN network_odc_splitter_outputs o ON o.splitter_id=s.id LEFT JOIN network_cores dc ON dc.id=o.distribution_core_id
    WHERE s.odc_asset_id=$2 AND fc.asset_id=$1 GROUP BY s.id,fc.core_number ORDER BY s.splitter_no
  `, [feederId, odcId]);
  const { rows: free } = await client.query<{ number: number }>(`
    SELECT c.core_number AS number FROM network_cores c
    WHERE c.asset_id=$1 AND (
      EXISTS(SELECT 1 FROM network_odc_splitters s WHERE s.feeder_core_id=c.id AND s.odc_asset_id=$2)
      OR (c.status='Available'
        AND NOT EXISTS(SELECT 1 FROM network_core_section_usage u WHERE u.core_id=c.id AND u.status IN ('Booked','Used'))
        AND NOT EXISTS(SELECT 1 FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id WHERE bc.core_id=c.id AND b.status IN ('Booked','Used'))
        AND NOT EXISTS(SELECT 1 FROM network_odc_splitters s WHERE s.feeder_core_id=c.id)
        AND NOT EXISTS(SELECT 1 FROM network_odc_splitter_outputs o WHERE o.distribution_core_id=c.id)
        AND NOT EXISTS(SELECT 1 FROM network_odp_splitters s WHERE s.input_core_id=c.id)
        AND NOT EXISTS(SELECT 1 FROM network_core_end_connections e WHERE e.core_id=c.id AND e.node_asset_id=$2)))
    ORDER BY c.core_number
  `, [feederId, odcId]);
  const { rows: distribution } = await client.query<{
    id: string; name: string; total: number; odpId: string; odpName: string; config: ReturnType<typeof readTubeConfig> | null;
    odpAttributes: { [key: string]: unknown }; cableAttributes: { [key: string]: unknown };
  }>(`
    SELECT d.id,d.name,d.total_cores AS total,o.id AS "odpId",o.name AS "odpName",
      d.attributes->'__tubeConfig' AS config,
      o.attributes AS "odpAttributes",d.attributes AS "cableAttributes"
    FROM network_assets odc JOIN network_assets d ON d.asset_type='segment' AND d.id<>$1
      AND ST_DWithin(d.geometry::geography,odc.geometry::geography,25)
      AND d.attributes->>'__atlasImportId' IS NOT DISTINCT FROM odc.attributes->>'__atlasImportId'
    JOIN network_assets o ON o.asset_type='asset' AND upper(trim(COALESCE(o.attributes->>'Perangkat',o.attributes->>'assetKind',''))) IN ('ODP','FAT')
      AND ST_DWithin(o.geometry::geography,d.geometry::geography,25)
      AND o.attributes->>'__atlasImportId' IS NOT DISTINCT FROM odc.attributes->>'__atlasImportId'
    WHERE odc.id=$2 AND d.total_cores>0
      AND (lower(COALESCE(d.attributes->>'Perangkat', d.attributes->>'assetKind', d.name)) ~ 'distribusi|distribution|branch|brench')
    ORDER BY d.name,o.name
  `, [feederId, odcId]);
  return {
    revision: device.revision, config, splitters, available: free.map(row => row.number),
    distribution: distribution.map(({ odpAttributes, cableAttributes, ...row }) => {
      const odpLine = splitterLine(odpAttributes, row.odpName);
      const cableLine = splitterLine(cableAttributes, row.name);
      return { ...row, config: row.config ?? readTubeConfig({}), line: odpLine && cableLine && odpLine !== cableLine ? null : odpLine ?? cableLine };
    }),
  };
}

export async function saveOdcSplitters(client: PoolClient, feederId: string, odcId: string, actorId: string, body: unknown) {
  const input = (body ?? {}) as { splitters?: unknown; revision?: unknown; replace?: unknown };
  const entries = validateSplitters(input.splitters);
  const cableIds = [...new Set([feederId, ...entries.flatMap(entry => entry.outputs.map(row => row.cableId))])];
  await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE", [[odcId, ...cableIds]]);
  const current = await getOdcSplitters(client, feederId, odcId);
  if (input.revision !== current.revision) throw new ConflictException("Data splitter berubah. Muat ulang sebelum menyimpan.");
  const old = current.splitters;
  if (!entries.length && !old.length) throw new BadRequestException("Tambahkan minimal satu splitter.");
  if (old.length && input.replace !== true) throw new ConflictException("Konfirmasi penggantian konfigurasi splitter yang tersimpan.");
  const known = new Map(current.distribution.map(row => [JSON.stringify([row.id,row.odpId]),row]));
  for (const entry of entries) {
    const lines = new Set<string | null>();
    for (const output of entry.outputs) {
      const candidate = known.get(JSON.stringify([output.cableId,output.odpId]));
      if (!candidate || output.core > candidate.total) throw new BadRequestException("ODP atau core distribusi tidak cocok dengan rute ODC.");
      lines.add(candidate.line);
    }
    if (entry.ratio === 4 && (lines.has(null) || lines.size > 1)) {
      throw new BadRequestException("Splitter 1:4 hanya boleh melayani ODP dari satu line yang teridentifikasi.");
    }
  }
  const chosen = entries.map(entry => entry.feederCore).sort((a, b) => a - b);
  const previousInputs = old.map(entry => entry.feederCore).sort((a, b) => a - b);
  const sameInputs = JSON.stringify(chosen) === JSON.stringify(previousInputs);
  const expected = feederInputs(current.available, entries.length, current.config.coresPerTube);
  if (!sameInputs && (expected.length !== entries.length || expected.some((number,index) => number !== chosen[index]))) {
    throw new ConflictException(expected.length
      ? `Gunakan core feeder ${expected.join(", ")} sesuai aturan tube.`
      : "Tidak ada blok core feeder yang cukup sesuai aturan tube.");
  }
  const { rows: cores } = await client.query<{ id: string; cable: string; number: number }>(`
    SELECT id,asset_id AS cable,core_number AS number FROM network_cores
    WHERE asset_id=ANY($1::text[]) AND core_number=ANY($2::int[]) ORDER BY id FOR UPDATE
  `, [cableIds, [...new Set([...chosen,...entries.flatMap(entry => entry.outputs.map(row => row.core))])]]);
  const byFiber = new Map(cores.map(row => [JSON.stringify([row.cable,row.number]),row.id]));
  const outputIds = entries.flatMap(entry => entry.outputs.map(output => byFiber.get(JSON.stringify([output.cableId, output.core]))));
  if (outputIds.some(id => !id) || chosen.some(number => !byFiber.has(JSON.stringify([feederId, number])))) {
    throw new ConflictException("Data core berubah. Muat ulang pilihan.");
  }
  const { rows: occupied } = await client.query(`
    SELECT 1 FROM network_core_end_connections WHERE core_id=ANY($1::bigint[]) AND node_asset_id=$2
    UNION ALL SELECT 1 FROM network_odc_splitters WHERE feeder_core_id=ANY($1::bigint[]) LIMIT 1
  `, [outputIds, odcId]);
  if (occupied.length) throw new ConflictException("Core distribusi sudah mempunyai sambungan atau menjadi input splitter.");
  const outputTargets = entries.flatMap(entry => entry.outputs.map(output => ({
    core_id: byFiber.get(JSON.stringify([output.cableId,output.core])), odp_id:output.odpId,
  })));
  const { rows: mismatchedOdp } = await client.query(`
    SELECT 1 FROM jsonb_to_recordset($1::jsonb) incoming(core_id bigint,odp_id text)
    JOIN network_odp_splitters registered ON registered.input_core_id=incoming.core_id
    WHERE registered.odp_asset_id<>incoming.odp_id LIMIT 1
  `, [JSON.stringify(outputTargets)]);
  if (mismatchedOdp.length) throw new ConflictException("Core distribusi sudah tercatat sebagai input ODP yang berbeda.");
  await client.query(`
    DELETE FROM network_odc_splitters s USING network_cores c
    WHERE s.feeder_core_id=c.id AND c.asset_id=$1 AND s.odc_asset_id=$2
  `, [feederId, odcId]);
  try {
    for (const entry of entries) {
      const { rows: [saved] } = await client.query<{ id: string }>(`
        INSERT INTO network_odc_splitters(odc_asset_id,feeder_core_id,splitter_no,ratio)
        VALUES($1,$2,$3,$4) RETURNING id`, [odcId, byFiber.get(JSON.stringify([feederId,entry.feederCore])), entry.number, entry.ratio]);
      if (!entry.outputs.length) continue;
      await client.query(`
        INSERT INTO network_odc_splitter_outputs(splitter_id,port_no,distribution_core_id,odp_asset_id)
        SELECT $1,port,core_id,odp_id FROM jsonb_to_recordset($2::jsonb) AS row(port int,core_id bigint,odp_id text)
      `, [saved.id, JSON.stringify(entry.outputs.map(row => ({
        port: row.port, core_id: byFiber.get(JSON.stringify([row.cableId,row.core])), odp_id: row.odpId,
      })))]);
    }
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ConflictException("Nomor splitter, core, atau ODP sudah tercatat. Muat ulang pilihan.");
    throw error;
  }
  await client.query("UPDATE network_assets SET core_revision=core_revision+1,updated_at=now() WHERE id=$1", [odcId]);
  await audit(client,actorId,"ODC_SPLITTERS_SAVED","ASSET",odcId,{ feederId, previous:old, splitters:entries });
  return getOdcSplitters(client,feederId,odcId);
}
