"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildCoreTrace } = require("../src/atlas/core-trace");
const { measuredSpliceLoss } = require("../src/atlas/core-port");
const { readTubeConfig } = require("../src/atlas/tube-inventory");
const { listWholesaleCircuits } = require("../src/atlas/wholesale-circuits");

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

test("Wholesale lists one circuit with two linked cores through patch and jumper", async () => {
  const assets = ["A","B","C"].map((id, index) => ({
    id, name: id, cores: [1,2].map(number => ({id: id + number, number})),
    attributes: {ID_Aset: id, __mancore: {kind:"wholesale",
      headers:["ID Segment","Tube","Core","Circuit ID","Core Status"], statusColumn:4,
      rows: [1,2].map(number => [index === 0 ? "SG1" : "SG2","Blue",String(number),"CKT-01","Used"]),
    }},
  }));
  const links = [1,2].flatMap(number => [
    {core:"A"+number,peer:"B"+number,circuit:"CKT-01",side:"B"},
    {core:"B"+number,peer:"A"+number,circuit:"CKT-01",side:"A"},
    {core:"B"+number,peer:"C"+number,circuit:null,side:"B"},
    {core:"C"+number,peer:"B"+number,circuit:null,side:"A"},
  ]);
  const circuits = await listWholesaleCircuits({query:async (_sql, params) => ({rows:params ? links : assets})});
  assert.equal(circuits.length,1);
  assert.deepEqual(circuits[0].tracks.map(track => track.coreNumber),[1,2]);
  assert.deepEqual(circuits[0].tracks.map(track => track.segments),[["SG1","SG2"],["SG1","SG2"]]);
});

test("Wholesale redaman includes one measured jumper loss and preserves subtotal on missing data", async () => {
  const config = readTubeConfig({});
  const closure = {__mancore:{kind:"closure",
    headers:["Incoming Segment","Tube","Core","Outgoing Segment","Tube","Core","Circuit ID","Splice Loss (dB)"],
    rows:[["SG2","Blue","1","SG2","Blue","1","CKT-01","0,25"]]}};
  const side = {segment:"SG2",number:1,config};
  const spliceLoss = measuredSpliceLoss(closure,side,side,"CKT-01");
  assert.equal(spliceLoss,0.25);
  assert.equal(measuredSpliceLoss(closure,side,side,"CKT-02"),undefined);
  const circuitId = "CKT-01";
  const a = {...core("A",1,[{...splice({id:"patch",side:"B",peer:"B",peerNumber:1}),portPatch:{kind:"wholesale",circuitId}}]),circuitId,attenuation:1};
  const b = {...core("B",1,[{...splice({id:"jumper-1",group:"jumper",side:"B",peer:"C",peerNumber:1}),closureAction:"jumper",spliceLoss}]),circuitId,attenuation:2};
  const c = {...core("C",1,[
    {...splice({id:"jumper-2",group:"jumper",side:"A",peer:"B",peerNumber:1}),closureAction:"jumper",spliceLoss},
    {...splice({id:"terminal",side:"B"}),connectionType:"device_port"},
  ]),circuitId,attenuation:0.5};
  const trace = async (last) => buildCoreTrace(a,async id => id === "B" ? b : last,undefined,{circuitId,startSide:"A"});
  let result = await trace(c);
  assert.equal(result.paths[0].attenuation,3.75);
  result = await trace({...c,attenuation:undefined});
  assert.equal(result.paths[0].attenuation,undefined);
  assert.equal(result.paths[0].attenuationSubtotal,3.25);
  assert.equal(result.paths[0].missingMeasurements,1);
  result = await trace({...c,circuitId:"OTHER"});
  assert.match(result.paths[0].warning,/Circuit ID/);
  assert.equal(result.paths[0].attenuation,undefined);
  assert.equal(result.nodes.length,2);
});

