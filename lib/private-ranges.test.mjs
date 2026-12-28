import { test } from "node:test";
import assert from "node:assert/strict";
import { PRIVATE_SOURCE_RANGES } from "./private-ranges.ts";

test("private ranges exclude public space and include the cluster, LAN and NetBird ranges", () => {
  assert.deepEqual(PRIVATE_SOURCE_RANGES, ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"]);
  assert.ok(!PRIVATE_SOURCE_RANGES.includes("0.0.0.0/0"));
});
