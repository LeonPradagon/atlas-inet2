import type { PoolClient } from "pg";
import type { Database } from "../database/database";

export type MancoreStatus = "Used" | "Idle";
type MancoreTable = { kind: string; headers: string[]; rows: string[][]; statusColumn: number };

export function mancoreUsageRows(attributes: Record<string, unknown>, assetType: string) {
  const table = attributes.__mancore as MancoreTable | undefined;
  if (!table || !["ftth", "wholesale"].includes(table.kind)) return [];
  const normalize = (value: unknown) => typeof value === "string" && value.trim() !== "-" ? value.trim().toUpperCase() : "";
  const asset = normalize(attributes.ID_Aset ?? attributes["ID Aset"]);
  const headers = table.headers.map(value => normalize(value));
  const candidates = table.rows.map((row, index) => {
    const get = (header: string) => normalize(row[headers.indexOf(header)]);
    const segment = get("ID SEGMENT") || get("ID SEGMEN");
    const tube = get("TUBE");
    const core = get("CORE");
    const parts = [table.kind, asset, segment, tube, core];
    const status: MancoreStatus = normalize(row[table.statusColumn]) === "USED" ? "Used" : "Idle";
    const key = assetType === "segment" && parts.every(Boolean) ? JSON.stringify(parts) : null;
    const pendingKey = assetType === "segment" && table.kind === "ftth" && asset && !segment && tube && core
      ? JSON.stringify(parts) : null;
    return { index, status, tube, core, segment, key, pendingKey };
  });
  const counts = new Map<string, number>();
  for (const row of candidates) {
    const key = row.key ?? row.pendingKey;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return candidates.map(row => ({
    ...row,
    key: row.key && counts.get(row.key) === 1 ? row.key : null,
    pendingKey: row.pendingKey && counts.get(row.pendingKey) === 1 ? row.pendingKey : null,
  }));
}

export async function resolveMancoreUsageRows(client: Pick<Database, "query">, attributes: Record<string, unknown>, assetType: string) {
  const entries = mancoreUsageRows(attributes, assetType);
  const pending = entries.flatMap(row => row.pendingKey ? [row.pendingKey] : []);
  const bindings = pending.length ? (await client.query<{ core_key: string; span_label: string }>(
    "SELECT core_key, span_label FROM mancore_ftth_spans WHERE core_key=ANY($1::text[])", [pending]
  )).rows : [];
  const byKey = new Map(bindings.map(row => [row.core_key, row.span_label]));
  return entries.map(row => {
    const span = row.pendingKey ? byKey.get(row.pendingKey) : undefined;
    return { ...row, key: row.key ?? row.pendingKey, span: span ?? (row.segment || null) };
  });
}

export async function importMancoreUsage(
  client: PoolClient, entries: { key: string | null; pendingKey?: string | null; status: MancoreStatus }[], preserveKmz = false
) {
  const rows = [...new Map(entries.flatMap(entry => {
    const key = entry.key ?? entry.pendingKey;
    return key ? [[key,{ key,status:entry.status }] as const] : [];
  })).values()];
  if (!rows.length) return;
  await client.query(
    `INSERT INTO mancore_usage(core_key, initial_status, kmz_status, atlas_status)
     SELECT key, status, status, status
     FROM jsonb_to_recordset($1::jsonb) AS incoming(key text, status text)
     ORDER BY key
     ON CONFLICT(core_key) DO ${preserveKmz ? "NOTHING" : "UPDATE SET kmz_status=EXCLUDED.kmz_status"}`,
    [JSON.stringify(rows)]
  );
}

export async function readMancoreSections(client: Pick<Database,"query">, keys: string[]) {
  if (!keys.length) return [];
  return (await client.query<{ core_key: string; usage_key: string; start_m: number; end_m: number; span_label: string;
    disconnected: boolean; atlas_status: MancoreStatus }>(`
    SELECT s.*,u.atlas_status FROM mancore_physical_sections s JOIN mancore_usage u ON u.core_key=s.usage_key
    WHERE s.core_key=ANY($1::text[]) ORDER BY s.start_m,s.end_m`, [keys])).rows;
}

export async function recordMancoreSection(client: PoolClient, coreKey: string, start: number, end: number, label: string, cut = false) {
  if (end - start < 0.1) return;
  const { rows: [base] } = await client.query<{ atlas_status:MancoreStatus }>(
    "SELECT atlas_status FROM mancore_usage WHERE core_key=$1 FOR UPDATE",[coreKey]);
  const sections = await readMancoreSections(client,[coreKey]);
  const overlapping = sections.filter(section => section.start_m < end - 0.01 && start < section.end_m - 0.01);
  const insert = async (low: number, high: number, name: string, status: MancoreStatus, disconnected: boolean) => {
    const key = JSON.stringify([coreKey,low,high]);
    await client.query(`INSERT INTO mancore_usage(core_key,initial_status,kmz_status,atlas_status)
      SELECT $2,initial_status,kmz_status,$3 FROM mancore_usage WHERE core_key=$1
      ON CONFLICT(core_key) DO UPDATE SET atlas_status=EXCLUDED.atlas_status`,[coreKey,key,status]);
    await client.query(`INSERT INTO mancore_physical_sections(core_key,usage_key,start_m,end_m,span_label,disconnected)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(core_key,start_m,end_m) DO UPDATE SET disconnected=EXCLUDED.disconnected`,
    [coreKey,key,low,high,name,disconnected]);
  };
  if (!cut) {
    let cursor = start;
    for (const section of overlapping) {
      if (section.start_m - cursor >= 0.1) await insert(cursor,section.start_m,label,base.atlas_status,false);
      cursor = Math.max(cursor,section.end_m);
    }
    if (end - cursor >= 0.1) await insert(cursor,end,label,base.atlas_status,false);
    return;
  }
  for (const section of overlapping) {
    await client.query("DELETE FROM mancore_physical_sections WHERE usage_key=$1",[section.usage_key]);
    if (section.start_m < start - 0.01) await insert(section.start_m,start,section.span_label,section.atlas_status,section.disconnected);
    if (section.end_m > end + 0.01) await insert(end,section.end_m,section.span_label,section.atlas_status,section.disconnected);
    await client.query("DELETE FROM mancore_usage WHERE core_key=$1",[section.usage_key]);
  }
  await insert(start,end,label,"Idle",true);
}
