/**
 * Read aloud with the voices of the device (Web Speech API).
 *
 * The app's player code expects an audio element and word timings in seconds. Here one
 * "second" is one word: word i starts at time i, so `currentTime` tells which word is spoken.
 * Browsers report word boundaries for most voices; for the rest the position is estimated.
 */

import type { Synthesis, Voice, VoicesResponse } from "@/lib/api";
import type { SpeechPlayer } from "@/lib/platform";

const PREFIX = "device:";
const MAX_CHUNK = 200; // long texts make some voices stop halfway
const CHARS_PER_S = 14; // average speed at rate 1, for voices that don't report words

interface Script {
  words: string[];
  sentences: (number | null)[];
  lang: string;
  voice: string | null;
}
const scripts = new Map<string, Script>();
let nextKey = 0;
/** The last voice didn't report its words, so positions are estimates. */
let guessing = false;

const engine = () => (typeof speechSynthesis === "undefined" ? null : speechSynthesis);
const tag = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-");
const base = (lang: string) => lang.slice(0, 2).toLowerCase();

let waiting: Promise<void> | null = null;
/** Browsers fill the voice list a moment after the page opens. */
async function voices(): Promise<SpeechSynthesisVoice[]> {
  const s = engine();
  if (!s) return [];
  if (!s.getVoices().length) {
    waiting ??= new Promise((resolve) => {
      s.addEventListener?.("voiceschanged", () => resolve(), { once: true });
      setTimeout(resolve, 1500);
    });
    await waiting;
  }
  return s.getVoices();
}

export async function voicesResponse(): Promise<VoicesResponse> {
  const list = await voices();
  const mine = new Set(navigator.languages.map(base));
  const seen = new Set<string>();
  const out: Voice[] = list
    .filter((v) => !seen.has(v.voiceURI) && seen.add(v.voiceURI))
    .map((v) => ({
      id: PREFIX + v.voiceURI,
      name: v.name.replace(/^(Microsoft|Google) /, "").replace(/ - .*$/, ""),
      engine: "device",
      language: tag(v),
      gender: null,
      description: v.localService ? null : "needs internet",
    }));
  const rank = (v: Voice) => (mine.has(base(v.language)) ? 0 : 1);
  out.sort((a, b) => rank(a) - rank(b) || a.language.localeCompare(b.language) || a.name.localeCompare(b.name));
  const reason = !engine() ? "This browser can't read aloud." : out.length ? null : "This device has no voices installed.";
  return {
    engines: [{ name: "device", label: "Voices on this device", local: true, available: !!engine(), reason }],
    voices: out,
    default_voice: null,
  };
}

/** The chosen voice if it speaks this language, else the best one that does. */
function pick(list: SpeechSynthesisVoice[], lang: string, wanted: string | null): SpeechSynthesisVoice | null {
  const fits = list.filter((v) => base(v.lang) === base(lang));
  const chosen = fits.find((v) => PREFIX + v.voiceURI === wanted);
  if (chosen) return chosen;
  const region = typeof navigator === "undefined" ? [] : navigator.languages.filter((l) => base(l) === base(lang));
  const score = (v: SpeechSynthesisVoice) => (v.localService ? 4 : 0) + (region.includes(tag(v)) ? 2 : 0) + (v.default ? 1 : 0);
  return fits.sort((a, b) => score(b) - score(a))[0] ?? null;
}

export async function prepare(
  words: { id: string | null; text: string; sentence_index?: number }[],
  lang: string,
  voice?: string | null,
): Promise<Synthesis> {
  if (!engine()) throw new Error("This browser can't read aloud. Try Chrome, Edge or Safari.");
  const key = String(nextKey++);
  scripts.set(key, { words: words.map((w) => w.text), sentences: words.map((w) => w.sentence_index ?? null), lang, voice: voice ?? null });
  if (scripts.size > 5000) scripts.delete(scripts.keys().next().value!);
  return {
    voice: voice ?? "",
    audio_url: `speech:${key}`,
    duration_s: words.length,
    estimated: guessing,
    timings: words.map((w, i) => ({ word_id: w.id, token: w.text, start_ts: i, end_ts: i + 0.95 })),
  };
}

