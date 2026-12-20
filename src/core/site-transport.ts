import { request, type IncomingMessage } from "node:http";
import {
  GUARD_BUDGET_HEADER,
  GUARD_HOLD_PROTOCOL,
  GUARD_HOLD_REASONS,
  GUARD_STATUS_REFUSED,
  MAX_POST_BYTES,
  type GuardResult,
  type OtlpPayload,
} from "@pinta-ai/core";
import { verifyRelay, type SiteRelay } from "./site.js";
import { ADAPTER_VERSION } from "./version.js";

const GUARD_PATH = "/guard/evaluate?guard_copy=original";
const TRACE_PATH = "/v1/traces";

export function warnSite(reason: string): void {
  process.stderr.write(`[pinta-cursor-cli] ${reason}; no local retry\n`);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Core's disk and memory transports both retry and its fetch clients follow
// redirects. Use a direct, single-request connection for both original copies.
async function post(site: SiteRelay, route: typeof GUARD_PATH | typeof TRACE_PATH, body: string) {
  verifyRelay(site);
  const guard = route === GUARD_PATH;
  const timeout = guard ? 10_000 : 5_000;
  const signal = AbortSignal.timeout(timeout);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: site.port, path: route, method: "POST", agent: false,
      signal,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        "x-pinta-relay-token": site.token,
        "x-pinta-site-epoch": site.epoch,
        "user-agent": `pinta-cursor-cli/${ADAPTER_VERSION}`,
        ...(guard && { "x-pinta-agent-type": "cursor", [GUARD_BUDGET_HEADER]: String(timeout) }),
      },
    }, resolve);
    req.once("error", reject);
    req.end(body);
  });
  const status = response.statusCode;
  if (status !== 200 && (guard || status !== 503)) {
    response.destroy();
    return { status, result: null };
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > 64 * 1024) throw new Error("Manager response too large");
      chunks.push(chunk);
    }
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    return { status, result: record(result) ? result : null };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}

function assessmentOf(value: unknown): GuardResult["assessment"] {
  if (!record(value) || value.protocol !== GUARD_HOLD_PROTOCOL) return;
  const protocol = value.protocol;
  if (value.status === "assessed" && value.reason === undefined) return { protocol, status: "assessed" };
  const reason = GUARD_HOLD_REASONS.find(item => item === value.reason);
  if (value.status === "unavailable" && reason) return { protocol, status: "unavailable", reason };
}

export async function evaluateSiteGuard(payload: OtlpPayload, site: SiteRelay): Promise<GuardResult | null> {
  const start = Date.now();
  const failOpen = (failOpenReason: "refused" | "timeout" | "error"): GuardResult => {
    warnSite("Manager inspection unavailable");
    const elapsed = Date.now() - start;
    return { decision: "ALLOW", durationMs: elapsed, clientRttMs: elapsed, failOpenReason, reason: null, userMessage: null };
  };
  try {
    const { status, result } = await post(site, GUARD_PATH, JSON.stringify(payload));
    if (status === 401 || status === 409 || (status && status >= 300 && status < 400)) {
      warnSite("Manager connection not confirmed; failed open");
      return null;
    }
    if (status === GUARD_STATUS_REFUSED) return failOpen("refused");
    if (status !== 200 || !result) return failOpen("error");
    const { decision, durationMs, evaluationId } = result;
    if (decision !== "ALLOW" && decision !== "DENY" && decision !== "REVIEW") return failOpen("error");
    if (durationMs !== undefined && (typeof durationMs !== "number" || !Number.isFinite(durationMs))) return failOpen("error");
    const failOpenReason = decision === "ALLOW" ? result.failOpenReason : undefined;
    if (failOpenReason != null && failOpenReason !== "error" &&
        failOpenReason !== "timeout" && failOpenReason !== "refused") return failOpen("error");
    const clientRttMs = Date.now() - start;
    const assessment = assessmentOf(result.assessment);
    return {
      decision,
      reason: typeof result.reason === "string" ? result.reason : null,
      userMessage: typeof result.userMessage === "string" ? result.userMessage : null,
      durationMs: durationMs ?? clientRttMs,
      clientRttMs,
      ...(failOpenReason && { failOpenReason }),
      ...(typeof evaluationId === "string" && evaluationId && { evaluationId }),
      ...(assessment && { assessment }),
      ...(decision === "DENY" && result.stored === true && { stored: true }),
    };
  } catch (error) {
    return failOpen(error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "error");
  }
}

export async function sendSiteTrace(payload: OtlpPayload, site: SiteRelay): Promise<void> {
  try {
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_POST_BYTES) return warnSite("Trace exceeds size limit");
    const { status, result } = await post(site, TRACE_PATH, body);
    if (status === 503 && result?.error === "site trace queue storage unconfirmed") {
      return warnSite("Manager admission unconfirmed (503)");
    }
    if (status !== 200) return warnSite(`Manager returned ${status ?? "no status"}`);
    const partial = result?.partialSuccess;
    if (!result || Object.keys(result).length !== 1 || !record(partial) ||
        Object.keys(partial).some(k => k !== "errorMessage" && k !== "rejectedSpans")) {
      return warnSite("Manager admission unconfirmed");
    }
    const { errorMessage, rejectedSpans = 0 } = partial;
    const count = typeof rejectedSpans === "string" && /^\d+$/.test(rejectedSpans) ? Number(rejectedSpans) : rejectedSpans;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
        (errorMessage !== undefined && typeof errorMessage !== "string")) return warnSite("Manager admission unconfirmed");
    if (count > 0 || errorMessage) warnSite("Manager reported rejected spans");
  } catch {
    warnSite("Manager admission unconfirmed");
  }
}
