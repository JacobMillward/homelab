import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHomeWgConfig } from "./wg-config.ts";

const cfg = buildHomeWgConfig({
  address: "10.99.0.2/24", vpsPublicKey: "PUB", vpsIp: "203.0.113.1",
  vpsTunnelIp: "10.99.0.1", postUp: ["up-a"], postDown: ["down-a"],
});

test("peer section carries the pre-shared key placeholder", () => {
  assert.match(cfg.split("[Peer]")[1], /^PresharedKey = __HOME_WG_PSK__$/m);
});

test("keeps the existing tunnel settings", () => {
  assert.match(cfg, /^PrivateKey = __HOME_WG_PRIVATE_KEY__$/m);
  assert.match(cfg, /^Endpoint = 203\.0\.113\.1:51820$/m);
  assert.match(cfg, /^AllowedIPs = 10\.99\.0\.1\/32$/m);
  assert.match(cfg, /^PersistentKeepalive = 25$/m);
  assert.match(cfg, /^PostUp = up-a$/m);
  assert.match(cfg, /^PostDown = down-a$/m);
});
