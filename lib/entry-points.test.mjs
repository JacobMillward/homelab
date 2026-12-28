import { test } from "node:test";
import assert from "node:assert/strict";
import { entryPointsFor } from "./entry-points.ts";

test("internal routes use only the websecure entry point", () => {
  assert.deepEqual(entryPointsFor("internal"), ["websecure"]);
});

test("public routes use websecure and the direct entry point", () => {
  assert.deepEqual(entryPointsFor("public"), ["websecure", "direct"]);
});


test("an internal route never reaches the direct entry point", () => {
  assert.ok(!entryPointsFor("internal").includes("direct"));
});
