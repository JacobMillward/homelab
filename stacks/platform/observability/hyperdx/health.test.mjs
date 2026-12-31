import { test } from "node:test";
import assert from "node:assert/strict";
import { HEALTH_DASHBOARD, buildDashboardBody } from "./health.ts";

const { tiles } = HEALTH_DASHBOARD;

test("tiles fit the 24 column grid without overlapping", () => {
  const cells = new Set();
  for (const t of tiles) {
    assert.ok(t.x >= 0 && t.x + t.w <= 24, t.id);
    for (let x = t.x; x < t.x + t.w; x++) {
      for (let y = t.y; y < t.y + t.h; y++) {
        assert.ok(!cells.has(`${x},${y}`), `${t.id} overlaps`);
        cells.add(`${x},${y}`);
      }
    }
  }
  assert.equal(new Set(tiles.map((t) => t.id)).size, tiles.length);
});

test("tiles read metrics only", () => {
  for (const t of tiles) assert.doesNotMatch(t.sql, /otel_logs|otel_traces/, t.id);
});

test("the request body wraps each tile as a raw SQL chart", () => {
  const body = buildDashboardBody(HEALTH_DASHBOARD, "conn1");
  assert.equal(body.name, "Homelab health");
  const [first] = body.tiles;
  assert.deepEqual(first.config, { configType: "sql", displayType: tiles[0].display, connectionId: "conn1", sqlTemplate: tiles[0].sql });
  assert.equal(first.id, tiles[0].id);
});