/** One spoken stretch: until the reader pauses, the sentence ends or it gets long. */
export function chunkEnd(s: Pick<Script, "words" | "sentences">, from: number, stopAfter?: (i: number) => boolean): number {
  let chars = 0;
  for (let i = from; i < s.words.length; i++) {
    chars += s.words[i].length + 1;
    const next = s.words[i + 1];
    if (next === undefined || stopAfter?.(i)) return i;
    if (s.sentences[i] !== null ? s.sentences[i] !== s.sentences[i + 1] : /[.!?…:;]["”»)]*$/.test(s.words[i])) return i;
    if (chars + next.length > MAX_CHUNK) return i;
  }
  return s.words.length - 1;
}

/** The player that is speaking; the device can only say one thing at a time. */
let active: DevicePlayer | null = null;

export class DevicePlayer implements SpeechPlayer {
  preservesPitch = true;
  preload: SpeechPlayer["preload"] = "auto";
  readonly readyState = 4;
  ended = false;
  stopAfter?: (i: number) => boolean;

  private events = new EventTarget();
  private script: Script | null = null;
  private url = "";
  /** 2^(semitones/12): the player asks for `rate / factor` because pitched audio is shorter. */
  private factor = 1;
  private rate = 1;
  private time = 0;
  private paused = true;
  /** Another player interrupted this one; it goes on afterwards. */
  private suspended = false;
  private run = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private utterance: SpeechSynthesisUtterance | null = null; // Chrome drops events without a reference

  constructor(src?: string) {
    if (src) this.src = src;
  }

  get src() {
    return this.url;
  }
  set src(url: string) {
    this.silence();
    const m = /^speech:(\d+)(?:\?pitch=(-?[\d.]+))?/.exec(url);
    this.script = (m && scripts.get(m[1])) || null;
    this.factor = Math.pow(2, Number(m?.[2] ?? 0) / 12);
    this.url = url;
    this.time = 0;
    this.ended = false;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }

  get currentTime() {
    return this.time / this.factor;
  }
  set currentTime(t: number) {
    this.time = t * this.factor;
    this.ended = false;
    if (!this.paused && !this.suspended) void this.speak();
  }

  get playbackRate() {
    return this.rate;
  }
  set playbackRate(r: number) {
    if (r === this.rate) return;
    this.rate = r;
    if (this.paused || this.suspended) return;
    // A voice can't change speed halfway: say the current word again at the new speed.
    clearTimeout(this.rateTimer);
    this.rateTimer = setTimeout(() => !this.paused && !this.suspended && this.speak(), 250);
  }
  private rateTimer: ReturnType<typeof setTimeout> | undefined;

  addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) =>
    this.events.addEventListener(type, listener, options)) as SpeechPlayer["addEventListener"];
  private emit(type: string) {
    this.events.dispatchEvent(new Event(type));
  }

  async play() {
    if (!this.script) throw new Error("There is nothing to read.");
    if (this.ended) this.time = 0;
    this.ended = false;
    this.paused = false;
    this.suspended = false;
    if (active && active !== this && !active.paused) {
      active.silence();
      active.paused = false;
      active.suspended = true;
      this.interrupted = active;
    }
    active = this;
    await this.speak();
  }
  private interrupted: DevicePlayer | null = null;

  pause() {
    if (this.paused) return;
    const speaking = !this.suspended;
    this.suspended = false;
    if (speaking) this.silence();
    this.paused = true;
    this.emit("pause");
    if (speaking) this.release();
  }

  /** Give the voice back to the player that was interrupted. */
  private release() {
    if (active === this) active = null;
    const other = this.interrupted;
    this.interrupted = null;
    if (!other?.suspended) return;
    other.suspended = false;
    active = other;
    void other.speak();
  }

  private silence() {
    this.run++;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    clearTimeout(this.rateTimer);
    if (this.utterance) engine()?.cancel();
    this.utterance = null;
    this.paused = true;
  }

  private finish() {
    this.paused = true;
    this.ended = true;
    this.emit("ended");
    if (this.paused) this.release();
  }

  private async speak() {
    this.silence();
    this.paused = false;
    const run = this.run;
    const s = this.script!;
    const list = await voices();
    if (run !== this.run) return;
    const from = this.time % 1 > 0.93 ? Math.floor(this.time) + 1 : Math.floor(this.time);
    if (from >= s.words.length) return this.finish();
    this.time = Math.max(this.time, from);

    const to = chunkEnd(s, from, this.stopAfter);
    const words = s.words.slice(from, to + 1);
    const starts: number[] = [];
    words.reduce((n, w) => (starts.push(n), n + w.length + 1), 0);
    const text = words.join(" ");

    const u = new SpeechSynthesisUtterance(text);
    const voice = pick(list, s.lang, s.voice);
    if (voice) u.voice = voice;
    u.lang = voice ? tag(voice) : s.lang;
    u.rate = Math.min(10, Math.max(0.1, this.rate * this.factor));
    u.pitch = Math.min(2, Math.max(0, this.factor));
    this.utterance = u;

    const at = (char: number) => {
      let i = starts.length - 1;
      while (i > 0 && starts[i] > char) i--;
      if (run === this.run && from + i >= this.time) this.time = from + i;
    };
    let exact = false;
    const estimate = (began: number) => {
      if (run !== this.run || exact) return;
      at(((Date.now() - began) / 1000) * CHARS_PER_S * u.rate);
      this.timers.push(setTimeout(estimate, 80, began));
    };
    const fail = () => {
      if (run !== this.run) return;
      this.silence();
      this.emit("error");
      this.release();
    };
    const silent = setTimeout(fail, 10_000); // no voice ever answered
    this.timers.push(silent);
    u.onstart = () => {
      clearTimeout(silent);
      estimate(Date.now());
    };
    u.onboundary = (e) => {
      if (e.name === "sentence") return;
      exact = true;
      at(e.charIndex);
    };
    u.onerror = fail;
    u.onend = () => {
      if (run !== this.run) return;
      this.timers.forEach(clearTimeout);
      this.timers = [];
      this.utterance = null;
      if (words.length > 3) guessing = !exact;
      this.time = to + 0.96;
      this.emit("chunkend"); // the listener may pause here or load something else
      if (run !== this.run) return;
      if (to + 1 >= s.words.length) this.finish();
      else void this.speak();
    };
    engine()!.speak(u);
  }
}

/** iPhones only speak after a first word said inside a tap. */
export function unlockSpeech() {
  document.addEventListener(
    "click",
    () => {
      const s = engine();
      if (!s || s.speaking) return;
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      s.speak(u);
    },
    { once: true, capture: true },
  );
}
