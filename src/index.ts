import { loadEnvFile } from "./env-file.js";
import { siteRequested } from "./core/site.js";

const siteAtLaunch = siteRequested(process.argv.slice(2));
if (!siteAtLaunch) loadEnvFile();

async function main(): Promise<void> {
  const { runHook } = await import("./hook.js");
  process.exitCode = await runHook(siteAtLaunch);
}

void main();
