import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit } from "../database/audit";
import { readTubeConfig } from "./tube-inventory";

type Reader = Pick<PoolClient, "query">;
type Port = {
  port: number; dropAssetId: string; dropReference: string; customerId: string;
  usage: "Used" | "Idle"; connectivity: string; remark: string;
};
type Splitter = { number: number; ratio: number; inputCore: number; inputRemark: string; ports: Port[] };
const ratios = [2, 4, 8, 16, 32, 64];
const connectivity = ["Connected", "Spliced", "Pass-through", "Terminated", "Disconnected", "Pending Splice"];
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function readText(value: unknown, limit: number) {
  if (value == null) return "";
  if (typeof value !== "string" || value.trim().length > limit) throw new BadRequestException("Isian splitter ODP tidak valid atau terlalu panjang.");
  return value.trim();
}

export function readOdpSplitters(value: unknown): Splitter[] {
  if (!Array.isArray(value) || value.length > 288) throw new BadRequestException("Daftar splitter ODP tidak valid.");
  const numbers = new Set<number>();
  const cores = new Set<number>();
  return value.map(entry => {
    if (!entry || !positive(entry.number) || entry.number > 4096 || !ratios.includes(entry.ratio) ||
      !positive(entry.inputCore) || !Array.isArray(entry.ports) || entry.ports.length > entry.ratio) {
      throw new BadRequestException("Nomor splitter, rasio, core input, atau daftar port tidak valid.");
    }
    if (numbers.has(entry.number) || cores.has(entry.inputCore)) throw new BadRequestException("Nomor splitter atau core input dipilih lebih dari sekali.");
    numbers.add(entry.number);
    cores.add(entry.inputCore);
    const usedPorts = new Set<number>();
    const ports = entry.ports.flatMap((row: Partial<Port> | null) => {
      if (!row || !positive(row.port) || row.port > entry.ratio || usedPorts.has(row.port)) {
        throw new BadRequestException("Nomor port melebihi rasio atau dipilih lebih dari sekali pada splitter yang sama.");
      }
      usedPorts.add(row.port);
      const dropAssetId = readText(row.dropAssetId,120);
      const dropReference = readText(row.dropReference,120);
      const customerId = readText(row.customerId,120);
      const remark = readText(row.remark,500);
      const usage = row.usage ?? "Idle";
      const connection = row.connectivity ?? "Disconnected";
      if (!["Used","Idle"].includes(usage) || !connectivity.includes(connection)) throw new BadRequestException("Status port ODP tidak valid.");
      if ((usage === "Used" || connection === "Connected") && (!(dropAssetId || dropReference) || !customerId)) {
        throw new BadRequestException("Lengkapi kabel drop dan Customer ID untuk port Used atau Connected.");
      }
      if (!dropAssetId && !dropReference && !customerId && !remark && usage === "Idle" && connection === "Disconnected") return [];
      return [{ port: row.port,dropAssetId,dropReference,customerId,usage,connectivity:connection,remark }];
    });
    return { number:entry.number,ratio:entry.ratio,inputCore:entry.inputCore,inputRemark:readText(entry.inputRemark,500),ports };
  });
}

