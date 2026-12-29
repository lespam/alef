"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { Icon } from "@/components/Icon";
import {
  aiApi,
  api,
  translationApi,
  type AIProviderName,
  type AIStatus,
  type DocumentDetail,
  type TranslationJob,
  type TranslationLanguage,
  type Translations,
} from "@/lib/api";
import { languageName } from "@/lib/languages";
import { usePlace } from "@/lib/stores/place";
import { useLocked } from "@/lib/stores/profile";

const PROVIDER: Record<AIProviderName, string> = { ollama: "Ollama", gemini: "Gemini", anthropic: "Claude", openai: "OpenAI" };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const active = (j: TranslationJob) => j.status === "queued" || j.status === "running";

/** Top-bar control: switch between a document's languages, and make a new translation. */
export function TranslateMenu({ doc }: { doc: DocumentDetail }) {
  const router = useRouter();
  const locked = useLocked("translation");
  const dialog = useRef<HTMLDialogElement>(null);
  const [family, setFamily] = useState<Translations | null>(null);
  const [languages, setLanguages] = useState<TranslationLanguage[]>([]);
  const [ai, setAi] = useState<AIStatus | null>(null);
  const [target, setTarget] = useState("");
  const [provider, setProvider] = useState<AIProviderName | "">("");
  const [job, setJob] = useState<TranslationJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(async () => {
    const f = await translationApi.of(doc.id);
    setFamily(f);
    return f;
  }, [doc.id]);

  useEffect(() => {
    let gone = false;
    setJob(null);
    setError(null);
    refresh()
      .then((f) => !gone && setJob(f.jobs.find(active) ?? null)) // pick up one still running
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [refresh]);

  // Follow the running translation; it keeps going on the server if this page closes.
  const jobId = job && active(job) ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    const t = setInterval(() => {
      translationApi
        .job(jobId)
        .then((j) => {
          setJob(j);
          if (!active(j)) void refresh();
        })
        .catch(() => undefined); // a missed poll is retried by the next one
    }, 1000);
    return () => clearInterval(t);
  }, [jobId, refresh]);

  const current = family?.documents.find((d) => d.id === doc.id);
  const here = current?.language ?? doc.language;
  const have = new Map(family?.documents.map((d) => [d.language, d]) ?? []);
  const pageParam = () => `?page=${(usePlace.getState().position?.pageIndex ?? 0) + 1}`;

  const open = async () => {
    dialog.current?.showModal();
    setError(null);
    try {
      const [l, s] = await Promise.all([translationApi.languages(), aiApi.status()]);
      setLanguages(l);
      setAi(s);
      setProvider((p) => p || s.routes.find((r) => r.task === "translate")?.effective?.provider || "");
      setTarget((t) => t || l.find((x) => x.code !== here && !have.has(x.code))?.code || "");
    } catch (e) {
      setError(errText(e));
    }
  };

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      setJob(await translationApi.start(doc.id, target, provider || undefined));
    } catch (e) {
      setError(errText(e));
    } finally {
      setStarting(false);
    }
  };

  const engines = ai ? (Object.keys(ai.providers) as AIProviderName[]).filter((p) => ai.providers[p].available) : [];
  const cloud = !!provider && ai?.providers[provider]?.local === false;
  const running = job && active(job) ? job : null;
  const percent = running?.total ? Math.round((running.done / running.total) * 100) : 0;
  const btn = "rounded-md px-3 py-1.5 text-sm";

  return (
    <>
      {family && family.documents.length > 1 && (
        <select
          aria-label="Language of this document"
          value={doc.id}
          onChange={(e) => router.push(`/read/${e.target.value}${pageParam()}`)}
          className="ml-1 max-w-36 shrink-0 rounded-md border border-line bg-canvas px-1.5 py-1 text-sm"
        >
          {family.documents.map((d) => (
            <option key={d.id} value={d.id}>
              {languageName(d.language)}
              {d.original ? " (original)" : ""}
            </option>
          ))}
        </select>
      )}
      {!locked && (
        <button
          type="button"
          onClick={() => void open()}
          className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm text-ink-muted hover:bg-panel hover:text-ink"
        >
          <Icon name="translate" className="size-[18px]" />
          {running ? `Translating ${percent}%` : "Translate"}
        </button>
      )}

      <dialog
        ref={dialog}
        aria-labelledby="translate-title"
        onClick={(e) => e.target === dialog.current && dialog.current?.close()}
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-line bg-elevated p-0 text-ink shadow-xl backdrop:bg-black/40"
      >
        <div className="space-y-4 p-6 text-sm">
          <h2 id="translate-title" className="text-lg font-semibold">
            Translate this document
          </h2>

          {running ? (
            <div className="space-y-3">
              <p role="status">
                Translating into {languageName(running.target_language)} with {PROVIDER[running.provider]}. You can close this and
                keep reading.
              </p>
              <div
                role="progressbar"
                aria-label="Translation progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-2 overflow-hidden rounded-full bg-line"
              >
                <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
              </div>
              <p className="text-ink-muted">
                {running.total ? `${running.done} of ${running.total} passages` : "Reading the layout…"}
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className={`${btn} text-ink-muted hover:bg-panel`}
                  onClick={() => void translationApi.cancel(running.id).then(setJob, (e) => setError(errText(e)))}
                >
                  Stop translating
                </button>
                <button type="button" className={`${btn} border border-line hover:bg-panel`} onClick={() => dialog.current?.close()}>
                  Keep reading
                </button>
              </div>
            </div>
          ) : (
            <>
              {job?.status === "done" && job.result_document_id && (
                <p role="status" className="rounded-lg bg-panel px-3 py-2">
                  Your {languageName(job.target_language)} version is ready.{" "}
                  <Link href={`/read/${job.result_document_id}${pageParam()}`} className="font-medium text-accent-text underline">
                    Open it
                  </Link>
                </p>
              )}
              {job?.status === "failed" && (
                <p role="alert" className="rounded-lg border border-focus px-3 py-2">
                  {job.error ?? "The translation stopped."} What was already translated is kept, so trying again continues from there.
                </p>
              )}
              <p className="text-ink-muted">
                Makes a new copy with the same pages, pictures, columns and colors. Your original and its notes don’t change.
              </p>
              <fieldset>
                <legend className="mb-2 font-medium">Translate into</legend>
                <div className="grid grid-cols-2 gap-2">
                  {languages.map((l) => {
                    const done = have.get(l.code);
                    if (l.code === here) return null;
                    return done ? (
                      <Link
                        key={l.code}
                        href={`/read/${done.id}${pageParam()}`}
                        className="rounded-lg border border-line px-3 py-2 hover:bg-panel"
                      >
                        <span className="block font-medium" lang={l.code}>
                          {l.label}
                        </span>
                        <span className="text-xs text-accent-text">{done.original ? "Open the original" : "Ready: open it"}</span>
                      </Link>
                    ) : (
                      <label
                        key={l.code}
                        className={`cursor-pointer rounded-lg border px-3 py-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus ${
                          target === l.code ? "border-accent ring-1 ring-accent" : "border-line hover:bg-panel"
                        }`}
                      >
                        <input
                          type="radio"
                          name="translate-to"
                          value={l.code}
                          checked={target === l.code}
                          onChange={() => setTarget(l.code)}
                          className="sr-only"
                        />
                        <span className="block font-medium" lang={l.code}>
                          {l.label}
                        </span>
                        <span className="text-xs text-ink-muted">{l.english}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              {ai && engines.length === 0 && (
                <p role="alert">
                  No translator is available.{" "}
                  <Link href="/settings" className="text-accent-text underline">
                    Start Ollama or add a key in Settings
                  </Link>
                  .
                </p>
              )}
              {engines.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span className="font-medium">Translator</span>
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as AIProviderName)}
                    className="rounded-md border border-line bg-canvas px-2 py-1.5"
                  >
                    {engines.map((p) => (
                      <option key={p} value={p}>
                        {PROVIDER[p]} {ai?.providers[p].local ? "(on this device)" : "(cloud)"}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-ink-muted">
                    {cloud
                      ? `The document’s text is sent to ${PROVIDER[provider as AIProviderName]}.`
                      : "Nothing leaves this computer. Local models are slower and less accurate."}
                  </span>
                </label>
              )}
              {!!family?.kept_original && (
                <p className="text-xs text-ink-muted">
                  In this translation, {family.kept_original} {family.kept_original === 1 ? "passage stays" : "passages stay"} in the original
                  language.
                </p>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <a href={api.downloadUrl(doc.id)} download className={`${btn} mr-auto text-accent-text hover:bg-panel`}>
                  Download this version
                </a>
                <button type="button" className={`${btn} text-ink-muted hover:bg-panel`} onClick={() => dialog.current?.close()}>
                  Close
                </button>
                <button
                  type="button"
                  disabled={!target || !provider || have.has(target) || starting}
                  onClick={() => void start()}
                  className={`${btn} bg-accent font-medium text-accent-ink disabled:opacity-50`}
                >
                  Translate
                </button>
              </div>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
