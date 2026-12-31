import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHomepageConfig } from "./config.ts";

const args = {
  groups: ["Media", "Home", "Infrastructure", "Network", "Other"],
  statics: [{ name: "NAS", group: "Network", weight: 40, icon: "/icons/synology.svg", href: "https://nas.example" }],
  widgets: [{ name: "ntfy", href: "https://ntfy.example", icon: "/icons/ntfy.svg", config: { type: "ntfy", url: "http://ntfy" } }],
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

test("Apps groups come first, Other is unheaded, and Health has its own tab", () => {
  const { layout } = read("settings");
  assert.deepEqual(Object.keys(layout), ["Media", "Home", "Infrastructure", "Network", "Other", "Services"]);
  for (const g of args.groups) assert.equal(layout[g].tab, "Apps");
  assert.equal(layout.Other.header, false);
  assert.equal(layout.Services.tab, "Health");
  assert.equal(layout.Services.header, false);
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

test("statics keep their group and widget cards go to the Health group", () => {
  const services = read("services");
  const group = (name) => services.find((g) => name in g)[name];
  assert.deepEqual(group("Network"), [{ NAS: { weight: 40, icon: "/icons/synology.svg", href: "https://nas.example" } }]);
  assert.equal(group("Services")[0].ntfy.widget.type, "ntfy");
});

test("the UniFi strip widget appears only when configured", () => {
  const types = (f) => JSON.parse(f["widgets.yaml"]).flatMap(Object.keys);
  assert.deepEqual(types(files), ["kubernetes", "longhorn"]);
  const withUnifi = buildHomepageConfig({ ...args, unifi: { url: "https://10.0.0.1", key: "{{HOMEPAGE_VAR_UNIFI_KEY}}" } });
  assert.deepEqual(types(withUnifi), ["kubernetes", "longhorn", "unifi_console"]);
});
