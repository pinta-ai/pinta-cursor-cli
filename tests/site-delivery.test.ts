import { build } from "esbuild";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pinta-cursor-site-"));
const bundle = path.join(scratch, "hook.cjs");
const binding = "a".repeat(64);
const guard = "/guard/evaluate?guard_copy=original";
const trace = "/v1/traces";
const input = {
  hook_event_name: "preToolUse",
  tool_name: "Read",
  tool_use_id: "call-1",
  tool_input: { path: "FAKE0-current.md" },
};

beforeAll(async () => {
  await build({
    entryPoints: ["src/index.ts"], outfile: bundle, bundle: true,
    platform: "node", format: "cjs", target: "node18",
  });
});

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function fixture(mode?: "onprem" | "airgap" | "saas") {
  const home = fs.mkdtempSync(path.join(scratch, "home-"));
  const manager = path.join(home, ".pinta", "manager");
  const data = path.join(home, ".pinta", "adaptors", "pinta-cursor-cli");
  const settings = path.join(home, ".cursor", "pinta-cursor-cli.env");
  const marker = path.join(home, ".pinta", "manager-site.sha256");
  const heartbeat = path.join(manager, "heartbeat");
  const retry = path.join(data, "failed-spans.jsonl");
  for (const dir of [manager, data, path.dirname(settings)]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const epoch = randomUUID();
  const requests: { route: string; body: string; authorized: boolean }[] = [];
  const control = {
    decision: "ALLOW", stored: false, status: 200, redirect: "", rejected: 0, change: "",
    reply: "", disconnect: "",
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    const route = req.url ?? "";
    requests.push({
      route, body,
      authorized: req.headers["x-pinta-relay-token"] === token &&
        req.headers["x-pinta-site-epoch"] === (site ? epoch : undefined),
    });
    res.setHeader("connection", "close");
    if (control.disconnect === route) {
      res.destroy();
    } else if (control.redirect === route) {
      res.writeHead(307, { location: "/unexpected" }).end();
    } else if (route === guard) {
      if (control.change === "missing") fs.unlinkSync(heartbeat);
      if (control.change === "login") refresh(undefined, { site_epoch: randomUUID() });
      res.end(JSON.stringify({ decision: control.decision, stored: control.stored }));
    } else {
      res.writeHead(control.status).end(control.reply || JSON.stringify(control.status === 200
        ? { partialSuccess: control.rejected ? { rejectedSpans: control.rejected } : {} }
        : { error: "FAKE0-detail" }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const origin = `http://127.0.0.1:${address.port}`;
  const site = mode === "onprem" || mode === "airgap";
  const args = site ? [`--pinta-site=${mode}:${binding}`] : [];
  const hosted = {
    PINTA_GUARD_ENDPOINT: origin + guard,
    PINTA_RELAY_TOKEN: token,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: origin + trace,
    OTEL_EXPORTER_OTLP_HEADERS: `x-pinta-relay-token=${token}`,
  };
  if (site) {
    fs.writeFileSync(marker, `${binding}\n`, { mode: 0o600 });
    fs.writeFileSync(settings, `KEEP=true\nPINTA_DEPLOYMENT_MODE=${mode}\nPINTA_CURSOR_SITE_BINDING=${binding}\n`, { mode: 0o600 });
  }
  const refresh = (channel = `site:${binding}`, extra = {}) => fs.writeFileSync(heartbeat, JSON.stringify({
    schema_version: "1", platform: process.platform, channel, port: address.port,
    relay_token: token, site_epoch: epoch, updated_at: new Date().toISOString(), ...extra,
  }), { mode: 0o600 });
  const run = async (extra: NodeJS.ProcessEnv = {}, flags = args, event = input) => {
    requests.length = 0;
    const child = spawn(process.execPath, [bundle, ...flags], {
      cwd: home,
      env: {
        HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
        ...(!site && hosted), PINTA_DEPLOYMENT_MODE: mode, ...extra,
      },
      timeout: 4000,
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.stdin.end(JSON.stringify(event));
    const [code] = await once(child, "close");
    expect(stderr).not.toContain(token);
    expect(stderr).not.toContain(epoch);
    expect(stderr).not.toMatch(/FAKE0|\.cursor|failed-spans/);
    return { code, verdict: stdout ? JSON.parse(stdout) : undefined, stdout, stderr, routes: requests.map(r => r.route) };
  };
  return {
    home, settings, marker, data, retry, requests, control, refresh, run, hosted, origin,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

it.each([undefined, "saas"] as const)("keeps hosted retry and flush with mode %s", async mode => {
  const f = await fixture(mode);
  try {
    f.control.status = 503;
    expect(await f.run()).toMatchObject({ code: 0, routes: [guard, trace] });
    expect(fs.existsSync(f.retry)).toBe(true);
    f.control.status = 200;
    expect(await f.run()).toMatchObject({ code: 0, routes: [guard, trace, trace] });
    expect(f.requests.every(r => r.authorized)).toBe(true);
    expect(fs.existsSync(f.retry)).toBe(false);
  } finally {
    f.close();
  }
});

it("only confirms the site delivery capability for the explicit installation check", async () => {
  const f = await fixture("onprem");
  try {
    const args = ["--pinta-site-probe"];
    expect(await f.run(f.hosted, args)).toMatchObject({ code: 1, routes: [], stdout: "" });
    expect(await f.run(f.hosted, args, { ...input, tool_use_id: "pinta-install-check" })).toMatchObject({
      code: 0, stdout: '{"permission":"allow","siteDelivery":"no-retry-v1"}\n', stderr: "", routes: [],
    });
    expect(fs.readdirSync(f.data)).toEqual([]);
  } finally {
    f.close();
  }
});

it("distinguishes confirmation, uncertainty and disconnects without a site data directory", async () => {
  const f = await fixture("airgap");
  try {
    const elsewhere = path.join(f.home, "stale");
    const stale = {
      PINTA_GUARD_ENDPOINT: f.origin + "/stale", PINTA_RELAY_TOKEN: "FAKE0-stale",
      OTEL_EXPORTER_OTLP_ENDPOINT: f.origin + "/stale", OTEL_EXPORTER_OTLP_HEADERS: "fake=FAKE0",
      PINTA_CURSOR_DATA: elsewhere, PINTA_PLUGIN_DATA: elsewhere,
    };
    fs.rmdirSync(f.data);
    for (const [status, reply, expected] of [
      [200, '{"partialSuccess":{}}', /^$/],
      [200, '{"partialSuccess":{"rejectedSpans":"0"}}', /^$/],
      [200, '{"partialSuccess":{"rejectedSpans":"1","errorMessage":"FAKE0"}}', /rejected/],
      [503, '{"error":"site trace queue storage unconfirmed"}', /unconfirmed.*503/],
      [200, '{"error":"FAKE0","partialSuccess":{}}', /unconfirmed/],
      [200, '{"partialSuccess":{"rejectedSpans":false}}', /unconfirmed/],
      [200, '{"partialSuccess":{"rejectedSpans":"invalid"}}', /unconfirmed/],
      [200, '{"partialSuccess":{"rejectedSpans":-1}}', /unconfirmed/],
      [200, '{"partialSuccess":{"errorMessage":{}}}', /unconfirmed/],
      [200, "FAKE0".repeat(14_000), /unconfirmed/],
    ] as const) {
      f.refresh();
      Object.assign(f.control, { status, reply });
      const result = await f.run(stale);
      expect(result).toMatchObject({ code: 0, verdict: { permission: "allow" }, routes: [guard, trace] });
      expect(result.stderr).toMatch(expected);
      expect(f.requests.every(r => r.authorized)).toBe(true);
    }
    f.control.reply = "";
    for (const route of [guard, trace]) {
      f.refresh();
      f.control.disconnect = route;
      const result = await f.run(stale);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain("no local retry");
      expect(result.routes.filter(r => r === route)).toHaveLength(1);
    }
    expect(fs.existsSync(elsewhere) || fs.existsSync(f.data)).toBe(false);
  } finally {
    f.close();
  }
});

it.each(["onprem", "airgap"] as const)("only sends this %s event, never an earlier retry", async mode => {
  const f = await fixture(mode);
  try {
    const prior = JSON.stringify({ savedAt: Date.now(), payload: { resourceSpans: [{ marker: "FAKE0-previous" }] } }) + "\n";
    fs.writeFileSync(f.retry, prior);
    for (const status of [503, 413, 200]) {
      f.refresh();
      f.control.status = status;
      f.control.rejected = status === 200 ? 1 : 0;
      const result = await f.run({
        ...f.hosted, PINTA_DEPLOYMENT_MODE: "saas", PINTA_GUARD_DISABLED: "1",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: f.origin + "/stale",
      });
      expect(result).toMatchObject({ code: 0, verdict: { permission: "allow" }, routes: [guard, trace] });
      expect(result.stderr).toContain(status === 200 ? "rejected" : String(status));
      expect(f.requests.every(r => r.authorized && r.body.includes("FAKE0-current") && !r.body.includes("FAKE0-previous"))).toBe(true);
      expect(fs.readFileSync(f.retry, "utf8")).toBe(prior);
      expect(fs.readdirSync(f.data)).toEqual(["failed-spans.jsonl"]);
    }
  } finally {
    f.close();
  }
});

it("does not requeue a site denial, with or without Manager handoff", async () => {
  const f = await fixture("airgap");
  try {
    f.control.decision = "DENY";
    for (const stored of [true, false]) {
      f.refresh();
      f.control.stored = stored;
      const result = await f.run(f.hosted);
      expect(result).toMatchObject({ code: 2, verdict: { permission: "deny" }, routes: [guard] });
      expect(result.stderr.includes("handoff unconfirmed")).toBe(!stored);
      expect(fs.readdirSync(f.data)).toEqual([]);
    }
    const dir = path.join(f.home, ".pinta", "manager", "hook-completions");
    const records = fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), "utf8")).join("");
    expect(records).not.toContain("FAKE0");
    expect(records.trim().split("\n")).toHaveLength(2);
  } finally {
    f.close();
  }
});

it("never follows a redirect or hands the original to a new relay during a hook", async () => {
  const f = await fixture("onprem");
  try {
    for (const route of [guard, trace]) {
      f.refresh();
      f.control.redirect = route;
      const result = await f.run(f.hosted);
      expect(result.code).toBe(0);
      expect(result.routes).not.toContain("/unexpected");
      expect(result.stderr).not.toBe("");
    }
    f.control.redirect = "";
    for (const change of ["missing", "login"]) {
      f.control.change = change;
      f.refresh();
      expect(await f.run(f.hosted)).toMatchObject({ code: 0, routes: [guard] });
    }
    expect(fs.readdirSync(f.data)).toEqual([]);
  } finally {
    f.close();
  }
});

it("cannot downgrade a missing or conflicting site profile to hosted delivery", async () => {
  const f = await fixture("airgap");
  try {
    const stale = { ...f.hosted, PINTA_DEPLOYMENT_MODE: "saas" };
    f.refresh("stage");
    expect((await f.run(stale)).routes).toEqual([]);
    for (const extra of [
      { platform: "other" }, { updated_at: new Date(Date.now() - 60_000).toISOString() },
      { site_epoch: undefined }, { site_epoch: "FAKE0" }, { relay_token: "FAKE0" }, { port: 0 },
    ]) {
      f.refresh(undefined, extra);
      expect((await f.run(stale)).routes).toEqual([]);
    }
    f.refresh();
    expect((await f.run(stale, [])).routes).toEqual([]);
    if (process.platform !== "win32") {
      fs.chmodSync(f.settings, 0o644);
      expect((await f.run(stale)).routes).toEqual([]);
      fs.chmodSync(f.settings, 0o600);
      fs.chmodSync(path.dirname(f.marker), 0o755);
      expect((await f.run(stale)).routes).toEqual([]);
      fs.chmodSync(path.dirname(f.marker), 0o700);
      fs.unlinkSync(f.marker);
      fs.symlinkSync("missing", f.marker);
      expect((await f.run(stale, [])).routes).toEqual([]);
      fs.unlinkSync(f.marker);
    }
    fs.writeFileSync(f.marker, `${"b".repeat(64)}\n`, { mode: 0o600 });
    expect((await f.run(stale)).routes).toEqual([]);
    fs.writeFileSync(f.marker, `${binding}\n`);
    f.refresh();
    expect((await f.run(stale)).routes).toEqual([guard, trace]);
    fs.appendFileSync(f.settings, "PINTA_DEPLOYMENT_MODE=saas\n");
    expect((await f.run(stale)).routes).toEqual([]);
    fs.unlinkSync(f.settings);
    expect((await f.run(stale)).routes).toEqual([]);
    expect(fs.readdirSync(f.data)).toEqual([]);
  } finally {
    f.close();
  }
});
