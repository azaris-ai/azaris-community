import { expect, it } from "vitest";
import { matchApproval, matchOption, normalizeSpoken, optionSpoken } from "./voice-answers";

it("approves only on a clear leading yes", () => {
  for (const said of ["Yes", "yes, go ahead", "Yeah do it", "Approved.", "ok", "sure thing", "go ahead"]) {
    expect(matchApproval(said)).toBe("approve");
  }
});

it("declines on a clear leading no", () => {
  for (const said of ["No", "no, cancel it", "Nope.", "cancel", "don't do that", "stop", "hold off for now"]) {
    expect(matchApproval(said)).toBe("decline");
  }
});

it("never approves something ambiguous — the agent is paused before a real action", () => {
  for (const said of [
    "yes but no",                       // both intents
    "no, actually yes",                 // both intents
    "I was wondering whether you should go ahead", // intent buried mid-sentence
    "what does that command do",        // a question, not an answer
    "read it back to me first",
    "",
  ]) {
    expect(matchApproval(said)).toBeNull();
  }
});

it("does not read an intent out of a longer word", () => {
  // "nope" is a decline; "nopeless" is not a word we should split.
  expect(matchApproval("notation")).toBeNull();
  expect(matchApproval("yesterday we discussed it")).toBeNull();
});

it("matches one spoken option and refuses an ambiguous one", () => {
  const options = ["Send the email", "Save as draft", "Cancel"];
  expect(matchOption("cancel", options)).toBe(2);
  expect(matchOption("Save as draft", options)).toBe(1);
  expect(matchOption("let's send the email", options)).toBe(0);
  expect(matchOption("either send the email or cancel", options)).toBeNull();
  expect(matchOption("do something else", options)).toBeNull();
  expect(matchOption("", options)).toBeNull();
});

it("normalizes punctuation and case", () => {
  expect(normalizeSpoken("Yes, go ahead!")).toBe("yes go ahead");
});

it("takes the leading words of a longer option label", () => {
  // The agent offers "Yes, recommend it" and somebody says "Yes."
  const options = ["Yes, recommend it", "No"];
  expect(matchOption("Yes.", options)).toBe(0);
  expect(matchOption("No.", options)).toBe(1);
  expect(matchOption("Yes", ["Yes, recommend it", "Yes, but later"])).toBeNull();
  expect(matchOption("tell me more first", options)).toBeNull();
});

it("drops an option's annotation for both matching and speaking", () => {
  expect(optionSpoken("Yes (Recommended)")).toBe("Yes");
  expect(optionSpoken("No — skip it")).toBe("No");
  expect(optionSpoken("Save as draft")).toBe("Save as draft");
  // Nothing left after stripping: keep the original rather than an empty label.
  expect(optionSpoken("(Recommended)")).toBe("(Recommended)");
  expect(matchOption("Yes.", ["Yes (Recommended)", "No"])).toBe(0);
});

it("answers approvals in the agent's Speak language, failing closed", () => {
  const cases: [string, string, ReturnType<typeof matchApproval>][] = [
    ["es", "Sí, adelante.", "approve"],
    ["es", "Claro que no", null],
    ["es", "No, espera.", "decline"],
    ["es", "Si puedes, mándalo mañana", null], // "si" is "if", not "sí"
    ["fr", "Oui, vas-y.", "approve"],
    ["fr", "D'accord", "approve"],
    ["fr", "Pas d'accord", null],
    ["fr", "Non merci", "decline"],
    ["de", "Ja, mach das.", "approve"],
    ["de", "Sicher nicht", null],
    ["de", "Nein, abbrechen", "decline"],
    ["hi", "हाँ, कर दो", "approve"],
    ["hi", "जी नहीं", "decline"],
    ["hi", "नहीं, रहने दो", "decline"],
    ["hi", "haan theek hai", "approve"],
    ["hi", "okay send it", "approve"], // English always counts
    ["ru", "Да, отправляй", "approve"],
    ["ru", "Не согласен", null],
    ["ru", "Нет.", "decline"],
    ["pt", "Sim, pode mandar", "approve"],
    ["pt", "Pode esperar", "decline"],
    ["pt", "Não", "decline"],
    ["ja", "はい、お願いします。", "approve"],
    ["ja", "はいお願いします", "approve"],
    ["ja", "はい、やめてください", null],
    ["ja", "いいえ", "decline"],
    ["ja", "それはやめてほしい", null], // intent must lead
    ["it", "Sì, va bene", "approve"],
    ["it", "Non va bene", null],
    ["it", "No, aspetta", "decline"],
    ["nl", "Ja, doe maar", "approve"],
    ["nl", "Niet goed", null],
    ["nl", "Nee", "decline"],
    ["en", "Sí", null], // another language's yes is not an English agent's yes
    ["pt-BR", "Sim", "approve"],
    ["xx", "Yes", "approve"], // unknown falls back to English
  ];
  for (const [language, said, want] of cases) {
    expect(matchApproval(said, language), `${language}: ${said}`).toBe(want);
  }
});

it("keeps Hindi vowel signs when normalising", () => {
  expect(normalizeSpoken("नहीं, रहने दो!")).toBe("नहीं रहने दो");
});

it("matches options in other scripts", () => {
  expect(matchOption("ईमेल भेजो", ["ईमेल भेजो", "बाद में"], "hi")).toBe(0);
  expect(matchOption("मुझे लगता है बाद में", ["ईमेल भेजो", "बाद में"], "hi")).toBe(1);
  expect(matchOption("メールを送信でお願いします", ["メールを送信", "後で"], "ja")).toBe(0);
  expect(matchOption("メールを送信か後で", ["メールを送信", "後で"], "ja")).toBeNull();
});
