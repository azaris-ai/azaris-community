// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { Markdown } from "./markdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("never fetches a picture by itself, links a local path or runs HTML", () => {
  const html = renderToStaticMarkup(
    <Markdown>{'**Hello** [local](/api/chat) ![here](/opt/a.png) ![there](https://example.org/a.png?q=secret) <img src="//example.org">\n\nReplace <your-name>.\n\n<div onclick="x()">Box</div>'}</Markdown>,
  );
  expect(html).toMatch(/<strong[^>]*>Hello/);
  expect(html).not.toMatch(/<img|<div onclick|href=/);
  for (const words of ["Replace &lt;your-name&gt;", "&lt;img src=", "&lt;div onclick="]) expect(html).toContain(words);
});

it("links mail and the web, and leaves an action to its button", () => {
  const text = "[Mail](mailto:a@example.org) [Site](https://example.org) [Review](/app/review)";
  const html = renderToStaticMarkup(<Markdown actionsBelow>{text}</Markdown>);
  expect(html).toContain('href="mailto:a@example.org"');
  expect(html).toContain('href="https://example.org" target="_blank"');
  expect(html).toContain("Review");
  expect(html).not.toContain("/app/review");
  expect(renderToStaticMarkup(<Markdown>{text}</Markdown>)).toContain("/app/review");
});

it("jumps from a footnote to its note and back, inside the same reply", () => {
  const box = document.body.appendChild(document.createElement("div")), root = createRoot(box);
  const went: Element[] = [];
  Element.prototype.scrollIntoView = function () { went.push(this); };
  act(() => root.render(<>{[1, 2].map((i) => <Markdown key={i}>{"Cheapest[^1].\n\n[^1]: The April list."}</Markdown>)}</>));
  const second = box.children[1], [number, back] = second.querySelectorAll("a");
  act(() => { number.click(); back.click(); });
  expect(went.map((el) => el.tagName)).toEqual(["LI", "A"]);
  expect(went.every((el) => second.contains(el))).toBe(true);
  act(() => root.unmount());
});
