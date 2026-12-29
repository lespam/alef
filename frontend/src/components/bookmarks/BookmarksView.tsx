"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { bookmarksApi, type Bookmark } from "@/lib/api";

import { BookmarkItem } from "./BookmarkItem";

/** Every bookmark, grouped by document. */
export function BookmarksView() {
  const router = useRouter();
  const [items, setItems] = useState<Bookmark[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  useEffect(() => {
    bookmarksApi.list().then(setItems, fail);
  }, []);

  const groups = new Map<string, Bookmark[]>();
  for (const b of items ?? []) groups.set(b.document_id, [...(groups.get(b.document_id) ?? []), b]);

  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Bookmarks</h1>}>
      <div className="mx-auto max-w-3xl space-y-6 px-8 pb-24 pt-8">
        {error && (
          <p role="alert" className="rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {items?.length === 0 && (
          <p className="text-ink-muted">No bookmarks yet. Open a document and press the bookmark button in the top bar to save your place.</p>
        )}
        {[...groups.values()].map((list) => (
          <section key={list[0].document_id} aria-labelledby={`bm-${list[0].document_id}`}>
            <h2 id={`bm-${list[0].document_id}`} className="mb-2 text-lg font-semibold">
              {list[0].document_title}
            </h2>
            <ul className="space-y-1">
              {list.map((b) => (
                <li key={b.id}>
                  <BookmarkItem
                    b={b}
                    onOpen={() => router.push(`/read/${b.document_id}?bookmark=${b.id}`)}
                    onRename={(label) =>
                      void bookmarksApi.rename(b.id, label).then((u) => setItems((x) => x?.map((i) => (i.id === b.id ? u : i)) ?? null), fail)
                    }
                    onRemove={() =>
                      void bookmarksApi.remove(b.id).then(() => setItems((x) => x?.filter((i) => i.id !== b.id) ?? null), fail)
                    }
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </AppShell>
  );
}