export async function getOdpSplitters(client: Reader, cableId: string, odpId: string) {
  const { rows: [device] } = await client.query<{
    revision: number; config: ReturnType<typeof readTubeConfig> | null; inputCable: string;
  }>(`
    SELECT odp.core_revision AS revision, cable.name AS "inputCable",
      cable.attributes->'__tubeConfig' AS config
    FROM network_assets odp JOIN network_assets cable ON cable.id=$1 AND cable.asset_type='segment'
    WHERE odp.id=$2 AND odp.asset_type='asset'
      AND upper(trim(COALESCE(odp.attributes->>'Perangkat',odp.attributes->>'assetKind',''))) IN ('ODP','FAT')
      AND lower(coalesce(cable.attributes->>'Perangkat',cable.attributes->>'assetKind',cable.name)) ~ 'distribusi|distribution|branch|brench'
      AND ST_DWithin(cable.geometry::geography,odp.geometry::geography,25)
      AND cable.attributes->>'__atlasImportId' IS NOT DISTINCT FROM odp.attributes->>'__atlasImportId'
  `, [cableId,odpId]);
  if (!device) throw new NotFoundException("ODP tidak cocok dengan kabel distribusi atau branch yang dipilih.");
  const { rows: splitters } = await client.query<Splitter>(`
    SELECT s.splitter_no AS number,s.ratio,c.core_number AS "inputCore",s.input_remark AS "inputRemark",
      COALESCE(jsonb_agg(jsonb_build_object('port',p.port_no,'dropAssetId',coalesce(p.drop_asset_id,''),
        'dropReference',p.drop_reference,'customerId',p.customer_id,'usage',p.usage_status,
        'connectivity',p.connectivity,'remark',p.remark) ORDER BY p.port_no)
        FILTER (WHERE p.port_no IS NOT NULL),'[]'::jsonb) AS ports
    FROM network_odp_splitters s JOIN network_cores c ON c.id=s.input_core_id
    LEFT JOIN network_odp_splitter_ports p ON p.splitter_id=s.id
    WHERE s.odp_asset_id=$2 AND c.asset_id=$1 GROUP BY s.id,c.core_number ORDER BY s.splitter_no
  `, [cableId,odpId]);
  const { rows: inputs } = await client.query<{ number: number; available: boolean; source: string | null }>(`
    SELECT c.core_number AS number,
      (os.odp_asset_id IS NULL OR os.odp_asset_id=$2) AND (output.odp_asset_id IS NULL OR output.odp_asset_id=$2)
      AND NOT EXISTS(SELECT 1 FROM network_odc_splitters odc WHERE odc.feeder_core_id=c.id)
      AND NOT EXISTS(SELECT 1 FROM network_core_end_connections e WHERE e.core_id=c.id AND e.node_asset_id=$2)
      AS available,
      odc.name AS source
    FROM network_cores c LEFT JOIN network_odp_splitters os ON os.input_core_id=c.id
    LEFT JOIN network_odc_splitter_outputs output ON output.distribution_core_id=c.id
    LEFT JOIN network_odc_splitters upstream ON upstream.id=output.splitter_id
    LEFT JOIN network_assets odc ON odc.id=upstream.odc_asset_id
    WHERE c.asset_id=$1 ORDER BY c.core_number
  `, [cableId,odpId]);
  const { rows: drops } = await client.query<{ id: string; name: string }>(`
    SELECT d.id,d.name FROM network_assets odp JOIN network_assets d ON d.asset_type='segment'
      AND lower(coalesce(d.attributes->>'Perangkat',d.attributes->>'assetKind',d.name)) ~ 'drop'
      AND ST_DWithin(d.geometry::geography,odp.geometry::geography,25)
      AND d.attributes->>'__atlasImportId' IS NOT DISTINCT FROM odp.attributes->>'__atlasImportId'
    WHERE odp.id=$1 ORDER BY d.name,d.id
  `, [odpId]);
  const { rows: taken } = await client.query<{ number: number }>(`
    SELECT s.splitter_no number FROM network_odp_splitters s JOIN network_cores c ON c.id=s.input_core_id
    WHERE s.odp_asset_id=$1 AND c.asset_id<>$2 ORDER BY number
  `, [odpId,cableId]);
  return { ...device,config:device.config ?? readTubeConfig({}),splitters,inputs,drops,takenNumbers:taken.map(row => row.number) };
}

