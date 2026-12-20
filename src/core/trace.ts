import { TraceManager as CoreTraceManager } from "@pinta-ai/core";
import type { HostedConfig } from "./config.js";

export class TraceManager extends CoreTraceManager {
  constructor(config: HostedConfig) {
    super(config.tracePath);
  }
}
