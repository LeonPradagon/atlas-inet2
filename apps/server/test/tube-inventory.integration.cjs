"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Database } = require("../src/database/database");
const { AtlasService } = require("../src/atlas/atlas.service");
const { BookingService } = require("../src/booking/booking.service");
const { configureTubes, inventory, markInspected, tubeReference, readTubeConfig } = require("../src/atlas/tube-inventory");

async function main() {
  const db = new Database();
  const client = await db.pool.connect();
  let savepoint = 0;
  const testDb = Object.create(db);
  testDb.orm = require("drizzle-orm/node-postgres").drizzle({ client });
  testDb.query = (sql, values) => client.query(sql, values);
  testDb.transaction = async work => {
    const name = `tube_test_${++savepoint}`;
    await client.query(`SAVEPOINT ${name}`);
    try {
      const result = await work(client);
      await client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      throw error;
    }
  };
  const prefix = `tube-test-${randomUUID()}`;
  const ids = Object.fromEntries(["admin", "staff", "a", "b", "c", "start", "join", "end", "north"].map(key => [key, `${prefix}-${key}`]));
  const q = (sql, values) => client.query(sql, values);
  const atlas = new AtlasService(testDb, {});
  const booking = new BookingService(testDb);
  const snapshot = async () => {
    const { rows } = await q(`SELECT 'bookings' AS kind,count(*)::int AS count,
      md5(COALESCE(string_agg(row_to_json(b)::text,',' ORDER BY id),'')) AS hash FROM bookings b
      UNION ALL SELECT 'sections',count(*)::int,md5(COALESCE(string_agg(row_to_json(s)::text,',' ORDER BY id),'')) FROM booking_core_sections s
      UNION ALL SELECT 'connections',count(*)::int,md5(COALESCE(string_agg(row_to_json(e)::text,',' ORDER BY id),'')) FROM network_core_end_connections e`);
    return rows;
  };
  let before;
  try {
    before = await snapshot();
    await q("BEGIN");
    await q("DELETE FROM app_settings WHERE key='tube_config'");
    await q(`INSERT INTO "user"(id,name,email,role) VALUES($1,'Tube test admin',$2,'ADMIN'),($3,'Tube test staff',$4,'PRESALES')`,
      [ids.admin, `${prefix}-admin@example.test`, ids.staff, `${prefix}-staff@example.test`]);
    for (const [key, coordinates] of [
      ["a", "100 0,100.001 0"], ["b", "100.001 0,100.002 0"], ["c", "100.001 0,100.001 0.001"],
    ]) {
      await q(`INSERT INTO network_assets(id,name,asset_type,source,total_cores,geometry)
        VALUES($1,$2,'segment','managed',24,ST_GeomFromText($3,4326))`,
        [ids[key], `Tube fixture ${key}`, `LINESTRING(${coordinates})`]);
      await atlas.listCores(ids[key]);
    }
    for (const [key, coordinate] of [["start", "100 0"], ["join", "100.001 0"], ["end", "100.002 0"], ["north", "100.001 0.001"]]) {
      await q(`INSERT INTO network_assets(id,name,asset_type,source,attributes,geometry)
        VALUES($1,$2,'asset','managed','{"Tipe Perangkat":"CLOSURE"}',ST_GeomFromText($3,4326))`,
        [ids[key], `Tube node ${key}`, `POINT(${coordinate})`]);
    }
    const get = id => atlas.coreInventory(id);
    const revision = async id => (await get(id)).revision;
    const save = async (id, statuses = [], ends = {}, options = {}) => atlas.verifyCoreUsage(
      id, "Survei lapangan", "Integration test", ids.admin, statuses, ends,
      { expectedRevision: await revision(id), finalize: false, admin: true, ...options });
    let state = await get(ids.a);
    assert.equal(state.config.confirmed, false);
    const originalIds = state.cores.map(core => core.id);
    await configureTubes(testDb, ids.a, { expectedRevision: state.revision, coresPerTube: 12,
      colors: ["Biru", "Merah"], confirmed: true, mappingConfirmed: true }, ids.admin);
    state = await get(ids.a);
    assert.equal(state.cores[12].label, "Tube Merah · Core 1");
    assert.deepEqual(state.cores.map(core => core.id), originalIds);
    assert.notEqual(state.cores[0].id, state.cores[12].id);
    const oldRevision = state.revision;
    await markInspected(testDb, ids.a, { expectedRevision: oldRevision, coreNumbers: [1] }, ids.staff);
    await assert.rejects(async () => configureTubes(testDb, ids.a, {
      expectedRevision: oldRevision, coresPerTube: 12, colors: ["Hijau"], confirmed: true, mappingConfirmed: true,
    }, ids.admin), /berubah/);
    await assert.rejects(async () => atlas.verifyCoreUsage(ids.a, "Survei lapangan", "", ids.staff, [], { A: ids.start }, {
      expectedRevision: state.revision, finalize: false, admin: false,
    }), /berubah|admin/);
    await save(ids.a, [], { A: ids.start, B: ids.join }, { reviewedEndpoints: true });
    await save(ids.b, [], { A: ids.join, B: ids.end }, { reviewedEndpoints: true });
    await save(ids.c, [], { A: ids.join, B: ids.north }, { reviewedEndpoints: true });
    const splice = (target, number) => ({ connectionType: "splice", peerSegmentId: target, peerCoreNumber: number, peerSide: "A" });
    await save(ids.a, [{ coreNumber: 1, status: "Available", endConnections: { B: splice(ids.b, 13) } }], {},
      { peerRevisions: { [ids.b]: await revision(ids.b) } });
    state = await get(ids.a);
    let peer = await get(ids.b);
    assert.equal(state.cores[0].connections[0].peerCoreNumber, 13);
    assert.equal(peer.cores[12].connections[0].peerCoreNumber, 1);
    assert.equal(peer.cores[12].connections[0].connectionGroupId, state.cores[0].connections[0].connectionGroupId);
    const stalePeer = peer.revision;
    await markInspected(testDb, ids.b, { expectedRevision: stalePeer, coreNumbers: [2] }, ids.staff);
    await assert.rejects(async () => save(ids.a, [{
      coreNumber: 2, status: "Available", endConnections: { B: splice(ids.b, 2) },
    }], {}, { peerRevisions: { [ids.b]: stalePeer } }), /tujuan berubah/);
    const occupiedGroup = state.cores[0].connections[0].connectionGroupId;
    await assert.rejects(async () => save(ids.c, [{
      coreNumber: 1, status: "Available", endConnections: { A: splice(ids.b, 13) },
    }], {}, { peerRevisions: { [ids.b]: await revision(ids.b) } }), /sudah tersambung/);
    await save(ids.c, [{ coreNumber: 1, status: "Available", endConnections: { A: splice(ids.b, 13) } }], {},
      { peerRevisions: { [ids.b]: await revision(ids.b) }, replaceGroupIds: [occupiedGroup] });
    assert.equal((await get(ids.a)).cores[0].connections.length, 0);
    assert.equal((await get(ids.b)).cores[12].connections[0].peerSegmentId, ids.c);
    await assert.rejects(async () => atlas.verifyCoreUsage(ids.a, "Survei lapangan", "", ids.admin, [], {}, {
      expectedRevision: await revision(ids.a), finalize: true, admin: true,
    }), /seluruh core/);
    state = await get(ids.a);
    await markInspected(testDb, ids.a, { expectedRevision: state.revision, coreNumbers: state.cores.map(core => core.coreNumber) }, ids.staff);
    await atlas.verifyCoreUsage(ids.a, "Survei lapangan", "All cores checked", ids.admin, [], {}, {
      expectedRevision: await revision(ids.a), finalize: true, admin: true,
    });
    assert.equal((await get(ids.a)).attributes.__coreUsageVerification.verified, true);

    const replacementGroup = (await get(ids.b)).cores[12].connections[0].connectionGroupId;
    await save(ids.a, [{ coreNumber: 1, status: "Available", endConnections: {
      A: { connectionType: "termination" }, B: splice(ids.b, 13),
    } }], {}, { peerRevisions: { [ids.b]: await revision(ids.b) }, replaceGroupIds: [replacementGroup] });
    await save(ids.b, [{ coreNumber: 13, status: "Available", endConnections: { B: { connectionType: "termination" } } }]);
    const routes = (await booking.previewConfirmedCorePaths(ids.start, ids.end, 1)).options;
    const route = routes.find(option => option.cableIds.length === 2 && option.cableIds.includes(ids.a) && option.cableIds.includes(ids.b));
    assert(route, "Expected fixture route through two cables");
    const request = await booking.createPathBooking({
      customer: "Tube integration customer", picCustomer: "Test", picCustomerEmail: "test@example.test",
      picCustomerPhone: "0800000000", picPresales: "Test", startNodeId: ids.start, endNodeId: ids.end,
      requestedCores: 1, spanCoreCounts: [1, 1], routeKey: route.routeKey,
    }, ids.staff);
    assert.equal(request.status, "Pending Approval");
    await booking.approveBooking(request.id, ids.admin);
    const active = (await get(ids.a)).cores.find(core => core.allocations.some(part => part.bookingId === request.id));
    assert(active, "Approved booking must allocate an existing core");
    const allocationsBefore = (await q("SELECT * FROM booking_core_sections WHERE booking_id=$1 ORDER BY id", [request.id])).rows;
    const beforeTrace = await snapshot();
    const traced = await atlas.traceCore(ids.a, active.coreNumber);
    assert(traced.nodes.some(node => node.assetId === ids.a && node.coreNumber === active.coreNumber));
    assert.deepEqual(await snapshot(), beforeTrace, "Read-only trace must preserve existing bookings, allocations and physical connections");
    await assert.rejects(async () => save(ids.a, [{
      coreNumber: active.coreNumber, status: active.inventoryStatus, endConnections: { A: { connectionType: "termination" } },
    }], {}, { admin: false }), /admin/);
    await save(ids.a, [{ coreNumber: active.coreNumber, status: active.inventoryStatus,
      endConnections: { A: { connectionType: "termination" } } }]);
    assert.deepEqual((await q("SELECT * FROM booking_core_sections WHERE booking_id=$1 ORDER BY id", [request.id])).rows, allocationsBefore);
    assert.equal((await get(ids.a)).attributes.__coreUsageVerification.reviewRequired, true);
    assert.equal((await get(ids.a)).cores.find(core => core.id === active.id).checkedAt, null);
    assert.equal((await booking.listBookings(true)).find(row => row.id === request.id).pathRequest.connectionReviewRequired, true);
    await booking.markPurchaseOrderIssued(request.id, ids.admin);
    assert((await get(ids.a)).cores.some(core => core.allocations.some(part => part.status === "Used" && part.bookingId === request.id)));
    await booking.releaseBooking(request.id, ids.admin, true);
    assert(!(await get(ids.a)).cores.some(core => core.allocations.some(part => part.bookingId === request.id)));
    assert.equal(tubeReference(145, readTubeConfig({})).label, "Tube Biru · Kelompok 2 · Core 1");
    console.log("PASS: templates preserve fibre IDs; reciprocal splice and replacement; stale source/peer guards; permissions; inspections and verification; booking approval, PO and release preserve allocations.");
  } finally {
    await client.query("ROLLBACK");
    if (before) assert.deepEqual(await snapshot(), before, "Existing bookings, ranges and physical connections must remain identical");
    client.release();
    await db.pool.end();
  }
  console.log("PASS: fixtures rolled back; existing bookings, allocations and connections unchanged.");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