test("reverse FTTH converges from ODP, branch, splitter outputs and dedicated patch on the same PON", async () => {
  const port = { ...splice({ id: "odp:2", side: "B" }), connectionType: "splitter", nodeAssetName: "ODP 1",
    splitter: { kind: "odp", port: 2, connectivity: "Connected" } };
  const distribution = (id, output) => core(id, 2, [
    { ...splice({ id: `odc:${output}`, side: "A", peer: "feeder", peerNumber: 7, peerSide: "B" }),
      connectionType: "splitter", splitter: { kind: "odc", port: output } },
  ]);
  const nodes = {
    branch: core("branch", 2, [splice({ id: "branch-splice", side: "A", peer: "dist1", peerNumber: 2, peerSide: "B" })]),
    dist1: distribution("dist1", 1),
    dist2: distribution("dist2", 2),
    dedicated: core("dedicated", 3, [{ ...splice({ id: "dedicated", peer: "feeder", peerNumber: 7, peerSide: "B" }),
      portPatch: { kind: "dedicated", port: "3" } }]),
    feeder: core("feeder", 7, [{ ...splice({ id: "uplink", side: "A" }),
      connectionType: "device_port", nodeAssetName: "OTB 1 → Splitter 1 / Out 2 → OLT 1 / PON 1" }]),
  };
  const read = async (id, number) => nodes[id]?.coreNumber === number ? nodes[id] : null;
  for (const [source, odpPort] of [[nodes.branch, port], [nodes.branch], [nodes.dist1], [nodes.dist2], [nodes.dedicated]]) {
    const traced = await buildCoreTrace(source, read, undefined, { upstream: true, odpPort });
    assert.equal(traced.nodes.find(node => node.assetId === "feeder").coreNumber, 7);
    assert.equal(traced.paths[0].destination, "OTB 1 → Splitter 1 / Out 2 → OLT 1 / PON 1");
  }
  const empty = await buildCoreTrace(nodes.branch, read, undefined, {
    upstream: true, odpPort: { ...port, splitter: { ...port.splitter, connectivity: "Disconnected" } },
  });
  assert.equal(empty.nodes.length, 1);
  assert.match(empty.paths[0].warning, /Port ODP kosong/);
  const cut = core("branch", 2, [...nodes.branch.connections,
    { ...splice({ id: "cut", side: "R", routeMeasureM: 50, routePhysicalSide: "toward_B" }),
      connectionType: "termination", closureAction: "cut" }]);
  const blocked = await buildCoreTrace(cut, read, undefined, { upstream: true, odpPort: port });
  assert.equal(blocked.nodes.length, 1);
  assert.match(blocked.paths[0].warning, /Core diputus/);
  const missing = await buildCoreTrace(core("empty", 1), read, undefined, { upstream: true });
  assert.match(missing.paths[0].warning, /belum tercatat/);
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

test("FTTH produces separate paths through ODC outputs and follows a branch to its recorded drop", async () => {
  const port = (id, peer, overrides = {}) => ({
    ...splice({ id, peer, peerNumber: 1, side: "B" }),
    connectionType:"splitter",
    splitter:{kind:"odc",number:1,ratio:4,port:1},
    ...overrides,
  });
  const feeder = core("fd",1,[port("out1","distribution"),port("out2","other")]);
  const distribution = core("distribution",1,[splice({id:"tap",side:"B",peer:"branch",peerNumber:1})]);
  const branch = core("branch",1,[port("drop-port","drop",{
    nodeAssetName:"ODP A01",splitter:{kind:"odp",number:1,ratio:8,port:3,drop:"DROP-01",customer:"PLG-01",connectivity:"Connected"},
  })]);
  const other = core("other",1,[port("different-odp",null,{
    nodeAssetName:"ODP A02",splitter:{kind:"odp",number:1,ratio:8,port:1,drop:"DROP-02",customer:"PLG-02",connectivity:"Connected"},
  })]);
  const trace = await buildCoreTrace(feeder,async id => ({distribution,branch,other,drop:core("drop",1)})[id] ?? null);
  const first = trace.paths.find(path => path.destination.includes("PLG-01"));
  assert.deepEqual(first.connectionIds,["out1","tap","drop-port"]);
  assert.deepEqual(first.sections.map(section => section.assetId),["fd","distribution","branch","drop"]);
  assert.deepEqual(trace.paths.find(path => path.destination.includes("PLG-02")).connectionIds,["out2","different-odp"]);
});

test("FTTH trace from the upstream endpoint follows a diversion and excludes the severed downstream", async () => {
  const backbone = core("backbone",7,[
    {...splice({id:"divert",side:"R",routeMeasureM:45,routePhysicalSide:"toward_A",peer:"feeder",peerNumber:1}),closureAction:"divert"},
    {...splice({id:"cut",side:"R",routeMeasureM:45,routePhysicalSide:"toward_B"}),connectionType:"termination",closureAction:"cut"},
    splice({id:"downstream",side:"B",peer:"wrong",peerNumber:7}),
  ]);
  const result = await buildCoreTrace(backbone,async id => core(id,1),undefined,{startSide:"A"});
  assert.deepEqual(result.nodes.map(node => node.assetId),["backbone","feeder"]);
  assert.equal(result.sections.find(section => section.assetId==="backbone").endMeters,45);
  assert.deepEqual(result.paths[0].connectionIds,["divert"]);
});

test("FTTH tap keeps the downstream trace unless the tap cuts that side", async () => {
  for (const cut of [false, true]) {
    const backbone = core("backbone", 7, [
      { ...splice({ id: "tap", side: "R", routeMeasureM: 45, routePhysicalSide: "toward_A", peer: "feeder", peerNumber: 1 }),
        closureAction: cut ? "tap-cut" : "tap" },
      splice({ id: "downstream", side: "B", peer: "downstream", peerNumber: 7 }),
    ]);
    const result = await buildCoreTrace(backbone, async (id, number) => core(id, number), undefined, { startSide: "A" });
    assert.ok(result.nodes.some(node => node.assetId === "feeder"));
    assert.equal(result.nodes.some(node => node.assetId === "downstream"), !cut);
  }
});

test("Wholesale traces each circuit core through a matching patch and stops across a Circuit ID mismatch", async () => {
  for (const [input,output] of [[1,5],[2,6]]) {
    const from = {...core("SG0005",input,[
      {...splice({id:"patch",side:"B",peer:"SG0004",peerNumber:output}),portPatch:{kind:"wholesale",port:"1",outputPort:"5",circuitId:"CKT-A"}},
    ]),circuitId:"CKT-A",attenuation:1.25};
    const to = {...core("SG0004",output,[
      {...splice({id:"end",side:"B"}),connectionType:"device_port",portReference:String(output)},
    ]),circuitId:"CKT-A",attenuation:2.5};
    const trace = await buildCoreTrace(from,async () => to,undefined,{circuitId:"CKT-A",startSide:"A"});
    assert.deepEqual(trace.nodes.map(node => node.coreNumber),[input,output]);
    assert.deepEqual(trace.paths[0].connectionIds,["patch","end"]);
    assert.equal(trace.paths[0].attenuation,3.75);
    const wrong = await buildCoreTrace(from,async () => ({...to,circuitId:"CKT-B"}),undefined,{circuitId:"CKT-A",startSide:"A"});
    assert.deepEqual(wrong.nodes.map(node => node.coreNumber),[input]);
    assert.match(wrong.paths[0].warning,/Circuit ID.*berbeda/);
  }
  const single = {...core("SG0005",3,[{...splice({id:"single",side:"B"}),connectionType:"device_port",portReference:"3"}]),circuitId:"CKT-B"};
  const trace = await buildCoreTrace(single,async () => null,undefined,{circuitId:"CKT-B",startSide:"A"});
  assert.equal(trace.nodes.length,1);
  assert.deepEqual(trace.paths[0].connectionIds,["single"]);
});
