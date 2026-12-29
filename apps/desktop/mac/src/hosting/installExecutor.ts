// host_install_bundle: the
// platform sends one of the owner's agents down the tunnel as a boot bundle;
// the owner says yes on this Mac, and azarisd stores it and starts the agent.
// Always asks: no "always allow" for putting an agent on a Mac.

import { ToolError, type ContentBlock } from "../access/protocol";
import type { ToolExecutor } from "../access/toolContext";
import { HostError } from "./hostClient";

export const HOST_INSTALL_TOOL = "host_install_bundle";

export interface InstallResult {
  rev: string;
  agent_id: string;
  name: string;
}

export function hostInstallExecutor(install: (bundle: Record<string, unknown>) => Promise<InstallResult>): ToolExecutor {
  return async (args, ctx): Promise<ContentBlock[]> => {
    const files = args.files;
    if (typeof args.image !== "string" || typeof args.boot !== "string" || typeof args.env !== "object" || args.env === null || !Array.isArray(files)) {
      throw new ToolError("invalid", "That isn't an agent this Mac can run.");
    }
    const name = ctx.agentName || "this agent";
    const outcome = await ctx.approve({
      action: `Run ${name} on this Mac`,
      summary: "It runs here in its own VM, alongside its cloud copy.",
      detail: `${args.image}\n${files.length} staged files`,
    });
    if (outcome === "deny") throw new ToolError("denied", "Declined on the Mac.");
    if (outcome === "timeout") throw new ToolError("timeout", "Nobody answered on the Mac.");
    try {
      const res = await install(args);
      return [{ type: "text", text: `${res.name || name} is running on this Mac.` }];
    } catch (err) {
      if (err instanceof HostError) {
        if (err.code === "forbidden") throw new ToolError("denied", "Only an administrator of this Mac can run agents on it.");
        if (err.code === "invalid") throw new ToolError("invalid", err.message);
        throw new ToolError("unsupported", err.message);
      }
      throw new ToolError("internal", "Couldn't start the agent on this Mac.");
    }
  };
}
