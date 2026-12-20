import type { OtlpPayload } from "@pinta-ai/core";
import type { PintaConfig } from "../core/config.js";
import {
  attachGuardDecision,
  evaluateGuard,
  type GuardResult,
} from "../core/guard.js";
import { evaluateSiteGuard } from "../core/site-transport.js";
import type { CursorEvent, CursorHookResponse } from "../core/types.js";
import {
  buildEventPayload,
  deferBestEffort,
  sendBestEffort,
} from "./shared.js";

export const DENY_SETTLE_MS = 75;

export interface HandlerDependencies {
  evaluate: (payload: OtlpPayload, config: PintaConfig) => Promise<GuardResult | null>;
  send: (payload: OtlpPayload, config: PintaConfig) => Promise<void>;
  defer: (payload: OtlpPayload, config: PintaConfig) => void;
  write: (response: CursorHookResponse) => void;
  settle: (milliseconds: number) => Promise<void>;
}

const defaults: HandlerDependencies = {
  evaluate: (payload, config) => config.site ? evaluateSiteGuard(payload, config.site) : evaluateGuard(payload),
  send: sendBestEffort,
  defer: deferBestEffort,
  write: writeResponse,
  settle: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

export function writeResponse(response: CursorHookResponse): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

function denyResponse(result: GuardResult): CursorHookResponse {
  const message = result.userMessage || result.reason || "Blocked by Pinta AI";
  return {
    permission: "deny",
    userMessage: message,
    agentMessage: message,
  };
}

export async function handlePreToolUse(
  event: CursorEvent,
  config: PintaConfig,
  dependencies: Partial<HandlerDependencies> = {},
): Promise<number> {
  const deps = { ...defaults, ...dependencies };
  const payload = buildEventPayload(event, config);
  const result = await deps.evaluate(payload, config);
  if (config.site) {
    // Core checks the endpoint synchronously when registering completion metrics.
    const previous = process.env.PINTA_GUARD_ENDPOINT;
    try {
      process.env.PINTA_GUARD_ENDPOINT = `http://127.0.0.1:${config.site.port}/guard/evaluate`;
      attachGuardDecision(payload, result);
    } finally {
      if (previous === undefined) delete process.env.PINTA_GUARD_ENDPOINT;
      else process.env.PINTA_GUARD_ENDPOINT = previous;
    }
  } else {
    attachGuardDecision(payload, result);
  }

  if (result?.decision === "DENY") {
    deps.write(denyResponse(result));
    try {
      deps.defer(payload, config);
    } catch {
      process.stderr.write("[pinta-cursor-cli] denied trace handling failed\n");
    }
    try {
      await deps.settle(DENY_SETTLE_MS);
    } catch {
      process.stderr.write("[pinta-cursor-cli] denial settling failed\n");
    }
    return 2;
  }

  deps.write({ permission: "allow" });
  if (config.site && !result) return 0;
  try {
    await deps.send(payload, config);
  } catch {
    process.stderr.write("[pinta-cursor-cli] trace handling failed\n");
  }
  return 0;
}
