import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { envFilePath } from "../env-file.js";

export type SiteRelay = Readonly<{ launch: string; port: number; token: string; epoch: string }>;

const siteMarker = () => path.join(os.homedir(), ".pinta", "manager-site.sha256");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function invalid(): never {
  throw new Error("Site relay configuration unavailable");
}

function privateText(file: string, privateParent = false): string {
  const uid = process.getuid?.();
  const parent = fs.lstatSync(path.dirname(file));
  if (!parent.isDirectory() || (uid !== undefined &&
      (parent.uid !== uid || (parent.mode & (privateParent ? 0o077 : 0o022))))) invalid();
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > 64 * 1024 ||
      (uid !== undefined && (info.uid !== uid || (info.mode & 0o077)))) invalid();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== info.dev || opened.ino !== info.ino || opened.ctimeMs !== info.ctimeMs) invalid();
    const bytes = Buffer.alloc(info.size + 1);
    if (fs.readSync(fd, bytes) !== info.size || fs.fstatSync(fd).ctimeMs !== info.ctimeMs) invalid();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, info.size));
    if (text.includes("\0")) invalid();
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

// The command and file identify the installation. Only its fresh heartbeat
// supplies a port and token; inherited exporter settings never participate.
export function readSiteRelay(launch: string): SiteRelay {
  const match = /^--pinta-site=(onprem|airgap):([a-f0-9]{64})$/.exec(launch);
  if (!match) invalid();
  const [, mode, binding] = match;
  const settings = privateText(envFilePath()).split(/\r?\n/).filter(line =>
    /^(PINTA_DEPLOYMENT_MODE|PINTA_CURSOR_SITE_BINDING)$/i.test(line.split("=", 1)[0].trim()));
  if (settings.length !== 2 || !settings.includes(`PINTA_DEPLOYMENT_MODE=${mode}`) ||
      !settings.includes(`PINTA_CURSOR_SITE_BINDING=${binding}`) ||
      privateText(siteMarker(), true) !== `${binding}\n`) invalid();

  const heartbeat: Record<string, unknown> = JSON.parse(privateText(path.join(os.homedir(), ".pinta", "manager", "heartbeat")));
  if (heartbeat?.schema_version !== "1" || heartbeat.platform !== process.platform ||
      heartbeat.channel !== `site:${binding}` || typeof heartbeat.updated_at !== "string") invalid();
  const { port, relay_token: token, site_epoch: epoch } = heartbeat;
  const updated = Date.parse(heartbeat.updated_at);
  const age = Date.now() - updated;
  if (!Number.isFinite(updated) || new Date(updated).toISOString() !== heartbeat.updated_at ||
      age < 0 || age > 5000 || typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof token !== "string" || !uuid.test(token) || typeof epoch !== "string" || !uuid.test(epoch)) invalid();
  return { launch, port, token, epoch };
}

export function siteRequested(args: string[]): boolean {
  if (args.some(arg => arg.startsWith("--pinta-site")) ||
      (process.env.PINTA_DEPLOYMENT_MODE ?? "saas") !== "saas" ||
      process.env.PINTA_CURSOR_SITE_BINDING !== undefined) return true;
  // A site marker can veto hosted delivery, never select a site by itself.
  try {
    return !!fs.lstatSync(siteMarker(), { throwIfNoEntry: false });
  } catch {
    return true;
  }
}

export function verifyRelay(site: SiteRelay): void {
  const current = readSiteRelay(site.launch);
  if (current.port !== site.port || current.token !== site.token || current.epoch !== site.epoch) invalid();
}
