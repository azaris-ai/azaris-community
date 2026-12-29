/** A byte count as df and the volume sizes say it: "15.1 GB", "640 MB". */
export function formatStorage(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  // Rounded before the unit is picked, so nothing reads "1024 MB".
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const mb = Math.round(bytes / 2 ** 20);
  if (mb < 1024) return `${mb} MB`;
  // One decimal below 100 GB ("15.1 of 16 GB" is the difference that
  // matters on a 16 GB disk), none when it is a whole number.
  const gb = bytes / 2 ** 30;
  return `${gb < 100 ? String(Number(gb.toFixed(1))) : Math.round(gb)} GB`;
}

/** Used share of the disk, 0–100, or null without both numbers. */
export function usedPercent(used: number | null | undefined, total: number | null | undefined): number | null {
  if (!used || !total || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}
