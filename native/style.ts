// localization-runtime:attached
import { localizedFont as __l10nFont, setLocalizedStyles as __l10nStyles } from "./l10n/font.ts";
// The look of the menus and HUD: the browser build's style sheet, rewritten
// class-based in tools/ui-style.css and converted once with `starhermit css`
// into assets/ui-style.json (`npm run css`), registered at start with the
// theme the runtime's own widgets (checkboxes, scroll bars) fall back to.
import { files } from "starhermit:engine";
import * as ui from "starhermit:ui";

export const COLORS = {
  ink: "#f0ece4", dim: "#b6b0a6", bg: "#14101e", panel: "#181424eb", line: "#3a3450",
  accent: "#ffd9a0", accent2: "#9fc8ff", danger: "#e86a5a", focus: "#fff2cc", hover: "#2a2440",
};

export function initStyles(): void {
  const css = files.readJson("assets/ui-style.json") as unknown as ui.CssStyles;
  ui.setTheme({
    fontSize: 16, smallSize: 13.6, headingSize: 24, padding: 8, spacing: 8, radius: 12,
    text: COLORS.ink, muted: COLORS.dim, panel: "#181424", control: "#181424", hovered: COLORS.hover,
    pressed: COLORS.hover, field: "#1f1a2e", accent: COLORS.accent, focus: COLORS.focus, outline: COLORS.line,
  });
  ui.setTokens(css.tokens);
  ui.setAnimations(css.animations);
  __l10nStyles({
    ...css.styles,
    // Text-style symbols from the engine's emoji font, the same glyph everywhere (`starhermit css` drops this family).
    ".stars": { text: { color: "$accent", font: __l10nFont("StarHermit Emoji") } },
    ".btn-primary-text": { text: { color: "#241c10", weight: "600" } },
    ".btn-hint-active": {
      background: "#1c3630", border: { width: 2, color: "#9fffd0" },
      text: { color: "#9fffd0", weight: "600" },
    },
    ".kbd-primary": {
      text: { color: "#241c10", size: 11.2, weight: "600" }, background: "#241c1028",
      padding: { top: 2, end: 6, bottom: 2, start: 6 }, radius: 4,
    },
    ".caption-perfect": {
      background: "#241c10eb", border: { width: 1, color: "$accent" }, radius: 999,
      padding: { top: 5, end: 14, bottom: 5, start: 14 }, text: { color: "$accent", size: 15.5, weight: "700" },
    },
    ".callout-perfect": {
      background: "#241c10e6", border: { width: 1, color: "$accent" }, radius: 999,
      padding: { top: 6, end: 16, bottom: 6, start: 16 }, text: { color: "$accent", size: 17, weight: "700" },
    },
    ".callout-trim": {
      background: "#181424cc", border: { width: 1, color: "$line" }, radius: 999,
      padding: { top: 4, end: 13, bottom: 4, start: 13 }, text: { color: "$ink", size: 14, weight: "600" },
    },
    ".callout-miss": {
      background: "#2a1214e6", border: { width: 1, color: "$danger" }, radius: 999,
      padding: { top: 6, end: 16, bottom: 6, start: 16 }, text: { color: "$danger", size: 15.5, weight: "700" },
    },
    label: { text: { color: "$ink" } },
    paragraph: { text: { color: "$ink" } },
    checkbox: {
      text: { color: "$ink" }, minHeight: 36,
      parts: { box: { background: "#1f1a2e", border: { width: 1, color: "$line" }, radius: 4 }, mark: { background: "$accent" } },
    },
    scrollArea: { parts: { bar: { background: "$line", radius: 4 } } },
  });
}
