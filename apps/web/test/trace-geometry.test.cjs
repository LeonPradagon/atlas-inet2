"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { clipLineByDistance } = require("../src/features/map/traceGeometry.ts");

test("clips the displayed cable geometry to a midspan trace section", () => {
  const cable = [[106, -6], [106.0005, -6], [106.001, -6]];
  const clipped = clipLineByDistance(cable, 25, 75);

  assert.equal(clipped.length, 3);
  assert(clipped[0][0] > cable[0][0] && clipped[0][0] < cable[1][0]);
  assert.deepEqual(clipped[1], cable[1]);
  assert(clipped[2][0] > cable[1][0] && clipped[2][0] < cable[2][0]);
  assert(clipped.every(point => point[1] === -6));
});

test("clamps a trace section to cable bounds and rejects invalid or empty ranges", () => {
  const cable = [[106, -6], [106.001, -6]];
  const full = clipLineByDistance(cable, -10, 10_000);

  assert.deepEqual(full, cable);
  assert.equal(clipLineByDistance(cable, 500, 600), null);
  assert.equal(clipLineByDistance(cable, Number.NaN, 10), null);
  assert.equal(clipLineByDistance([[106, -6]], 0, 10), null);
});
