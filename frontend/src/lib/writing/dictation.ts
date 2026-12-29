"use client";

/**
 * Dictation: live browser speech recognition when the browser has it (Chrome/Edge/Safari),
 * else record with MediaRecorder and transcribe on the backend (local Whisper → Gemini).
 */

import { writingApi } from "@/lib/api";

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

const LOCALES: Record<string, string> = { en: "en-US", es: "es-ES", fr: "fr-FR", pt: "pt-BR", de: "de-DE", it: "it-IT" };

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface DictationHandlers {
  /** Final text to insert (already trimmed). */
  onText: (text: string) => void;
  /** Live partial text while speaking ("" clears it). */
  onInterim?: (text: string) => void;
  onState?: (state: "idle" | "listening" | "transcribing") => void;
  onError?: (message: string) => void;
}

export interface DictationSession {
  stop: () => void;
  engine: "browser" | "server";
}

export async function startDictation(
  language: string,
  h: DictationHandlers,
  prefer: "auto" | "server" = "auto",
): Promise<DictationSession> {
  const Ctor = prefer === "auto" ? recognitionCtor() : null;
  if (Ctor) {
    const rec = new Ctor();
    rec.lang = LOCALES[language] ?? language;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) h.onText(r[0].transcript.trim());
        else interim += r[0].transcript;
      }
      h.onInterim?.(interim);
    };
    rec.onerror = (e) =>
      h.onError?.(
        e.error === "not-allowed"
          ? "Microphone permission was denied."
          : e.error === "network"
            ? "Dictation in this browser needs an internet connection."
            : `Dictation error: ${e.error}`,
      );
    rec.onend = () => {
      h.onInterim?.("");
      h.onState?.("idle");
    };
    rec.start();
    h.onState?.("listening");
    return { stop: () => rec.stop(), engine: "browser" };
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    h.onState?.("transcribing");
    try {
      const res = await writingApi.transcribe(new Blob(chunks, { type: rec.mimeType || "audio/webm" }), language);
      if (res.text.trim()) h.onText(res.text.trim());
    } catch (e) {
      h.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      h.onState?.("idle");
    }
  };
  rec.start();
  h.onState?.("listening");
  return { stop: () => rec.state !== "inactive" && rec.stop(), engine: "server" };
}
