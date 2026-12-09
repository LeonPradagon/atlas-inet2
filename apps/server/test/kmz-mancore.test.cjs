const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const JSZip = require("jszip");
const { parseKml } = require("../src/network/network-import.service");
const { mancoreUsageRows, resolveMancoreUsageRows } = require("../src/network/mancore-usage");

const id = "AST009C07000001";
const detail = (suffix, body) => `<Placemark id="m_${id}_${suffix}">
  <name>Mancore</name><Point><coordinates>106.3,-6.1</coordinates></Point>
  <Style><BalloonStyle><text><![CDATA[${body}]]></text></BalloonStyle></Style>
</Placemark>`;
const row = (tag, cells) => `<tr>${cells.map(cell => `<${tag}>${cell}</${tag}>`).join("")}</tr>`;
const headers = row("th", ["OLT", "ODC ID", "Core Status", "Remark"]);
const idleRow = row("td", ["-", "-", "Idle", "&lt;img src=x&gt;"]);
const allRows = headers + idleRow + row("td", ["OLT", "ODC", "Used", "-"]);
function xml({ duplicate = false, missing, popupIdle = 1 } = {}) {
  const asset = (key) => `<Placemark id="${key}"><name>Kabel contoh</name>
    <LineString><coordinates>106.3,-6.1 106.4,-6.1</coordinates></LineString>
    <ExtendedData><Data name="ID_Aset"><value>${id}</value></Data>
      <Data name="Idle_Core"><value>${popupIdle}</value></Data></ExtendedData>
    <Style><BalloonStyle><text><![CDATA[<a href="#m_${id}_all;balloon">Show Detail</a>
      <a href="#m_${id}_idle;balloon">Show Detail</a>]]></text></BalloonStyle></Style>
  </Placemark>`;
  return `<kml><Document>${asset("a1")}${duplicate ? asset("a2") : ""}<Folder><name>MANCORE</name>
    ${missing === "all" ? "" : detail("all", `<table>${allRows}</table>`)}
    ${missing === "idle" ? "" : detail("idle", `<table>${headers}${idleRow}</table>`)}
  </Folder></Document></kml>`;
}
function parse(doc) {
  let report;
  const features = parseKml(doc, "contoh", undefined, value => { report = value; });
  return { features, report };
}

test("duplicate asset IDs do not receive Mancore and technical points are excluded", () => {
  const { features, report } = parse(xml({ duplicate: true }));
  assert.equal(features.length, 2);
  assert.ok(features.every(feature => !feature.properties.__mancore));
  assert.equal(report.matched, 0);
  assert.ok(report.issues.every(issue => issue.code === "duplicate_asset_id"));
  assert.equal(report.issues.length, 2);
});

test("broken All Core link blocks the table, while broken Idle link preserves the filter", () => {
  const allMissing = parse(xml({ missing: "all" }));
  assert.equal(allMissing.features.length, 1);
  assert.equal(allMissing.report.matched, 0);
  assert.deepEqual(allMissing.report.issues, [{ assetId: id, code: "broken_all_link" }]);
  const idleMissing = parse(xml({ missing: "idle" }));
  assert.equal(idleMissing.features.length, 1);
  assert.equal(idleMissing.features[0].properties.__mancore.idle, 1);
  assert.deepEqual(idleMissing.report.issues, [{ assetId: id, code: "broken_idle_link" }]);
});

test("valid All Core overrides the displayed Idle count and stores cell text", () => {
  const { features, report } = parse(xml({ popupIdle: 0 }));
  assert.deepEqual(features[0].properties.__mancoreSummary, { total: 2, idle: 1 });
  assert.equal(features[0].properties.__mancore.rows[0][3], "<img src=x>");
  assert.deepEqual(report.issues, [{ assetId: id, code: "idle_count_mismatch" }]);
});

test("the local example KMZ maps 209 tables and omits 418 technical placemarks", async t => {
  const file = path.resolve(__dirname, "../../../CONTOH KMZ DAN MANCORE.kmz");
  let bytes;
  try { bytes = await fs.readFile(file); }
  catch (error) {
    if (error.code === "ENOENT") return t.skip("Local example KMZ is not tracked");
    throw error;
  }
  const archive = await JSZip.loadAsync(bytes);
  const { features, report } = parse(await archive.file("doc.kml").async("string"));
  assert.equal(features.length, 958);
  assert.equal(report.matched, 209);
  assert.deepEqual(report.issues, []);
  const cable = features.find(feature => feature.properties.ID_Aset === id);
  assert.deepEqual(cable.properties.__mancoreSummary, { total: 96, idle: 84 });
  const [core] = mancoreUsageRows(cable.properties, "segment");
  assert.equal(core.status, "Idle");
  assert.equal(core.key, null);
  assert.ok(core.pendingKey);
  const reader = { query: async (_sql, [keys]) => {
    assert.ok(keys.includes(core.pendingKey));
    return { rows: [{ core_key: core.pendingKey, span_label: "JC01 → JC02" }] };
  } };
  const [confirmed, next] = await resolveMancoreUsageRows(reader, cable.properties, "segment");
  assert.equal(confirmed.key, core.pendingKey);
  assert.equal(confirmed.span, "JC01 → JC02");
  assert.ok(next.key);
  assert.equal(next.span, null);
  const table = cable.properties.__mancore;
  const ambiguous = { ...cable.properties, __mancore: { ...table, rows: [table.rows[0], table.rows[0]] } };
  assert.ok(mancoreUsageRows(ambiguous, "segment").every(row => !row.pendingKey && !row.key));
  const tables = features.flatMap(feature => feature.properties.__mancore?.kind ?? []);
  assert.equal(tables.filter(kind => kind === "ftth").length, 171);
  assert.equal(tables.filter(kind => kind === "wholesale").length, 14);
  assert.equal(tables.filter(kind => kind === "closure").length, 24);
});
