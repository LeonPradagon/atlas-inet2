"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { corridorPoints } = require("../src/atlas/core-corridor");
const { buildRecordedTopology } = require("../src/booking/core-paths");

const point = (key, meters, required = false) => ({ key, id: key, name: key, meters, required });

test("a route splits at required points and passes ordinary points in both directions", () => {
  const points = [point("A", 0), point("white", 15), point("T2", 40, true), point("T1", 25, true), point("T3", 65, true), point("B", 100)];
  assert.deepEqual(corridorPoints(points, "A", "B").map(p => p.key), ["A", "T1", "T2", "T3", "B"]);
  assert.deepEqual(corridorPoints(points, "B", "A").map(p => p.key), ["B", "T3", "T2", "T1", "A"]);
  assert.throws(() => corridorPoints(points, "A", "A"), /dua posisi berbeda/);
  assert.throws(() => corridorPoints([...points, point("overlap", 40, true)], "A", "B"), /bertumpuk/);
});

test("one core number can be spliced across a termination using opposite physical sides", () => {
  const connection = {
    coreId: 1, side: "R", positionMeters: 50, nodeId: "T1", type: "splice", groupId: "splice",
    confirmed: true, peerCoreId: 1, peerSide: "R", peerPositionMeters: 50,
  };
  const topology = buildRecordedTopology([{ coreId: 1, cableId: "cable", lengthMeters: 100, available: true }], [
    { ...connection, physicalSide: "toward_A", peerPhysicalSide: "toward_B" },
    { ...connection, physicalSide: "toward_B", peerPhysicalSide: "toward_A" },
  ]);
  assert.deepEqual(topology.sections.map(section => [section.startMeters, section.endMeters]), [[0, 50], [50, 100]]);
  assert.deepEqual(topology.links, [{ from: "1:R:50:toward_A", to: "1:R:50:toward_B" }]);
});
