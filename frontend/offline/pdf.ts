/** PDF.js for the offline app (replaces src/lib/pdf.ts): every helper file is bundled. */

import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

import { apiFetch } from "@/lib/platform";

let lib: Promise<typeof import("pdfjs-dist")> | null = null;

/** The legacy build also runs on phones that are a few years old. */
export function pdfjs() {
  lib ??= import("pdfjs-dist/legacy/build/pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m as unknown as typeof import("pdfjs-dist");
  });
  return lib;
}

const asset = (dir: string) => new URL(`pdfjs/${dir}/`, document.baseURI).href;
export const pdfOptions = {
  cMapUrl: asset("cmaps"),
  cMapPacked: true,
  standardFontDataUrl: asset("standard_fonts"),
  wasmUrl: asset("wasm"),
};

export async function openPdf(url: string): Promise<PDFDocumentProxy> {
  const res = await apiFetch(url);
  if (!res.ok) throw new Error("The file is not on this device.");
  const m = await pdfjs();
  return m.getDocument({ data: new Uint8Array(await res.arrayBuffer()), ...pdfOptions }).promise;
}
