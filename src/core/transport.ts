import { DiskTransport } from "@pinta-ai/core";
import type { HostedConfig } from "./config.js";

export class Transport extends DiskTransport {
  constructor(config: HostedConfig) {
    super({ pluginData: config.pluginData, logPrefix: "pinta-cursor-cli" });
  }
}
