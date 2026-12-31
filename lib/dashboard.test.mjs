import { test } from "node:test";
import assert from "node:assert/strict";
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

test("static entries link to the mesh names, and UniFi is optional", () => {
  const withUnifi = staticEntries("example.com", { unifi: true });
  assert.equal(withUnifi.find((e) => e.name === "NAS").href, "https://nas.internal.example.com");
  assert.equal(withUnifi.find((e) => e.name === "UniFi").href, "https://unifi.internal.example.com");
  assert.ok(!staticEntries("example.com", { unifi: false }).some((e) => e.name === "UniFi"));
});

test("every icon is served locally and every group is known", () => {
  const all = [...Object.values(DASHBOARD_ENTRIES), ...staticEntries("example.com", { unifi: true })];
  for (const e of all) {
    assert.match(e.icon, /^\/icons\/[a-z0-9-]+\.svg$/);
    assert.ok(DASHBOARD_GROUPS.includes(e.group), e.group);
  }
});

test("authelia pods carry only the app label", () => {
  assert.equal(dashboardAnnotations("authelia", "h")[`${A}pod-selector`], "app=authelia");
});
