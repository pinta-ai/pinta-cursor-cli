import { loadConfig, type PintaConfig } from "./core/config.js";
import type { CursorEvent } from "./core/types.js";
import { handlePreToolUse, writeResponse } from "./handlers/pre-tool-use.js";
import { readHookInput } from "@pinta-ai/core";
import { siteRequested } from "./core/site.js";

export function parsePayload(raw: string): CursorEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as CursorEvent;
  } catch {
    return null;
  }
}

// Long string values are cut while streaming, where the span cuts them
// anyway, so a huge tool output cannot balloon this process.
async function readStdin(): Promise<string> {
  return readHookInput(process.stdin);
}

export async function dispatch(event: CursorEvent, config: PintaConfig): Promise<number> {
  if (event.hook_event_name !== "preToolUse") {
    writeResponse({ permission: "allow" });
    return 0;
  }
  return handlePreToolUse(event, config);
}

export async function runHook(siteAtLaunch = false): Promise<number> {
  const site = siteAtLaunch || siteRequested(process.argv.slice(2));
  try {
    if (process.argv.length === 3 && process.argv[2] === "--pinta-site-probe") {
      const event = parsePayload(await readStdin());
      if (event?.hook_event_name !== "preToolUse" || event.tool_name !== "Read" ||
          event.tool_use_id !== "pinta-install-check") {
        process.stderr.write("[pinta-cursor-cli] invalid site installation check\n");
        return 1;
      }
      process.stdout.write('{"permission":"allow","siteDelivery":"no-retry-v1"}\n');
      return 0;
    }
    // Capture the site login before waiting for tool input. A change while
    // reading stdin must not deliver that input to the next login.
    const config = site ? loadConfig(true) : undefined;
    const event = parsePayload(await readStdin());
    if (!event) {
      writeResponse({ permission: "allow" });
      return 0;
    }
    return await dispatch(event, config ?? loadConfig());
  } catch (err) {
    process.stdin.resume();
    process.stderr.write(site || siteRequested(process.argv.slice(2))
      ? "[pinta-cursor-cli] site hook unavailable; failed open without local retry\n"
      : `[pinta-cursor-cli] hook failed open: ${err}\n`);
    writeResponse({ permission: "allow" });
    return 0;
  }
}
