/** Build of the offline app: `npm run build:offline` → offline/dist (any static host). */

import { createHash } from "node:crypto";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = import.meta.dirname;
const at = (...p: string[]) => join(here, ...p);

/** Copies files that PDF.js and Excalidraw load by address, then lists everything for the service worker. */
function offlineFiles(): Plugin {
  return {
    name: "offline-files",
    apply: "build",
    writeBundle: {
      sequential: true,
      order: "post",
      handler() {
        const out = at("dist");
        for (const d of ["cmaps", "standard_fonts", "wasm"]) cpSync(at("../node_modules/pdfjs-dist", d), join(out, "pdfjs", d), { recursive: true });
        // Xiaolai (Chinese handwriting, 13 MB) is left out; those characters use a system font.
        cpSync(at("../node_modules/@excalidraw/excalidraw/dist/prod/fonts"), join(out, "excalidraw/fonts"), {
          recursive: true,
          filter: (f) => !f.includes("Xiaolai"),
        });
        const paths = readdirSync(out, { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile() && !["sw.js", "CNAME", ".nojekyll"].includes(f.name))
          .map((f) => relative(out, join(f.parentPath, f.name)).replaceAll("\\", "/"))
          .sort();
        const files = Object.fromEntries(paths.map((p) => [p, createHash("sha256").update(readFileSync(join(out, p))).digest("hex").slice(0, 16)]));
        // The page, its scripts and styles; Excalidraw's many translations and diagrams can wait.
        const html = readFileSync(join(out, "index.html"), "utf8");
        const shell = paths.filter((p) => p === "index.html" || p === "manifest.webmanifest" || html.includes(p) || /pdf\.(worker\.)?min/.test(p));
        const sw = readFileSync(at("sw.js"), "utf8").replace("__FILES__", JSON.stringify(files)).replace("__SHELL__", JSON.stringify(shell));
        writeFileSync(join(out, "sw.js"), sw);
        writeFileSync(join(out, ".nojekyll"), "");
      },
    },
  };
}

/**
 * OAuth client of the published app ("Web application" in Google Cloud). It is public by design:
 * Google only sends sign-ins back to the addresses registered for it. Empty = no Drive buttons.
 */
const GOOGLE_CLIENT_ID = "";

export default defineConfig({
  root: here,
  base: "./",
  plugins: [react(), tailwindcss(), offlineFiles()],
  define: {
    "process.env.NEXT_PUBLIC_OFFLINE": '"1"',
    "process.env.GOOGLE_CLIENT_ID": JSON.stringify(process.env.GOOGLE_CLIENT_ID ?? GOOGLE_CLIENT_ID),
    "process.env.IS_PREACT": '"false"',
  },
  resolve: {
    alias: [
      { find: "@/lib/pdf", replacement: at("pdf.ts") },
      { find: /^next\/(link|navigation|dynamic)$/, replacement: at("shims/next/$1") },
      { find: "@", replacement: at("../src") },
    ],
  },
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 3000 },
});