export async function saveOdpSplitters(client: PoolClient, cableId: string, odpId: string, actorId: string, body: unknown) {
  const input = (body ?? {}) as { splitters?: unknown; revision?: unknown; replace?: unknown };
  const entries = readOdpSplitters(input.splitters);
  const dropIds = [...new Set(entries.flatMap(entry => entry.ports.map(row => row.dropAssetId).filter(Boolean)))];
  await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE", [[odpId,cableId,...dropIds]]);
  const current = await getOdpSplitters(client,cableId,odpId);
  if (input.revision !== current.revision) throw new ConflictException("Data splitter ODP berubah. Muat ulang sebelum menyimpan.");
  if (!entries.length && !current.splitters.length) throw new BadRequestException("Tambahkan minimal satu splitter ODP.");
  const oldByNumber = new Map(current.splitters.map(entry => [entry.number, entry]));
  const newByNumber = new Map(entries.map(entry => [entry.number, entry]));
  const replaced = current.splitters.some(old => {
    const next = newByNumber.get(old.number);
    return !next || next.inputCore !== old.inputCore || next.ratio !== old.ratio || old.ports.some(port => {
      const target = next.ports.find(row => row.port === port.port);
      return !target || target.dropAssetId !== port.dropAssetId || target.dropReference !== port.dropReference ||
        target.customerId !== port.customerId;
    });
  });
  if (replaced && input.replace !== true) throw new ConflictException("Konfirmasi penggantian splitter atau drop lama.");
  const usable = new Set(current.inputs.filter(row => row.available).map(row => row.number));
  const knownDrops = new Map(current.drops.map(row => [row.id,row.name]));
  if (entries.some(entry => current.takenNumbers.includes(entry.number) || !usable.has(entry.inputCore))) {
    throw new ConflictException("Nomor splitter atau core input tidak tersedia untuk ODP ini.");
  }
  for (const entry of entries) for (const port of entry.ports) {
    if (!port.dropAssetId) continue;
    const name = knownDrops.get(port.dropAssetId);
    const existing = oldByNumber.get(entry.number)?.ports.find(row => row.port === port.port);
    if (!name && existing?.dropAssetId !== port.dropAssetId) throw new BadRequestException("Kabel drop tidak cocok dengan ODP.");
    port.dropReference = name ?? existing?.dropReference ?? port.dropReference;
  }
  const { rows: cores } = await client.query<{ id: string; number: number }>(
    "SELECT id,core_number AS number FROM network_cores WHERE asset_id=$1 AND core_number=ANY($2::int[]) ORDER BY id FOR UPDATE",
    [cableId,entries.map(entry => entry.inputCore)]
  );
  const byNumber = new Map(cores.map(row => [row.number,row.id]));
  if (byNumber.size !== entries.length) throw new ConflictException("Core input berubah. Muat ulang pilihan.");
  await client.query(`
    DELETE FROM network_odp_splitters s USING network_cores c
    WHERE s.input_core_id=c.id AND c.asset_id=$1 AND s.odp_asset_id=$2
  `, [cableId,odpId]);
  try {
    for (const entry of entries) {
      const { rows: [splitter] } = await client.query<{ id: string }>(`
        INSERT INTO network_odp_splitters(odp_asset_id,input_core_id,splitter_no,ratio,input_remark)
        VALUES($1,$2,$3,$4,$5) RETURNING id
      `, [odpId,byNumber.get(entry.inputCore),entry.number,entry.ratio,entry.inputRemark]);
      if (!entry.ports.length) continue;
      await client.query(`
        INSERT INTO network_odp_splitter_ports(splitter_id,port_no,drop_asset_id,drop_reference,customer_id,usage_status,connectivity,remark)
        SELECT $1,port,NULLIF("dropAssetId",''),"dropReference","customerId",usage,connectivity,remark
        FROM jsonb_to_recordset($2::jsonb) AS p(port int,"dropAssetId" text,"dropReference" text,"customerId" text,usage text,connectivity text,remark text)
      `, [splitter.id,JSON.stringify(entry.ports)]);
    }
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ConflictException("Nomor port, splitter, atau core input sudah dipakai.");
    throw error;
  }
  await client.query("UPDATE network_assets SET core_revision=core_revision+1,updated_at=now() WHERE id=$1", [odpId]);
  await audit(client,actorId,"ODP_SPLITTERS_SAVED","ASSET",odpId,{ cableId,previous:current.splitters,splitters:entries });
  return getOdpSplitters(client,cableId,odpId);
}
