"use client";

/**
 * One-off speech for tools (dictionary, calculator, Cornell rows) using the reader's
 * voice, speed and pitch. Separate from the document read-aloud controller.
 */

import { ttsApi } from "@/lib/api";
import { createPlayer, type SpeechPlayer } from "@/lib/platform";
import { usePreferences } from "@/lib/stores/preferences";

let current: SpeechPlayer | null = null;
let token = 0;

export function stopSpeaking() {
  token++;
  current?.pause();
  current = null;
}

/** Speak `text`; resolves when playback ends (or is interrupted by another call). */
export async function speak(text: string, language = "en"): Promise<void> {
  const mine = ++token;
  current?.pause();
  const text_ = text.trim();
  if (!text_) return;
  const { ttsVoice, ttsRate, ttsPitch } = usePreferences.getState();
  const synth = await ttsApi.speak(text_.slice(0, 5000), ttsVoice, language);
  if (mine !== token) return;
  const a = createPlayer(`${synth.audio_url}${ttsPitch ? `?pitch=${ttsPitch}` : ""}`);
  a.preservesPitch = true;
  a.playbackRate = Math.min(4, Math.max(0.5, ttsRate / Math.pow(2, ttsPitch / 12)));
  current = a;
  await new Promise<void>((resolve, reject) => {
    a.addEventListener("ended", () => resolve(), { once: true });
    a.addEventListener("pause", () => resolve(), { once: true });
    a.addEventListener("error", () => reject(new Error("Audio could not be played.")), { once: true });
    a.play().catch(reject);
  });
}
