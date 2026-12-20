import os from "node:os";
import path from "node:path";
import { readSiteRelay, siteRequested, type SiteRelay } from "./site.js";

export interface HostedConfig {
  site?: never;
  pluginData: string;
  tracePath: string;
}

export type PintaConfig = HostedConfig | { site: SiteRelay };

export function pluginDataDir(): string {
  return (
    process.env.PINTA_CURSOR_DATA ||
    process.env.PINTA_PLUGIN_DATA ||
    path.join(os.homedir(), ".pinta", "adaptors", "pinta-cursor-cli")
  );
}

export function loadConfig(siteAtLaunch = false): PintaConfig {
  const args = process.argv.slice(2);
  if (siteAtLaunch || siteRequested(args)) {
    if (args.length !== 1) throw new Error("Missing or ambiguous site launch");
    return { site: readSiteRelay(args[0]) };
  }
  const pluginData = pluginDataDir();
  return {
    pluginData,
    tracePath: path.join(pluginData, "trace.json"),
  };
}
