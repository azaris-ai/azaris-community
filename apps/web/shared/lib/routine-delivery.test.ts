import { describe, expect, it } from "vitest";

import { deliveryLabel } from "./queries/routines";
import type { CronJob, RoutineDelivery } from "@/lib/types";

const job: CronJob = {
  id: "a1", name: "Brief", prompt: "Brief me.", schedule: { kind: "cron", expr: "0 8 * * *" }, enabled: true, state: "scheduled",
  deliver: "origin", origin: { platform: "slack", chat_name: "#general" },
};
const to = (azaris: boolean, external: string): RoutineDelivery => ({ job_id: "a1", azaris, external });

describe("deliveryLabel", () => {
  it("names Updates and the channel, connected or not", () => {
    expect(deliveryLabel(to(true, ""), job)).toBe("Updates");
    expect(deliveryLabel(to(true, "matrix"), job, [{ id: "matrix", name: "Matrix home" }])).toBe("Updates + Matrix home");
    expect(deliveryLabel(to(false, "slack"), job)).toBe("Slack");
    expect(deliveryLabel(to(false, "discord"), job)).toBe("Discord");
    expect(deliveryLabel(to(false, ""), job)).toBe("nowhere (silent)");
  });

  it("says where a routine that the runtime delivers was created", () => {
    expect(deliveryLabel(to(true, "native"), job)).toBe("Updates + slack · #general (where it was created)");
    expect(deliveryLabel(undefined, job)).toBe("slack · #general");
  });
});
