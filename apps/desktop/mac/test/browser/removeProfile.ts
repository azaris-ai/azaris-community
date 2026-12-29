import { rm } from "node:fs/promises";

/**
 * Deletes a real Chrome's profile once Chrome lets go of it. `stop()` asks
 * Chrome to quit without waiting, and on a slow machine it goes on writing its
 * profile for seconds. Still throws if it never quits: that Chrome was leaked.
 */
export async function removeProfile(dir: string, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await rm(dir, { recursive: true, force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code !== "ENOTEMPTY" && code !== "EBUSY") || Date.now() > end) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
