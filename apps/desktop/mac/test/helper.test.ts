import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { helperFailure, parseHelperOutput } from "../src/executors/helper";
import { ToolError } from "../src/access/protocol";

describe("parseHelperOutput", () => {
  it("returns the last line's object", () => {
    expect(parseHelperOutput('noise\n{"ok":true,"x":1}\n')).toEqual({ ok: true, x: 1 });
  });

  it("turns ok:false into a ToolError with its code", () => {
    const err = (() => {
      try {
        parseHelperOutput('{"ok":false,"code":"not_found","message":"no app"}');
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(ToolError);
    expect(err).toMatchObject({ code: "not_found", message: "no app" });
    expect(() => parseHelperOutput('{"ok":false,"code":"weird","message":"m"}')).toThrow(expect.objectContaining({ code: "internal" }));
    expect(() => parseHelperOutput("not json")).toThrow(ToolError);
    expect(() => parseHelperOutput("[1]")).toThrow(ToolError);
  });
});

describe("helperFailure", () => {
  const abort = "2026-11-13 azaris-helper[123:456] *** Terminating app due to uncaught exception 'CNPropertyNotFetchedException', reason: 'A property was not requested when contact was fetched.'\n*** First throw call stack:\n(0x1 0x2)";

  it("names a crash and its exception without echoing argv", () => {
    const e = helperFailure("messages-target", { signal: "SIGABRT", killed: false, code: null }, abort);
    expect(e).toMatchObject({ code: "internal" });
    expect(e.message).toContain("crashed (SIGABRT) running messages-target");
    expect(e.message).toContain("CNPropertyNotFetchedException");
    expect(e.message).not.toContain("{");
  });

  it("maps a timeout kill to a timeout error", () => {
    expect(helperFailure("apps-list", { signal: "SIGTERM", killed: true }, "")).toMatchObject({ code: "timeout" });
  });

  it("falls back to the exit code and last stderr line", () => {
    expect(helperFailure("x", { code: 2 }, "a\nlast line\n").message).toBe("Azaris's helper failed (exit 2) running x: last line");
    expect(helperFailure("x", { code: 1 }, "").message).toBe("Azaris's helper failed (exit 1) running x.");
  });
});

// A page's outer element belongs to com.apple.WebKit.WebContent, not the app
// showing it: reported as is, it reads as a panel over that app (screen.ts).
describe("helper focused app", () => {
  it("is the app whose window shows the page, not WebKit's own process", () => {
    const main = readFileSync(path.join(__dirname, "../native/azaris-helper/main.swift"), "utf8");
    const body = (name: string) => main.slice(main.indexOf(`func ${name}(`)).split("\n}\n")[0]!;
    expect(body("focusedApp")).toContain("return appShowing(");
    expect(body("appShowing")).toMatch(/hasPrefix\("com\.apple\.WebKit\."\)[\s\S]*kAXWindowAttribute[\s\S]*NSRunningApplication\(processIdentifier: host\)/);
  });
});

// Contacts can read phoneNumbers/emailAddresses while filtering a phone/email predicate; an unfetched
// key raises an NSException Swift can't catch and the helper aborts. Every predicate fetch must use them.
describe("helper Contacts fetch keys", () => {
  const dir = path.join(__dirname, "../native/azaris-helper");
  const apps = readFileSync(path.join(dir, "apps.swift"), "utf8");
  const messages = readFileSync(path.join(dir, "messages.swift"), "utf8");

  it("contactMatchKeys carries the phone and email keys", () => {
    const decl = apps.match(/let contactMatchKeys: \[CNKeyDescriptor\] = \[([^\]]*)\]/)?.[1] ?? "";
    expect(decl).toContain("CNContactPhoneNumbersKey");
    expect(decl).toContain("CNContactEmailAddressesKey");
  });

  it("every unifiedContacts fetch builds on contactMatchKeys", () => {
    expect(messages).toContain("keysToFetch: contactMatchKeys");
    expect(apps).toMatch(/let keys: \[CNKeyDescriptor\] = contactMatchKeys \+/);
    const fetches = (apps + messages).match(/unifiedContacts\(matching:[^)]*keysToFetch: (\w+)/g) ?? [];
    expect(fetches.length).toBe(2);
  });
});
