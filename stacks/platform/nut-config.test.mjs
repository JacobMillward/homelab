import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNutConfig } from "./nut-config.ts";

const c = buildNutConfig({ primaryPassword: "s3cret" });

test("drives the CyberPower UPS and judges low battery by runtime", () => {
  for (const line of [/^\[cyberpower\]$/m, /driver = usbhid-ups/, /vendorid = 0764/, /productid = 0601/,
    /^\s*ignorelb$/m, /override\.battery\.runtime\.low = 300$/m, /offdelay = 180$/m, /ondelay = 240$/m]) {
    assert.match(c["ups.conf"], line);
  }
});

test("has one primary user that may only send shutdown.return", () => {
  assert.match(c["upsd.users"], /\[primary\]\n\s+password = "s3cret"\n\s+upsmon primary\n\s+instcmds = shutdown\.return/);
});

// No node client yet: cutting UPS output now would power off a running node.
test("does not touch the UPS output on low battery", () => {
  assert.match(c["upsmon.conf"], /^SHUTDOWNCMD "\/bin\/true"$/m);
});
