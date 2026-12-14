"use client";

import { useEffect } from "react";

import { usePreferences } from "@/lib/stores/preferences";
import { READING_FONTS } from "@/lib/theme";

/** Mirrors preference state onto <html> attributes and CSS custom properties. */
export function ThemeSync() {
  const p = usePreferences();

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = p.theme;
    // Tints are designed for the light canvas; dark mode keeps true black.
    root.dataset.overlay = p.theme === "dark" ? "none" : p.overlay;
    root.style.setProperty("--reader-font", READING_FONTS[p.font].stack);
    root.style.setProperty("--reader-size", `${p.fontSizePx}px`);
    root.style.setProperty("--reader-leading", String(p.lineHeight));
    root.style.setProperty("--reader-tracking", `${p.trackingEm}em`);
    root.style.setProperty("--reader-word-spacing", `${p.wordSpacingEm}em`);
    root.style.setProperty("--reader-measure", `${p.measureCh}ch`);
  }, [p]);

  return null;
}
