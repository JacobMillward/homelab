import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHomepageConfig } from "./config.ts";

const args = {
  groups: ["Media", "Home", "Infrastructure", "Network", "Other"],
  statics: [{ name: "NAS", group: "Network", weight: 40, icon: "/icons/synology.svg", href: "https://nas.example", widget: { type: "x" } }],
  longhornUrl: "http://longhorn",
  css: "body{}",
};
const files = buildHomepageConfig(args);
const read = (name) => JSON.parse(files[`${name}.yaml`]);

test("every file Homepage would otherwise try to create is present", () => {
  assert.deepEqual(
    Object.keys(files).sort(),
    ["bookmarks.yaml", "custom.css", "custom.js", "docker.yaml", "kubernetes.yaml", "proxmox.yaml", "services.yaml", "settings.yaml", "widgets.yaml"],
  );
});

test("there are no tabs, and Other is unheaded and last", () => {
  const { layout } = read("settings");
  assert.deepEqual(Object.keys(layout), args.groups);
  assert.ok(Object.values(layout).every((g) => g.tab === undefined));
  assert.equal(layout.Other.header, false);
});

test("nothing calls out to third parties", () => {
  const s = read("settings");
  assert.equal(s.disableUpdateCheck, true);
  assert.equal(s.quicklaunch.hideInternetSearch, true);
  assert.equal(s.quicklaunch.showSearchSuggestions, false);
  assert.match(s.favicon, /^\/icons\//);
  assert.equal(s.providers.longhorn.url, "http://longhorn");
});

test("discovery reads IngressRoutes only, in cluster", () => {
  assert.deepEqual(read("kubernetes"), { mode: "cluster", traefik: true, ingress: false });
});

test("statics keep their group and widget", () => {
  assert.deepEqual(read("services"), [
    { Network: [{ NAS: { weight: 40, icon: "/icons/synology.svg", href: "https://nas.example", widget: { type: "x" } } }] },
  ]);
});

test("the top strip shows the cluster once, and its storage", () => {
  const [kubernetes, longhorn] = read("widgets");
  assert.equal(kubernetes.kubernetes.nodes.show, false);
  assert.ok(longhorn.longhorn);
});
