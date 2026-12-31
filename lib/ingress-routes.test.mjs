import { test } from "node:test";
import assert from "node:assert/strict";
import { ingressRoutes } from "./ingress-routes.ts";

const base = { host: "music.example.com", serviceName: "navidrome", servicePort: 4533, authMiddleware: "authelia" };
const bypass = { pathPrefix: "/rest/", middlewares: ["music-strip-auth-headers", "music-ratelimit"] };

test("without a bypass the single route is unchanged and has no priority", () => {
  assert.deepEqual(ingressRoutes(base), [
    {
      match: "Host(`music.example.com`)",
      kind: "Rule",
      services: [{ name: "navidrome", port: 4533 }],
      middlewares: [{ name: "authelia" }],
    },
  ]);
});

test("a bypass adds a path route that skips the auth middleware", () => {
  const routes = ingressRoutes({ ...base, apiBypass: bypass });
  assert.equal(routes.length, 2);
  const api = routes.find((r) => r.match.includes("PathPrefix"));
  assert.equal(api.match, "Host(`music.example.com`) && PathPrefix(`/rest/`)");
  assert.deepEqual(api.middlewares, [{ name: "music-strip-auth-headers" }, { name: "music-ratelimit" }]);
  assert.ok(!api.middlewares.some((m) => m.name === "authelia"));
});

test("the UI route keeps the auth middleware when a bypass exists", () => {
  const ui = ingressRoutes({ ...base, apiBypass: bypass }).find((r) => !r.match.includes("PathPrefix"));
  assert.equal(ui.match, "Host(`music.example.com`)");
  assert.deepEqual(ui.middlewares, [{ name: "authelia" }]);
});

test("the bypass route outranks the UI route", () => {
  const routes = ingressRoutes({ ...base, apiBypass: bypass });
  const api = routes.find((r) => r.match.includes("PathPrefix"));
  const ui = routes.find((r) => !r.match.includes("PathPrefix"));
  assert.equal(ui.priority, 1);
  assert.equal(api.priority, 100);
});

test("a prefix without surrounding slashes is rejected", () => {
  for (const pathPrefix of ["rest/", "/rest", "/", "", "/rest/../x", "/a/../"]) {
    assert.throws(() => ingressRoutes({ ...base, apiBypass: { ...bypass, pathPrefix } }), /pathPrefix/);
  }
});

test("no auth middleware gives a route without middlewares", () => {
  assert.deepEqual(ingressRoutes({ ...base, authMiddleware: undefined })[0].middlewares, []);
});
