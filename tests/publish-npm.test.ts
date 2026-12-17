import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishNpm } from "../scripts/publish-npm.mjs";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const pack = {
  name: "@pinta-ai/pinta-cursor-cli",
  version: "0.1.2",
  filename: "tested.tgz",
  integrity: "sha512-tested",
};

function registry(extraVersions = {}) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    name: pack.name,
    "dist-tags": { latest: "0.1.1" },
    versions: { "0.1.1": {}, ...extraVersions },
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Cursor npm releases", () => {
  it.each([
    ["0.1.2", "latest"],
    ["0.1.2-rc.9", "next"],
    ["0.1.2-skax.1", "skax"],
  ])("publishes the packed %s bytes only on %s", async (version, tag) => {
    registry();
    await publishNpm({ ...pack, version }, tag !== "latest");
    expect(execFileSync).toHaveBeenCalledWith("npm", [
      "publish", "./tested.tgz", "--ignore-scripts", "--access", "public",
      "--registry", "https://registry.npmjs.org", "--tag", tag,
    ], { stdio: "inherit" });
  });

  it("keeps Stage independent of npm until explicitly enabled", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await publishNpm({ ...pack, version: "0.1.2-rc.9" }, false)).toContain("GitHub only");
    expect(fetch).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("checks an existing exact version even when latest points elsewhere", async () => {
    const version = "0.1.2-rc.9";
    registry({ [version]: { dist: { integrity: pack.integrity } } });
    expect(await publishNpm({ ...pack, version }, true)).toContain("verified");
    registry({ [version]: { dist: { integrity: "sha512-other" } } });
    await expect(publishNpm({ ...pack, version }, true)).rejects.toThrow("integrity");
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("does not move latest backwards on a delayed stable release", async () => {
    registry();
    await expect(publishNpm({ ...pack, version: "0.1.0" }, false)).rejects.toThrow("backwards");
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it.each([403, 404, 503])("does not publish after an npm lookup returns %i", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(publishNpm(pack, false)).rejects.toThrow(status === 404 ? "one-time setup" : `HTTP ${status}`);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("fails the workflow if npm refuses publication", async () => {
    registry();
    vi.mocked(execFileSync).mockImplementationOnce(() => { throw new Error("npm E403"); });
    await expect(publishNpm(pack, false)).rejects.toThrow("npm E403");
  });
});
