"use client";

import { useEffect, useMemo, useState } from "react";

import { cn } from "@/lib/utils";

// Full emoji picker: the standard set, grouped by category,
// plus one field that does two jobs — type words to search ("rocket",
// "wrench", "question") or paste any glyph (the OS emoji palette, flags…)
// to pick it outright. The grid data is just strings, segmented into
// graphemes at module use so ZWJ sequences and keycaps stay whole; the
// keyword index (emojilib) loads on demand the first time the picker mounts
// so the app bundle doesn't carry it.

const CATEGORIES: { name: string; glyphs: string }[] = [
  {
    name: "Smileys",
    glyphs:
      "😀😃😄😁😆😅😂🤣🥲😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😝😜🤪🤨🧐🤓😎🥸🤩🥳😏😒😞😔😟😕🙁😣😖😫😩🥺😢😭😤😠😡🤬🤯😳🥵🥶😱😨😰😥😓🤗🤔🤭🤫🤥😶😐😑😬🙄😯😦😧😮😲🥱😴🤤😪😮‍💨😵😵‍💫🤐🥴🤢🤮🤧😷🤒🤕🤑🤠😈👿👹👺🤡💩👻💀👽👾🤖🎃😺😸😹😻😼😽🙀😿😾",
  },
  {
    name: "People",
    glyphs:
      "👋🤚🖐️✋🖖👌🤌🤏✌️🤞🤟🤘🤙👈👉👆👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏✍️💅🤳💪🦾🦿🦵🦶👂🦻👃🧠🫀🫁🦷👀👁️👅👄👶🧒👦👧🧑👨👩🧔👱🧓👴👵🙍🙎🙅🙆💁🙋🧏🙇🤦🤷👮🕵️💂🥷👷🤴👸👳👲🧕🤵👰🤰🤱👼🎅🤶🦸🦹🧙🧚🧛🧜🧝🧞🧟💆💇🚶🧍🧎🏃💃🕺🕴️👯🧖🧗🤺🏇⛷️🏂🏌️🏄🚣🏊⛹️🏋️🚴🚵🤸🤼🤽🤾🤹🧘🛀🛌👭👫👬💏💑👪🗣️👤👥🫂👣",
  },
  {
    name: "Animals & nature",
    glyphs:
      "🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐽🐸🐵🙈🙉🙊🐒🐔🐧🐦🐤🐣🐥🦆🦅🦉🦇🐺🐗🐴🦄🐝🪱🐛🦋🐌🐞🐜🪰🪲🦟🦗🕷️🕸️🦂🐢🐍🦎🦖🦕🐙🦑🦐🦞🦀🐡🐠🐟🐬🐳🐋🦈🐊🐅🐆🦓🦍🦧🐘🦛🦏🐪🐫🦒🦘🐃🐂🐄🐎🐖🐏🐑🦙🐐🦌🐕🐩🦮🐈🪶🐓🦃🦚🦜🦢🦩🕊️🐇🦝🦨🦡🦦🦥🐁🐀🐿️🦔🌵🎄🌲🌳🌴🪵🌱🌿☘️🍀🎍🪴🎋🍃🍂🍁🍄🐚🪨🌾💐🌷🌹🥀🌺🌸🌼🌻🌞🌝🌛🌜🌚🌕🌗🌙🌎🌍🌏🪐💫⭐🌟✨⚡☄️💥🔥🌪️🌈☀️🌤️⛅☁️🌧️⛈️🌩️🌨️❄️☃️⛄💨💧💦☔🌊🌫️",
  },
  {
    name: "Food & drink",
    glyphs:
      "🍏🍎🍐🍊🍋🍌🍉🍇🍓🫐🍈🍒🍑🥭🍍🥥🥝🍅🍆🥑🥦🥬🥒🌶️🫑🌽🥕🫒🧄🧅🥔🍠🥐🥯🍞🥖🥨🧀🥚🍳🧈🥞🧇🥓🥩🍗🍖🦴🌭🍔🍟🍕🫓🥪🥙🧆🌮🌯🥗🥘🫕🥫🍝🍜🍲🍛🍣🍱🥟🦪🍤🍙🍚🍘🍥🥠🥮🍢🍡🍧🍨🍦🥧🧁🍰🎂🍮🍭🍬🍫🍿🍩🍪🌰🥜🍯🥛🍼🫖☕🍵🧃🥤🧋🍶🍺🍻🥂🍷🥃🍸🍹🧉🍾🧊🥄🍴🍽️🥣🥡🥢🧂",
  },
  {
    name: "Activities",
    glyphs:
      "⚽🏀🏈⚾🥎🎾🏐🏉🥏🎱🪀🏓🏸🏒🏑🥍🏏🥅⛳🪁🏹🎣🤿🥊🥋🎽🛹🛼🛷⛸️🥌🎿🪂🏆🥇🥈🥉🏅🎖️🏵️🎗️🎫🎟️🎪🎭🩰🎨🎬🎤🎧🎼🎹🥁🪘🎷🎺🪗🎸🪕🎻🎲♟️🎯🎳🎮🎰🧩",
  },
  {
    name: "Travel & places",
    glyphs:
      "🚗🚕🚙🚌🚎🏎️🚓🚑🚒🚐🛻🚚🚛🚜🛴🚲🛵🏍️🛺🚨🚔🚡🚠🚃🚋🚝🚄🚅🚈🚂🚆🚇🚊🚉✈️🛫🛬🛩️💺🛰️🚀🛸🚁🛶⛵🚤🛥️🛳️⛴️🚢⚓⛽🚧🚦🚥🚏🗺️🗿🗽🗼🏰🏯🏟️🎡🎢🎠⛲⛱️🏖️🏝️🏜️🌋⛰️🏔️🗻🏕️⛺🛖🏠🏡🏘️🏗️🏭🏢🏬🏣🏥🏦🏨🏪🏫💒🏛️⛪🕌🕍🛕⛩️🛤️🛣️🌅🌄🌠🎇🎆🌇🌆🏙️🌃🌌🌉🌁",
  },
  {
    name: "Objects",
    glyphs:
      "⌚📱📲💻⌨️🖥️🖨️🖱️🕹️💽💾💿📀📼📷📸📹🎥📽️🎞️📞☎️📟📠📺📻🎙️🎚️🎛️🧭⏱️⏲️⏰🕰️⌛⏳📡🔋🪫🔌💡🔦🕯️🪔🧯🛢️💸💵💴💶💷🪙💰💳💎⚖️🪜🧰🪛🔧🔨⚒️🛠️⛏️🪚🔩⚙️🧱⛓️🧲💣🧨🪓🔪🗡️⚔️🛡️🏺🔮📿🧿💈⚗️🔭🔬🩹🩺💊💉🩸🧬🦠🧫🧪🌡️🧹🧺🧻🚽🚿🛁🧼🪥🪒🧽🪣🧴🛎️🔑🗝️🚪🪑🛋️🛏️🧸🪆🖼️🪞🪟🛍️🛒🎁🎈🎏🎀🪄🪅🎊🎉🪩🏮🎐✉️📩📨📧💌📥📤📦🏷️🪧📪📫📬📭📮📯📜📃📄📑🧾📊📈📉🗒️🗓️📆📅🗑️📇🗃️🗳️🗄️📋📁📂🗂️🗞️📰📓📔📒📕📗📘📙📚📖🔖🧷🔗📎🖇️📐📏🧮📌📍✂️🖊️🖋️✒️🖌️🖍️📝✏️🔍🔎🔏🔐🔒🔓",
  },
  {
    name: "Symbols",
    glyphs:
      "❤️🧡💛💚💙💜🖤🤍🤎💔❤️‍🔥❤️‍🩹💕💞💓💗💖💘💝💟☮️✝️☪️🕉️☸️✡️☯️⛎♈♉♊♋♌♍♎♏♐♑♒♓⚛️✅❌➕➖➗✖️💯🔞📵🚭❗❕❓❔‼️⁉️🔅🔆⚠️🚸🔱⚜️🔰♻️💹❇️✳️🌐💠Ⓜ️🌀💤🏧🚾♿🅿️🚹🚺🚼⚧️🚮🎦📶ℹ️🆖🆗🆙🆒🆕🆓0️⃣1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣8️⃣9️⃣🔟",
  },
];

