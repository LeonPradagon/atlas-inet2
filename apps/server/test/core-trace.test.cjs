"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildCoreTrace } = require("../src/atlas/core-trace");

function core(assetId, number, connections = []) {
  return { assetId, assetName: `Kabel ${assetId}`, totalCores: 24, revision: 1, lengthMeters: 100,
    geometry: { type: "LineString", coordinates: [[106, -6], [106.001, -6]] }, config: {}, coreId: `${assetId}-${number}`,
    coreNumber: number, status: "Available", tube: 1, tubeColor: "Biru", coreInTube: number, tubeGroup: 1,
    label: `Tube Biru, Core ${number}`, connections };
}

const splice = ({ id, group, side = "A", peer, peerNumber, peerSide = "A", routeMeasureM = null, routePhysicalSide = null, peerRouteMeasureM = null, peerRoutePhysicalSide = null, node = "closure" }) => ({
  id, connectionGroupId: group, side, routeMeasureM, routePhysicalSide, connectionType: "splice", nodeAssetId: node,
  nodeAssetName: "Closure sambungan", longitude: 106.0005, latitude: -6, verificationStatus: "confirmed",
  peerAssetId: peer, peerAssetName: `Kabel ${peer}`, peerCoreId: `${peer}-${peerNumber}`, peerCoreNumber: peerNumber,
  peerSide, peerRouteMeasureM, peerRoutePhysicalSide, reciprocalRecorded: true,
});

test("trace combines connected cable cores and deduplicates reciprocal records", async () => {
  const a = core("A", 2, [splice({ id: "a-edge", group: "g1", peer: "B", peerNumber: 1 })]);
  const b = core("B", 1, [splice({ id: "b-edge", group: "g1", side: "B", peer: "A", peerNumber: 2, peerSide: "B" })]);
  const trace = await buildCoreTrace(a, async (assetId, number) => assetId === "B" && number === 1 ? b : null);
  assert.deepEqual(trace.nodes.map(node => node.assetId).sort(), ["A", "B"]);
  assert.equal(trace.connections.length, 1);
  assert.equal(trace.connections[0].toAssetId, "B");
  assert.deepEqual(trace.sections.find(section => section.assetId === "A"), {
    assetId: "A", coreNumber: 2, startMeters: 0, endMeters: 100,
  });
  assert.equal(trace.warnings.length, 0);
});

test("midspan with unknown physical side is shown as a boundary and not traversed", async () => {
  const a = core("A", 2, [splice({ id: "a-edge", group: "g1", side: "R", peer: "B", peerNumber: 1, peerSide: "R" })]);
  const b = core("B", 1, [splice({ id: "b-edge", group: "g1", side: "R", peer: "A", peerNumber: 2, peerSide: "R" }),
    splice({ id: "b-next", group: "g2", side: "B", peer: "C", peerNumber: 4 })]);
  const c = core("C", 4);
  const trace = await buildCoreTrace(a, async (assetId, number) => ({ B: b, C: c }[assetId]?.coreNumber === number ? ({ B: b, C: c }[assetId]) : null));
  assert(trace.nodes.some(node => node.assetId === "B"));
  assert(!trace.nodes.some(node => node.assetId === "C"));
  assert(trace.incompleteAssets.includes("B"));
  assert(!trace.sections.some(section => section.assetId === "B"), "unknown direction stays context-only on the map");
  assert(trace.warnings.some(warning => warning.includes("Arah serat")));
});

test("midspan entry only follows the recorded physical direction", async () => {
  const a = core("A", 2, [splice({ id: "a-edge", group: "g1", peer: "B", peerNumber: 1, peerSide: "R", peerRouteMeasureM: 50, peerRoutePhysicalSide: "toward_A" })]);
  const b = core("B", 1, [
    splice({ id: "b-edge", group: "g1", side: "R", routePhysicalSide: "toward_A", peer: "A", peerNumber: 2, peerSide: "A" }),
    splice({ id: "b-too-far", group: "g2", side: "R", routePhysicalSide: "toward_A", routeMeasureM: 80, peer: "C", peerNumber: 4, peerSide: "A" }),
  ]);
  const c = core("C", 4);
  const trace = await buildCoreTrace(a, async (assetId, number) => ({ B: b, C: c }[assetId]?.coreNumber === number ? ({ B: b, C: c }[assetId]) : null));
  assert(trace.nodes.some(node => node.assetId === "B"));
  assert(!trace.nodes.some(node => node.assetId === "C"));
  assert.deepEqual(trace.sections.find(section => section.assetId === "B"), {
    assetId: "B", coreNumber: 1, startMeters: 0, endMeters: 50,
  });
});

test("one-sided splice is shown with a warning instead of being presented as reciprocal", async () => {
  const a = core("A", 2, [splice({ id: "a-edge", group: "g1", peer: "B", peerNumber: 1 })]);
  a.connections[0].reciprocalRecorded = false;
  const b = core("B", 1);
  const trace = await buildCoreTrace(a, async (assetId, number) => assetId === "B" && number === 1 ? b : null);
  assert.equal(trace.connections.length, 1);
  assert(trace.warnings.some(warning => warning.includes("belum cocok di kedua kabel")));
});

test("cycles terminate and trace limits are visible", async () => {
  const a = core("A", 1, [splice({ id: "a-edge", group: "g1", peer: "B", peerNumber: 1 })]);
  const b = core("B", 1, [splice({ id: "b-edge", group: "g1", peer: "A", peerNumber: 1 })]);
  const cycle = await buildCoreTrace(a, async () => b);
  assert.equal(cycle.connections.length, 1);
  assert.equal(cycle.truncated, false);
  const bounded = await buildCoreTrace(a, async () => b, { states: 1, hops: 20 });
  assert.equal(bounded.truncated, true);
  assert(bounded.warnings.some(warning => warning.includes("batas penelusuran")));

  const loopA = core("loop-A", 1, [splice({ id: "ab", group: "ab", peer: "loop-B", peerNumber: 1 })]);
  const loopB = core("loop-B", 1, [
    splice({ id: "ba", group: "ab", peer: "loop-A", peerNumber: 1 }),
    splice({ id: "bc", group: "bc", peer: "loop-C", peerNumber: 1 }),
  ]);
  const loopC = core("loop-C", 1, [
    splice({ id: "cb", group: "bc", peer: "loop-B", peerNumber: 1 }),
    splice({ id: "ca", group: "ca", peer: "loop-A", peerNumber: 1 }),
  ]);
  const loop = await buildCoreTrace(loopA, async assetId => ({ "loop-B": loopB, "loop-C": loopC }[assetId] ?? null));
  assert(loop.connections.some(connection => connection.cycle));
  assert(loop.warnings.some(warning => warning.includes("Siklus sambungan")));
});
