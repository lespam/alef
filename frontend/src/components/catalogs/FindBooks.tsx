"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import {
  connectorsApi,
  opdsApi,
  type DriveFile,
  type DriveStatus,
  type OPDSAcquisition,
  type OPDSEntry,
  type OPDSFeedInfo,
  type OPDSFeedPage,
} from "@/lib/api";

const PRIMARY = "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60";
const SECONDARY = "rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel disabled:opacity-60";

const FORMAT_LABEL: Record<string, string> = {
  "application/epub+zip": "EPUB",
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "text/html": "Web page",
  "application/xhtml+xml": "Web page",
  "text/plain": "Plain text",
  "text/markdown": "Markdown",
};

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function sizeLabel(bytes: number | null | undefined) {
  if (!bytes) return "";
  return bytes > 1_000_000 ? ` · ${(bytes / 1_000_000).toFixed(1)} MB` : ` · ${Math.max(1, Math.round(bytes / 1000))} KB`;
}

type Added = { id: string; title: string };

function AddedNotice({ added }: { added: Added[] }) {
  if (!added.length) return null;
  return (
    <div role="status" className="rounded-lg border border-line bg-elevated p-3 text-sm">
      {added.map((a) => (
        <p key={a.id}>
          Added “{a.title}” to your library. It takes a moment to prepare.{" "}
          <Link href={`/read/${a.id}`} className="font-medium text-accent-text underline">
            Open it
          </Link>
        </p>
      ))}
    </div>
  );
}

