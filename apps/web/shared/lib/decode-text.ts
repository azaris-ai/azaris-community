/** Text files come as UTF-8, UTF-16 or the usual Windows encoding. */
export function decodeText(data: ArrayBuffer): string {
  const [a, b] = new Uint8Array(data);
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}
