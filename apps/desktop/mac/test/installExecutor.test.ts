import { describe, expect, it } from "vitest";
import { summarizeArgs } from "../src/access/dispatcher";
import { HostError } from "../src/hosting/hostClient";
import { hostInstallExecutor } from "../src/hosting/installExecutor";
import type { ToolApprovalOutcome, ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

const bundle = {
  image: "nousresearch/hermes-agent@sha256:9469b3e78b9545b6d576eb8887a95352e9a0ea83730eaf31431cf862ca1010e1",
  api_port: 8642,
  home_mount: "/opt/data",
  env: { API_SERVER_KEY: "secret-runtime-key", OPENROUTER_API_KEY: "sk-or-secret" },
  files: [{ path: "/tmp/azaris/hermes/SOUL.md", content: "IyBzb3Vs" }],
  boot: "echo boot",
};

function ctx(answer: ToolApprovalOutcome, asked: ToolApprovalRequest[] = []): ToolContext {
  return {
    agentId: "a1",
    agentName: "Office agent",
    signal: new AbortController().signal,
    approve: async (req) => {
      asked.push(req);
      return answer;
    },
  };
}

describe("host_install_bundle", () => {
  it("asks on the Mac every time, then hands the bundle to azarisd", async () => {
    const sent: unknown[] = [];
    const asked: ToolApprovalRequest[] = [];
    const exec = hostInstallExecutor(async (b) => {
      sent.push(b);
      return { rev: "abc", agent_id: "a1", name: "Office agent" };
    });
    await expect(exec(bundle, ctx("allow", asked))).resolves.toEqual([{ type: "text", text: "Office agent is running on this Mac." }]);
    expect(sent).toEqual([bundle]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.action).toBe("Run Office agent on this Mac");
    expect(asked[0]!.always).toBeUndefined();
    expect(asked[0]!.detail).not.toContain("secret");
  });

  it("does nothing when declined or unanswered, and refuses a malformed bundle", async () => {
    const exec = hostInstallExecutor(async () => {
      throw new Error("must not install");
    });
    await expect(exec(bundle, ctx("deny"))).rejects.toMatchObject({ code: "denied" });
    await expect(exec(bundle, ctx("timeout"))).rejects.toMatchObject({ code: "timeout" });
    await expect(exec({ image: 1 }, ctx("allow"))).rejects.toMatchObject({ code: "invalid" });
  });

  it("maps daemon refusals", async () => {
    const forbidden = hostInstallExecutor(async () => {
      throw new HostError("forbidden", "x");
    });
    await expect(forbidden(bundle, ctx("allow"))).rejects.toMatchObject({ code: "denied" });
    const down = hostInstallExecutor(async () => {
      throw new HostError("unavailable", "Azaris daemon isn't running.");
    });
    await expect(down(bundle, ctx("allow"))).rejects.toMatchObject({ code: "unsupported", message: "Azaris daemon isn't running." });
  });

  it("never writes the agent's keys or files into the activity log", () => {
    const line = summarizeArgs(bundle);
    expect(line).not.toContain("secret");
    expect(line).not.toContain("IyBzb3Vs");
    expect(line).toContain("env=<2 keys>");
    expect(line).toContain("files=<1>");
  });
});
