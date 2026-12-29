import { expect, it } from "vitest";

import { parseWords } from "./speak-choices";

it("saves each word once, without the empty lines", () => {
  expect(parseWords(["Acme  Corp ", "", "Lucius", "acme corp", " "])).toEqual(["Acme Corp", "Lucius"]);
});
