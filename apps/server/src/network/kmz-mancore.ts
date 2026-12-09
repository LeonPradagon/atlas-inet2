type Placemark = {
  id: string;
  assetId?: string;
  idle?: string;
  balloon: string;
  inMancoreFolder: boolean;
};

const textEntities: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};
function cellText(html: string) {
  return html.replace(/<[^>]*>/gu, " ").replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity, code: string) => {
    if (!code.startsWith("#")) return textEntities[code.toLowerCase()] ?? entity;
    const hex = code[1].toLowerCase() === "x";
    const point = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point <= 0x10ffff && point > 0 ? String.fromCodePoint(point) : entity;
  }).replace(/\s+/gu, " ").trim();
}

function readTable(balloon: string) {
  const table = balloon.match(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/iu)?.[1];
  if (!table) return;
  const [headers, ...rows] = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/giu), row =>
    Array.from(row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/giu), cell => cellText(cell[1])));
  const headerKeys = headers?.map(header => header.toLowerCase());
  const statusColumn = headerKeys?.indexOf("core status") ?? -1;
  if (statusColumn < 0 || !rows.length || rows.some(row => row.length !== headers.length)) return;
  const kind = headerKeys.includes("splice type") ? "closure"
    : headerKeys.includes("circuit id") && headerKeys.includes("id segment") ? "wholesale"
      : headerKeys.includes("olt") && headerKeys.includes("odc id") ? "ftth" : undefined;
  if (!kind) return;
  const statuses = rows.map(row => row[statusColumn].toLowerCase());
  if (statuses.some(status => status !== "used" && status !== "idle")) return;
  return { kind, headers, rows, statusColumn, total: rows.length, idle: statuses.filter(status => status === "idle").length };
}

export function readKmzMancore(placemarks: Placemark[]) {
  const normalize = (id: string) => id.trim().toUpperCase();
  const byId = new Map<string, Placemark[]>();
  const counts = new Map<string, number>();
  for (const placemark of placemarks) {
    if (placemark.id) {
      const matches = byId.get(placemark.id) ?? [];
      matches.push(placemark);
      byId.set(placemark.id, matches);
    }
    if (placemark.assetId && !placemark.inMancoreFolder) {
      const id = normalize(placemark.assetId);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const details = new Set<Placemark>();
  const tables = new Map<Placemark, NonNullable<ReturnType<typeof readTable>>>();
  const issues: { assetId: string; code: string }[] = [];
  for (const placemark of placemarks) {
    if (placemark.inMancoreFolder && /^m_.+_(all|idle)$/iu.test(placemark.id)) details.add(placemark);
    if (!placemark.assetId || placemark.inMancoreFolder) continue;
    const assetId = normalize(placemark.assetId);
    const links = [...new Set(Array.from(placemark.balloon.matchAll(
      /href\s*=\s*["']#(m_[\w.-]+_(?:all|idle));balloon["']/giu
    ), match => match[1]))];
    if (!links.length) continue;
    const issue = (code: string) => issues.push({ assetId, code });
    const target = (kind: "all" | "idle") => {
      const ids = links.filter(id => id.toLowerCase().endsWith("_" + kind));
      if (ids.length !== 1 || normalize(ids[0].slice(2, -(kind.length + 1))) !== assetId) return;
      const matches = byId.get(ids[0]);
      for (const match of matches ?? []) if (!match.assetId || match.inMancoreFolder) details.add(match);
      if (matches?.length === 1 && details.has(matches[0])) return matches[0];
    };
    const all = target("all");
    const idle = target("idle");
    if (counts.get(assetId) !== 1) { issue("duplicate_asset_id"); continue; }
    if (!idle) issue("broken_idle_link");
    if (!all) { issue("broken_all_link"); continue; }
    const table = readTable(all.balloon);
    if (!table) { issue("invalid_all_table"); continue; }
    if (placemark.idle?.trim() !== String(table.idle)) issue("idle_count_mismatch");
    tables.set(placemark, table);
  }
  return { details, tables, issues };
}
