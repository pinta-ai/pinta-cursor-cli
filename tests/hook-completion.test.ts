import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const scratch = mkdtempSync(path.join(os.tmpdir(), "pinta-cursor-completion-"));
const bundle = path.join(scratch, "hook.cjs");

beforeAll(async () => {
  await build({
    entryPoints: ["src/index.ts"],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
  });
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

it.each([
  ["ALLOW", 0],
  ["DENY", 2],
] as const)("records the real preToolUse completion without changing %s", async (decision, exitCode) => {
  const home = mkdtempSync(path.join(scratch, "home-"));
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(req.url === "/guard" ? { decision, durationMs: 1 } : {}));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [bundle], {
          env: {
            HOME: home,
            USERPROFILE: home,
            SystemRoot: process.env.SystemRoot,
            PINTA_CURSOR_DATA: path.join(home, "cursor-data"),
            PINTA_GUARD_ENDPOINT: `${endpoint}/guard`,
            OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${endpoint}/v1/traces`,
          },
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 5_000,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += String(chunk); });
        child.stderr.on("data", (chunk) => { stderr += String(chunk); });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(JSON.stringify({
          hook_event_name: "preToolUse",
          conversation_id: "completion-test",
          tool_use_id: "call-1",
          tool_name: "Shell",
          tool_input: { command: "pwd" },
        }));
      },
    );

    expect(result.code, result.stderr).toBe(exitCode);
    expect(JSON.parse(result.stdout)).toMatchObject({ permission: decision.toLowerCase() });
    const directory = path.join(home, ".pinta", "manager", "hook-completions");
    const records: unknown[] = readdirSync(directory)
      .filter((file) => file.endsWith(".jsonl"))
      .flatMap((file) => readFileSync(path.join(directory, file), "utf8").trim().split("\n"))
      .map((line) => JSON.parse(line));
    expect(records).toEqual([
      expect.objectContaining({ adaptor: "pinta-cursor-cli", phase: "pre" }),
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
