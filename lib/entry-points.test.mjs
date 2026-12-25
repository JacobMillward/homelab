import { test } from "node:test";
import assert from "node:assert/strict";
import { entryPointsFor } from "./entry-points.ts";

test("internal routes use only the websecure entry point", () => {
  assert.deepEqual(entryPointsFor("internal"), ["websecure"]);
});

test("public routes use websecure and the public entry point", () => {
  assert.deepEqual(entryPointsFor("public"), ["websecure", "public"]);
});

test("an internal route never reaches the public entry point", () => {
  assert.ok(!entryPointsFor("internal").includes("public"));
});
