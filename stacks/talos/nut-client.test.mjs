import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNutClientPatch } from "./nut-client.ts";

const c = buildNutClientPatch({ server: "10.96.34.93", password: "s3cret" });

test("follows the cluster's NUT server as a secondary and powers off", () => {
  assert.match(c, /kind: ExtensionServiceConfig\nname: nut-client\n/);
  assert.match(c, /^\s+MONITOR cyberpower@10\.96\.34\.93 1 secondary "s3cret" secondary$/m);
  assert.match(c, /^\s+SHUTDOWNCMD "\/sbin\/poweroff"$/m);
});

// A server pod restart on battery must not read as a dead UPS.
test("tolerates a short server restart", () => {
  assert.match(c, /^\s+DEADTIME 90$/m);
});
