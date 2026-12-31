import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dashboardAnnotations, staticEntries, DASHBOARD_GROUPS, DASHBOARD_ENTRIES } from "./dashboard.ts";

const A = "gethomepage.dev/";

test("a placed route gets its group, name and pod selector", () => {
  const a = dashboardAnnotations("music", "https://music.example.com");
  assert.equal(a[`${A}enabled`], "true");
  assert.equal(a[`${A}group`], "Media");
  assert.equal(a[`${A}name`], "Navidrome");
  assert.equal(a[`${A}href`], "https://music.example.com");
  assert.equal(a[`${A}pod-selector`], "app=navidrome");
});

test("an unplaced route lands last in Other with defaults", () => {
  const a = dashboardAnnotations("foo", "https://foo.example.com");
  assert.equal(a[`${A}group`], "Other");
  assert.equal(a[`${A}name`], "foo");
  assert.equal(a[`${A}weight`], "1000");
  assert.equal(a[`${A}pod-selector`], "app=foo");
  assert.equal(a[`${A}icon`], "/icons/app.svg");
});

test("a caller's pod selector applies only to unplaced routes", () => {
  assert.equal(dashboardAnnotations("foo", "h", "a=b")[`${A}pod-selector`], "a=b");
  assert.equal(dashboardAnnotations("joplin", "h")[`${A}pod-selector`], "app=joplin-server");
});

test("static entries link to the LAN addresses, and UniFi is optional", () => {
  const withUnifi = staticEntries({ nas: "https://10.0.0.2:5001", unifi: "https://10.0.0.1" });
  assert.equal(withUnifi.find((e) => e.name === "NAS").href, "https://10.0.0.2:5001");
  assert.equal(withUnifi.find((e) => e.name === "UniFi").href, "https://10.0.0.1");
  assert.ok(!staticEntries({ nas: "h" }).some((e) => e.name === "UniFi"));
});

test("every icon is served locally and every group is known", () => {
  const all = [...Object.values(DASHBOARD_ENTRIES), ...staticEntries({ nas: "h", unifi: "h" })];
  for (const e of all) {
    assert.match(e.icon, /^\/icons\/[a-z0-9-]+\.svg$/);
    assert.ok(DASHBOARD_GROUPS.includes(e.group), e.group);
  }
});

test("authelia pods carry only the app label", () => {
  assert.equal(dashboardAnnotations("authelia", "h")[`${A}pod-selector`], "app=authelia");
});

test("tile widgets become annotations that carry placeholders only", () => {
  const a = dashboardAnnotations("forgejo", "h");
  assert.equal(a[`${A}widget.type`], "gitea");
  assert.equal(a[`${A}widget.key`], "{{HOMEPAGE_VAR_FORGEJO_TOKEN}}");
  assert.equal(a[`${A}widget.fields`], '["pulls","issues"]');
  assert.equal(dashboardAnnotations("music", "h")[`${A}widget.type`], "navidrome");
  assert.equal(dashboardAnnotations("ntfy", "h")[`${A}widget.type`], undefined);
});

test("CrowdSec shows bans, and the health link appears only with a dashboard", () => {
  const all = staticEntries({ nas: "h", health: "https://d" });
  assert.equal(all.find((e) => e.name === "CrowdSec").widget.fields, '["bans"]');
  assert.equal(all.find((e) => e.name === "Health").href, "https://d");
  assert.ok(!staticEntries({ nas: "h" }).some((e) => e.name === "Health"));
});

test("Home Assistant has a tile with its own icon file", () => {
  const a = dashboardAnnotations("ha", "h");
  assert.equal(a[`${A}name`], "Home Assistant");
  assert.equal(a[`${A}group`], "Home");
  assert.equal(a[`${A}pod-selector`], "app=home-assistant");
  assert.ok(existsSync(new URL(`../stacks/platform/homepage${a[`${A}icon`]}`, import.meta.url)));
});
