import { loadConfig, type PintaConfig } from "./core/config.js";
import type { CursorEvent } from "./core/types.js";
import { handlePreToolUse, writeResponse } from "./handlers/pre-tool-use.js";
import { readHookInput } from "@pinta-ai/core";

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

export async function runHook(): Promise<number> {
  try {
    const event = parsePayload(await readStdin());
    if (!event) {
      writeResponse({ permission: "allow" });
      return 0;
    }
    return await dispatch(event, loadConfig());
  } catch (err) {
    process.stderr.write(`[pinta-cursor-cli] hook failed open: ${err}\n`);
    writeResponse({ permission: "allow" });
    return 0;
  }
}
