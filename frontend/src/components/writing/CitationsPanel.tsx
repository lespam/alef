"use client";

import { useEffect, useId, useState } from "react";

import { Icon } from "@/components/Icon";
import { api, citationsApi, type Citation, type Csl, type DocumentSummary } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useWriting } from "@/lib/stores/writing";

const TYPES = [
  { key: "book", label: "Book" },
  { key: "article-journal", label: "Journal article" },
  { key: "chapter", label: "Book chapter" },
  { key: "webpage", label: "Web page" },
  { key: "article-newspaper", label: "Newspaper article" },
  { key: "report", label: "Report" },
];

const parseAuthors = (s: string) =>
  s
    .split(";")
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) => {
      if (a.includes(",")) {
        const [family, given] = a.split(",", 2);
        return { family: family.trim(), given: given.trim() };
      }
      const parts = a.split(/\s+/);
      return parts.length === 1 ? { family: parts[0] } : { family: parts.at(-1)!, given: parts.slice(0, -1).join(" ") };
    });

/** Sources: add by DOI, from a library document, or by hand; insert citations and a reference list. */
export function CitationsPanel({ draft }: { draft: string }) {
  const style = usePreferences((s) => s.citationStyle);
  const setPref = usePreferences((s) => s.set);
  const bridge = useWriting((s) => s.bridge);
  const fid = useId();
  const [items, setItems] = useState<Citation[]>([]);
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [doi, setDoi] = useState("");
  const [mode, setMode] = useState<"doi" | "library" | "manual">("doi");
  const [form, setForm] = useState({ type: "book", title: "", authors: "", year: "", container: "", publisher: "", volume: "", issue: "", page: "", url: "" });
  const [page, setPage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    citationsApi.list().then(setItems).catch(() => undefined);
    api.documents().then(setDocs).catch(() => undefined);
  }, []);

  const run = async (fn: () => Promise<Citation>) => {
    setBusy(true);
    setError(null);
    try {
      const c = await fn();
      setItems((list) => [...list.filter((x) => x.id !== c.id), c]);
      return c;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const addManual = async () => {
    const csl: Csl = { type: form.type, title: form.title.trim() };
    const authors = parseAuthors(form.authors);
    if (authors.length) csl.author = authors;
    if (/^\d{4}$/.test(form.year.trim())) csl.issued = { "date-parts": [[Number(form.year.trim())]] };
    if (form.container.trim()) csl["container-title"] = form.container.trim();
    if (form.publisher.trim()) csl.publisher = form.publisher.trim();
    if (form.volume.trim()) csl.volume = form.volume.trim();
    if (form.issue.trim()) csl.issue = form.issue.trim();
    if (form.page.trim()) csl.page = form.page.trim();
    if (form.url.trim()) csl.URL = form.url.trim();
    if (await run(() => citationsApi.create(csl))) setForm((f) => ({ ...f, title: "", authors: "", year: "", container: "", page: "", url: "" }));
  };

  const inText = (c: Citation) => {
    const base = style === "apa" ? c.formatted.apa_in_text : c.formatted.mla_in_text;
    if (!page.trim()) return base;
    return style === "apa" ? base.replace(/\)$/, `, p. ${page.trim()})`) : base.replace(/\)$/, ` ${page.trim()})`);
  };

  const insertBibliography = async () => {
    const cited = items.filter((c) => {
      const core = (style === "apa" ? c.formatted.apa_in_text : c.formatted.mla_in_text).replace(/\)$/, "");
      return draft.includes(core);
    });
    const ids = (cited.length ? cited : items).map((c) => c.id);
    try {
      const b = await citationsApi.bibliography(ids, style);
      bridge?.insert(`\n\n${b.text}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const input = "w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-sm";
  const tab = (m: typeof mode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      onClick={() => setMode(m)}
      className={`rounded-md px-2 py-1 text-sm ${mode === m ? "bg-canvas font-medium" : "text-ink-muted hover:text-ink"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-ink-muted">Style</span>
        {(["apa", "mla"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={style === s}
            onClick={() => setPref("citationStyle", s)}
            className={`rounded-md border px-2 py-1 text-sm ${style === s ? "border-accent font-medium" : "border-line"}`}
          >
            {s === "apa" ? "APA 7" : "MLA 9"}
          </button>
        ))}
      </div>

      <section aria-label="Add a source" className="space-y-2 rounded-lg border border-line bg-elevated p-3">
        <div role="tablist" className="flex gap-1">
          {tab("doi", "DOI")}
          {tab("library", "From library")}
          {tab("manual", "By hand")}
        </div>
        {mode === "doi" && (
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (doi.trim()) void run(() => citationsApi.fromDoi(doi.trim())).then((c) => c && setDoi(""));
            }}
          >
            <input aria-label="DOI" value={doi} onChange={(e) => setDoi(e.target.value)} placeholder="10.1146/annurev…" className={input} />
            <button type="submit" disabled={busy} className="rounded-md bg-accent px-3 text-sm font-medium text-accent-ink">
              Add
            </button>
          </form>
        )}
        {mode === "library" && (
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {docs.length === 0 && <li className="text-sm text-ink-muted">No documents in the library yet.</li>}
            {docs.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => void run(() => citationsApi.fromDocument(d.id))} className="w-full rounded-md px-2 py-1 text-left text-sm hover:bg-canvas">
                  {d.title}
                  {d.author && <span className="text-ink-muted"> · {d.author}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {mode === "manual" && (
          <form
            className="space-y-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (form.title.trim()) void addManual();
            }}
          >
            <select aria-label="Source type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={input}>
              {TYPES.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
            <input aria-label="Title" required placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={input} />
            <input aria-label="Authors" placeholder="Authors: Family, Given; Family, Given" value={form.authors} onChange={(e) => setForm({ ...form, authors: e.target.value })} className={input} />
            <div className="flex gap-1">
              <input aria-label="Year" placeholder="Year" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} className={input} />
              <input aria-label="Pages" placeholder="Pages" value={form.page} onChange={(e) => setForm({ ...form, page: e.target.value })} className={input} />
            </div>
            {form.type !== "book" && (
              <input aria-label="Journal, book or site name" placeholder="Journal / book / website" value={form.container} onChange={(e) => setForm({ ...form, container: e.target.value })} className={input} />
            )}
            {form.type === "article-journal" && (
              <div className="flex gap-1">
                <input aria-label="Volume" placeholder="Volume" value={form.volume} onChange={(e) => setForm({ ...form, volume: e.target.value })} className={input} />
                <input aria-label="Issue" placeholder="Issue" value={form.issue} onChange={(e) => setForm({ ...form, issue: e.target.value })} className={input} />
              </div>
            )}
            <input aria-label="Publisher" placeholder="Publisher" value={form.publisher} onChange={(e) => setForm({ ...form, publisher: e.target.value })} className={input} />
            <input aria-label="URL" placeholder="URL" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} className={input} />
            <button type="submit" disabled={busy} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink">
              Add source
            </button>
          </form>
        )}
        {error && <p className="text-sm text-annot-strike">{error}</p>}
      </section>

      <section aria-label="Sources" className="space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Sources ({items.length})</h3>
          <label htmlFor={`${fid}-page`} className="ml-auto text-xs text-ink-muted">
            Page
          </label>
          <input id={`${fid}-page`} value={page} onChange={(e) => setPage(e.target.value)} className="w-14 rounded-md border border-line bg-canvas px-1.5 py-0.5 text-sm" />
        </div>
        <ul className="space-y-2">
          {items.map((c) => (
            <li key={c.id} className="rounded-lg border border-line bg-elevated p-2 text-sm">
              <p className="leading-snug">{(style === "apa" ? c.formatted.apa : c.formatted.mla).replace(/\*/g, "")}</p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <button type="button" onClick={() => bridge?.insert(inText(c))} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs hover:bg-canvas">
                  <Icon name="quote" className="size-3.5" /> Cite {inText(c)}
                </button>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(c.formatted.bibtex)}
                  className="rounded-md border border-line px-2 py-1 text-xs hover:bg-canvas"
                >
                  Copy BibTeX
                </button>
                <button
                  type="button"
                  aria-label="Delete source"
                  onClick={() => void citationsApi.remove(c.id).then(() => setItems((l) => l.filter((x) => x.id !== c.id)))}
                  className="ml-auto grid size-7 place-items-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink"
                >
                  <Icon name="trash" className="size-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
        {items.length > 0 && (
          <button type="button" onClick={() => void insertBibliography()} className="w-full rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink">
            Insert {style === "apa" ? "References" : "Works Cited"} list
          </button>
        )}
      </section>
    </div>
  );
}
