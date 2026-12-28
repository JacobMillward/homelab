import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGatewayCustomConfig } from "./gateway-config.ts";

const cfg = () => JSON.parse(buildGatewayCustomConfig());

test("severity runs before HyperDX's keyword guess in the default logs pipeline", () => {
  const p = cfg().service.pipelines["logs/out-default"].processors;
  assert.ok(p.indexOf("transform/severity") < p.indexOf("transform"));
  assert.equal(p[0], "memory_limiter");
  assert.equal(p.at(-1), "batch");
});

test("sets both severity text and number for every pino level", () => {
  const { statements } = cfg().processors["transform/severity"].log_statements[0];
  for (const [level, text] of [[30, "info"], [50, "error"], [60, "fatal"]]) {
    assert.ok(statements.some((s) => s.includes(`"level\\":${level}[,}]`) && s.includes(`severity_text, "${text}"`)));
  }
  assert.equal(statements.length, 12);
});

test("log bodies lose Subsonic credential parameters before they are stored", () => {
  const cfg = JSON.parse(buildGatewayCustomConfig());
  const redact = cfg.processors["transform/redact"];
  assert.ok(redact, "transform/redact exists");
  assert.equal(redact.error_mode, "ignore");
  const statements = redact.log_statements.flatMap((s) => s.statements).join("\n");
  for (const param of ["apiKey", "t", "s", "p"]) {
    assert.ok(statements.includes(param), `redacts ${param}`);
  }
  assert.ok(!statements.includes("(u|"), "keeps the username parameter");
  const procs = cfg.service.pipelines["logs/out-default"].processors;
  assert.ok(procs.indexOf("transform/redact") > procs.indexOf("memory_limiter"));
  assert.ok(procs.indexOf("transform/redact") < procs.indexOf("transform"), "redacts before HyperDX's own parsing");
});