/** Split a string into user-perceived characters, keeping ZWJ sequences,
 * variation selectors, and keycaps whole. */
export function splitGraphemes(s: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(s), (x) => x.segment);
  }
  // Code-point fallback for very old engines — good enough for the blocks
  // above that avoid multi-codepoint sequences.
  return Array.from(s);
}

function isEmoji(grapheme: string): boolean {
  try {
    return /\p{Extended_Pictographic}|\p{Emoji_Presentation}|[\u{1F1E6}-\u{1F1FF}]|️⃣/u.test(
      grapheme,
    );
  } catch {
    return grapheme.trim().length > 0;
  }
}

export function EmojiPicker({
  selected,
  onPick,
  className,
}: {
  selected?: string;
  onPick: (emoji: string) => void;
  /** Overrides the default popover footprint (w-72, max-h-80). */
  className?: string;
}) {
  const categories = useMemo(
    () =>
      CATEGORIES.map((c) => ({
        name: c.name,
        // Dedupe defensively so hand-maintained blocks can never produce
        // duplicate React keys within a grid.
        list: Array.from(new Set(splitGraphemes(c.glyphs))).filter(
          (g) => g.trim() !== "",
        ),
      })),
    [],
  );
  const [query, setQuery] = useState("");
  const keywords = useEmojiKeywords();

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const terms = q.split(/\s+/).filter(Boolean);
    const out: string[] = [];
    for (const cat of categories) {
      const catName = cat.name.toLowerCase();
      for (const e of cat.list) {
        const words = keywords?.[e] ?? [];
        const hay = words.map((w) => w.replace(/_/g, " ")).join(" ") + " " + catName;
        if (terms.every((t) => hay.includes(t))) out.push(e);
        if (out.length >= 120) return out;
      }
    }
    return out;
  }, [query, categories, keywords]);

  const grid = (list: string[]) => (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-0.5">
      {list.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => onPick(e)}
          title={keywords?.[e]?.[0]?.replace(/_/g, " ")}
          className={cn(
            "flex aspect-square w-full items-center justify-center rounded-md text-[22px] transition-colors hover:bg-muted/50",
            selected === e && "bg-primary/10",
          )}
        >
          {e}
        </button>
      ))}
    </div>
  );

  return (
    <div className={cn("flex max-h-80 w-72 flex-col", className)}>
      <div className="p-1.5 pb-1">
        <input
          value={query}
          placeholder="Search, or paste any emoji…"
          aria-label="Search emoji"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          onChange={(e) => {
            // A pasted glyph is picked outright, which makes the OS emoji
            // palette (Ctrl+Cmd+Space) a one-tap picker for everything the
            // grid doesn't carry. Anything else is a search.
            const graphemes = splitGraphemes(e.target.value.trim());
            const last = graphemes[graphemes.length - 1];
            if (last && isEmoji(last)) {
              onPick(last);
              setQuery("");
              return;
            }
            setQuery(e.target.value);
          }}
          className="h-8 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
        {results ? (
          results.length > 0 ? (
            <div className="pt-1">{grid(results)}</div>
          ) : (
            <p className="px-1 py-6 text-center text-[12px] text-muted-foreground">
              {keywords
                ? `No emoji match “${query.trim()}”.`
                : "Loading emoji names…"}
            </p>
          )
        ) : (
          categories.map((cat) => (
            <div key={cat.name}>
              <div className="px-1 pb-0.5 pt-2 text-[10px] font-medium uppercase tracking-[0.15em] text-muted-foreground/60">
                {cat.name}
              </div>
              {grid(cat.list)}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

type EmojiKeywords = Record<string, string[]>;
let keywordsCache: EmojiKeywords | null = null;

/** The emoji → keywords index, fetched once per page and shared by every
 * picker. Null until it lands (a beat on first open, instant after). */
function useEmojiKeywords(): EmojiKeywords | null {
  const [map, setMap] = useState<EmojiKeywords | null>(keywordsCache);
  useEffect(() => {
    if (keywordsCache) return;
    let cancelled = false;
    void import("emojilib").then((m) => {
      keywordsCache = (m.default ?? m) as EmojiKeywords;
      if (!cancelled) setMap(keywordsCache);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return map;
}
