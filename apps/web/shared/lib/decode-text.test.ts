import { expect, it } from "vitest";
import { decodeText } from "./decode-text";

const bytes = (text: string) => [...text].map((c) => c.charCodeAt(0));

it("reads the encodings text files come in", () => {
  const utf16 = [0xff, 0xfe, ...bytes("J\0\xfc\0r\0g\0e\0n\0 \0\xac\x20")];
  for (const data of [bytes("J\xfcrgen \x80"), utf16, [...new TextEncoder().encode("Jürgen €")]])
    expect(decodeText(new Uint8Array(data).buffer)).toBe("Jürgen €");
});
