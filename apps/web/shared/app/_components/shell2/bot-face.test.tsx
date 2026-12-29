import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AGENT_COLORS } from "./agent-colors";
import { BotFace } from "./bot-face";

describe("Community avatar in the hosted shell", () => {
  it("keeps stored colors and lets the shell size the SVG", () => {
    const html = renderToStaticMarkup(<BotFace color="letter:emerald" className="size-7" />);
    for (const stop of AGENT_COLORS.emerald.bot) expect(html).toContain(stop);
    const svg = html.slice(0, html.indexOf(">"));
    expect(svg).toContain('class="block size-7"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).not.toMatch(/ (width|height|style)=/);
  });

  it("allows the waving hand outside the tile while an approval is waiting", () => {
    const html = renderToStaticMarkup(<BotFace working needsYou />);
    expect(html).toContain("overflow-visible");
    expect(html).toContain("bot-hand-wave");
    expect(html).not.toContain("bot-laptop");
  });
});