function BookCard({ entry, onOpen, onAdd }: { entry: OPDSEntry; onOpen: (url: string) => void; onAdd: (a: OPDSAcquisition) => Promise<void> }) {
  const importable = entry.acquisitions.filter((a) => a.importable && a.open_access);
  const [choice, setChoice] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = importable[choice];

  return (
    <li className="flex gap-4 rounded-xl border border-line bg-elevated p-4">
      {entry.image ? (
        // Plain img: catalog covers come from any host, which next/image would need listed.
        <img src={entry.image} alt="" loading="lazy" className="h-28 w-20 shrink-0 rounded border border-line object-cover" />
      ) : (
        <div aria-hidden="true" className="flex h-28 w-20 shrink-0 items-center justify-center rounded border border-line bg-panel">
          <Icon name="library" className="size-6 text-ink-muted" />
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="font-semibold leading-snug">{entry.title}</h3>
        {entry.authors.length > 0 && <p className="text-sm text-ink-muted">{entry.authors.join(", ")}</p>}
        {entry.summary && <p className="line-clamp-3 text-sm text-ink-muted">{entry.summary}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {picked ? (
            <>
              {importable.length > 1 && (
                <select
                  aria-label={`Format for ${entry.title}`}
                  value={choice}
                  onChange={(e) => setChoice(Number(e.target.value))}
                  className="max-w-64 rounded-md border border-line bg-canvas px-2 py-1 text-sm"
                >
                  {importable.map((a, i) => (
                    <option key={a.href} value={i}>
                      {a.title || FORMAT_LABEL[a.type] || a.type}
                      {sizeLabel(a.size)}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={busy || done}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await onAdd(picked);
                    setDone(true);
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className={PRIMARY}
              >
                {done ? "Added" : busy ? "Adding…" : `Add ${importable.length === 1 ? (FORMAT_LABEL[picked.type] ?? "") + " " : ""}to library`}
              </button>
            </>
          ) : entry.href ? (
            <button type="button" onClick={() => onOpen(entry.href!)} className={SECONDARY}>
              See formats
            </button>
          ) : (
            <span className="text-sm text-ink-muted">
              {entry.acquisitions.length ? "Only in formats LuminaRead can't open, or not free." : "No download offered."}
            </span>
          )}
        </div>
        {error && <p className="text-sm text-annot-strike">{error}</p>}
      </div>
    </li>
  );
}

function CatalogTab() {
  const [feeds, setFeeds] = useState<OPDSFeedInfo[]>([]);
  const [suggested, setSuggested] = useState<{ title: string; url: string; description: string }[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [page, setPage] = useState<OPDSFeedPage | null>(null);
  const [catalogUrl, setCatalogUrl] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Added[]>([]);
  const [form, setForm] = useState({ url: "", username: "", password: "" });

  const loadFeeds = useCallback(() => {
    opdsApi.feeds().then(setFeeds).catch(() => undefined);
    opdsApi.suggested().then(setSuggested).catch(() => undefined);
  }, []);
  useEffect(loadFeeds, [loadFeeds]);

  const go = async (url: string, push = true) => {
    setLoading(true);
    setError(null);
    try {
      const p = await opdsApi.browse(url);
      if (push && page) setHistory((h) => [...h, page.url]);
      setPage(p);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  const openCatalog = (url: string) => {
    setCatalogUrl(url);
    setHistory([]);
    setPage(null);
    void go(url, false);
  };

  const search = async () => {
    if (!catalogUrl || !query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const p = await opdsApi.search(catalogUrl, query.trim());
      if (page) setHistory((h) => [...h, page.url]);
      setPage(p);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  const add = async (entry: OPDSEntry, a: OPDSAcquisition) => {
    const doc = await opdsApi.importBook({ href: a.href, title: entry.title, authors: entry.authors, language: entry.language, entry_id: entry.id });
    setAdded((list) => [{ id: doc.id, title: doc.title }, ...list.filter((x) => x.id !== doc.id)]);
  };

  const catalogs = [
    ...feeds.map((f) => ({ key: f.id, title: f.title, url: f.url, saved: f })),
    ...suggested.filter((s) => !feeds.some((f) => f.url === s.url)).map((s) => ({ key: s.url, title: s.title, url: s.url, saved: null })),
  ];

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
      <aside className="space-y-4" aria-label="Catalogs">
        <ul className="space-y-1">
          {catalogs.map((c) => (
            <li key={c.key} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => openCatalog(c.url)}
                aria-current={catalogUrl === c.url ? "true" : undefined}
                className={`flex-1 truncate rounded-lg px-2.5 py-2 text-left text-sm hover:bg-panel ${catalogUrl === c.url ? "bg-panel font-medium" : ""}`}
              >
                {c.title}
              </button>
              {c.saved && (
                <button
                  type="button"
                  aria-label={`Remove ${c.title}`}
                  onClick={() => void opdsApi.removeFeed(c.saved!.id).then(loadFeeds)}
                  className="rounded-md p-1.5 text-ink-muted hover:bg-panel hover:text-ink"
                >
                  <Icon name="trash" className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
        <form
          className="space-y-2 rounded-lg border border-line p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const f = await opdsApi.addFeed({ url: form.url.trim(), username: form.username || undefined, password: form.password || undefined });
              setForm({ url: "", username: "", password: "" });
              loadFeeds();
              openCatalog(f.url);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          <p className="text-sm font-medium">Add a catalog (OPDS)</p>
          <input
            aria-label="Catalog address"
            required
            value={form.url}
            onChange={(e) => setForm({ ...form, url: e.target.value })}
            placeholder="https://…/opds"
            className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-sm"
          />
          <details>
            <summary className="cursor-pointer text-xs text-ink-muted">It needs a login</summary>
            <div className="mt-2 space-y-2">
              <input
                aria-label="User name"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="User name"
                autoComplete="off"
                className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-sm"
              />
              <input
                aria-label="Password"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Password"
                autoComplete="off"
                className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-sm"
              />
            </div>
          </details>
          <button type="submit" className={SECONDARY}>
            Add
          </button>
        </form>
      </aside>

      <section className="min-w-0 space-y-4" aria-labelledby="feed-h" aria-busy={loading}>
        {!page && !loading && !error && (
          <p className="text-sm text-ink-muted">Choose a catalog to browse free books. Books you add are copied into your library and work offline.</p>
        )}
        {page && (
          <div className="flex flex-wrap items-center gap-2">
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const prev = history[history.length - 1];
                  setHistory((h) => h.slice(0, -1));
                  void go(prev, false);
                }}
                className={SECONDARY}
              >
                <Icon name="chevron" className="mr-1 inline size-4" />
                Back
              </button>
            )}
            <h2 id="feed-h" className="mr-auto text-lg font-semibold">
              {page.title}
            </h2>
            <form
              role="search"
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void search();
              }}
            >
              <input
                type="search"
                aria-label="Search this catalog"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search title or author"
                className="w-56 rounded-md border border-line bg-canvas px-2 py-1.5 text-sm"
              />
              <button type="submit" className={SECONDARY}>
                Search
              </button>
            </form>
          </div>
        )}
        {loading && <p className="text-sm text-ink-muted">Loading…</p>}
        {error && <p className="text-sm text-annot-strike">{error}</p>}
        <AddedNotice added={added} />
        {page && !loading && (
          <>
            {page.entries.some((e) => e.kind === "navigation") && (
              <ul className="grid gap-2 sm:grid-cols-2">
                {page.entries
                  .filter((e) => e.kind === "navigation")
                  .map((e) => (
                    <li key={e.id}>
                      <button
                        type="button"
                        onClick={() => e.href && void go(e.href)}
                        className="w-full rounded-lg border border-line bg-elevated px-3 py-2 text-left text-sm hover:bg-panel"
                      >
                        <span className="font-medium">{e.title}</span>
                        {e.summary && <span className="block truncate text-xs text-ink-muted">{e.summary}</span>}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
            <ul className="space-y-3">
              {page.entries
                .filter((e) => e.kind === "publication")
                .map((e) => (
                  <BookCard key={e.id + (e.href ?? "")} entry={e} onOpen={(u) => void go(u)} onAdd={(a) => add(e, a)} />
                ))}
            </ul>
            {page.entries.length === 0 && <p className="text-sm text-ink-muted">Nothing here.</p>}
            <div className="flex gap-2">
              {page.previous && (
                <button type="button" onClick={() => void go(page.previous!)} className={SECONDARY}>
                  Previous page
                </button>
              )}
              {page.next && (
                <button type="button" onClick={() => void go(page.next!)} className={SECONDARY}>
                  Next page
                </button>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

const IMPORT_LABEL: Record<string, string> = {
  "application/vnd.google-apps.document": "Google Doc",
  ...FORMAT_LABEL,
  "image/png": "Image",
  "image/jpeg": "Image",
};

function DriveTab() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [added, setAdded] = useState<Added[]>([]);

  const list = useCallback(async (query: string, token?: string) => {
    setError(null);
    try {
      const r = await connectorsApi.driveFiles(query, token);
      setFiles((f) => (token ? [...f, ...r.files] : r.files));
      setNext(r.next_page_token);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    connectorsApi
      .drive()
      .then((s) => {
        setStatus(s);
        if (s.connected && s.can_import) void list("");
      })
      .catch((e) => setError(errorText(e)));
  }, [list]);

  if (!status) return <p className="text-sm text-ink-muted">{error ?? "Loading…"}</p>;
  if (!status.connected || !status.can_import) {
    return (
      <p className="text-sm">
        {status.connected
          ? "Importing your own files is off. Connect Google Drive again and allow LuminaRead to see your files."
          : "Google Drive isn't connected yet."}{" "}
        <Link href="/settings#connections" className="font-medium text-accent-text underline">
          Open Connections settings
        </Link>
      </p>
    );
  }

  return (
    <section className="space-y-4" aria-label="Google Drive files">
      <form
        role="search"
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          void list(q);
        }}
      >
        <input
          type="search"
          aria-label="Search your Drive"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="File name"
          className="w-72 rounded-md border border-line bg-canvas px-2 py-1.5 text-sm"
        />
        <button type="submit" className={SECONDARY}>
          Search
        </button>
      </form>
      {error && <p className="text-sm text-annot-strike">{error}</p>}
      <AddedNotice added={added} />
      <ul className="divide-y divide-line rounded-xl border border-line bg-elevated">
        {files.map((f) => (
          <li key={f.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-xs text-ink-muted">
              {IMPORT_LABEL[f.mimeType] ?? f.mimeType}
              {sizeLabel(Number(f.size) || null)}
            </span>
            <button
              type="button"
              disabled={busyId !== null}
              onClick={async () => {
                setBusyId(f.id);
                setError(null);
                try {
                  const doc = await connectorsApi.importFromDrive(f.id, "en");
                  setAdded((a) => [{ id: doc.id, title: doc.title }, ...a]);
                } catch (e) {
                  setError(errorText(e));
                } finally {
                  setBusyId(null);
                }
              }}
              className={SECONDARY}
            >
              {busyId === f.id ? "Adding…" : "Add to library"}
            </button>
          </li>
        ))}
        {files.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">No files LuminaRead can open were found.</li>}
      </ul>
      {next && (
        <button type="button" onClick={() => void list(q, next)} className={SECONDARY}>
          More files
        </button>
      )}
    </section>
  );
}

/** Find Books: free OPDS catalogs (Project Gutenberg and your own) and Google Drive import. */
export function FindBooks() {
  const [tab, setTab] = useState<"catalogs" | "drive">("catalogs");
  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Find Books</h1>}>
      <div className="mx-auto max-w-5xl space-y-6 px-8 py-8">
        <div role="tablist" aria-label="Where to find books" className="flex gap-1 border-b border-line">
          {(
            [
              ["catalogs", "Online catalogs", "globe"],
              ["drive", "Google Drive", "cloud"],
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm ${
                tab === id ? "border-accent font-medium text-ink" : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              <Icon name={icon} className="size-4" />
              {label}
            </button>
          ))}
        </div>
        {tab === "catalogs" ? <CatalogTab /> : <DriveTab />}
      </div>
    </AppShell>
  );
}
