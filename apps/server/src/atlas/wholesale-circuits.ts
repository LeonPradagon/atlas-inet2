import type { PoolClient } from "pg";
import { mancorePortRecord } from "./core-port";
import { readTubeConfig } from "./tube-inventory";

function grouped<T>(items: T[], keyFor: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFor(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key,[item]);
  }
  return groups;
}

export async function listWholesaleCircuits(client: PoolClient) {
  const { rows: assets } = await client.query<{
    id: string; name: string; attributes: Record<string, unknown>; config: unknown;
    cores: { id: string; number: number }[];
  }>(`SELECT a.id,a.name,a.attributes,
      a.attributes->'__tubeConfig' AS config,
      (SELECT jsonb_agg(jsonb_build_object('id',c.id::text,'number',c.core_number) ORDER BY c.core_number)
        FROM network_cores c WHERE c.asset_id=a.id) AS cores
    FROM network_assets a WHERE a.asset_type='segment' AND a.attributes->'__mancore'->>'kind'='wholesale'
    ORDER BY a.created_at DESC,a.id DESC`);
  const { rows: links } = await client.query<{ core: string; peer: string; circuit: string | null; side: string }>(`
    SELECT e.core_id::text AS core,e.peer_core_id::text AS peer,e.port_patch->>'circuitId' AS circuit,e.side
    FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
    WHERE c.asset_id=ANY($1::text[]) AND e.connection_type='splice' AND e.verification_status='confirmed'
      AND EXISTS (SELECT 1 FROM network_core_end_connections peer WHERE peer.connection_group_id=e.connection_group_id
        AND peer.core_id=e.peer_core_id AND peer.peer_core_id=e.core_id AND peer.verification_status='confirmed')`, [assets.map(asset => asset.id)]);
  const linksByCore = grouped(links, link => link.core);
  const linkedAssets = new Set(assets.filter(asset => asset.cores?.some(core => linksByCore.has(core.id))).map(asset => asset.id));
  const selected = new Map<string, typeof assets[number]>();
  for (const asset of assets) {
    const code = String(asset.attributes.ID_Aset ?? asset.attributes["ID Aset"] ?? "").trim().toUpperCase();
    const key = code && code !== "-" ? code : asset.id;
    const prior = selected.get(key);
    if (!prior || (!linkedAssets.has(prior.id) && linkedAssets.has(asset.id))) selected.set(key, asset);
  }
  const entries = [...selected.values()].flatMap(asset => {
    const config = readTubeConfig({ __tubeConfig: asset.config });
    return (asset.cores ?? []).flatMap(core => {
      const record = mancorePortRecord(asset.attributes, config, core.number);
      const parts = [...new Set((linksByCore.get(core.id) ?? []).flatMap(link => link.circuit ? [link.circuit.toUpperCase()] : []))];
      const circuitId = record?.circuitId ?? (parts.length === 1 ? parts[0] : undefined);
      return circuitId ? [{ id: core.id, assetId: asset.id, coreNumber: core.number, circuitId,
        segment: record?.segment || asset.name, operator: record?.operator, service: record?.service,
        nodeA: record?.nodeA, nodeB: record?.nodeB, status: record?.status, remark: record?.remark }] : [];
    });
  });
  return [...grouped(entries, item => item.circuitId.toUpperCase()).values()].map(items => {
    const byCore = new Map(items.map(item => [item.id,item]));
    const seen = new Set<string>();
    const tracks = [];
    for (const item of items) {
      if (seen.has(item.id)) continue;
      const component = [item];
      seen.add(item.id);
      const localLinks = (id: string) => (linksByCore.get(id) ?? []).filter(link =>
        byCore.has(link.peer) && (!link.circuit || link.circuit.toUpperCase() === item.circuitId.toUpperCase()));
      for (const current of component) for (const link of localLinks(current.id)) {
        if (!seen.has(link.peer)) { seen.add(link.peer); component.push(byCore.get(link.peer)!); }
      }
      const first = component.find(core => {
        const edges = localLinks(core.id);
        return edges.length === 1 && edges[0].side === "B";
      }) ?? component[0];
      const edges = localLinks(first.id);
      tracks.push({ assetId: first.assetId, coreNumber: first.coreNumber, segment: first.segment,
        startSide: edges.length === 1 && edges[0].side === "A" ? "B" : "A",
        segments: [...new Set(component.map(core => core.segment))] });
    }
    const values = (field: "operator" | "service" | "nodeA" | "nodeB" | "status" | "remark" | "segment") =>
      [...new Set(items.flatMap(item => item[field] ? [item[field]!] : []))];
    return { id: items[0].circuitId, tracks, operators: values("operator"), services: values("service"),
      nodesA: values("nodeA"), nodesB: values("nodeB"), statuses: values("status"), remarks: values("remark"), segments: values("segment") };
  }).sort((a,b) => a.id.localeCompare(b.id, undefined, { numeric:true }));
}
