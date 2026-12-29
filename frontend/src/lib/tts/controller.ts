"use client";

/**
 * Read-aloud controller: plays zone audio in reading order and drives highlighting.
 *
 * Timing model: backend timings are seconds in the *original* audio. Pitch is applied by
 * resampling on the server (audio gets shorter by factor r = 2^(pitch/12)), so
 *   originalTime = audio.currentTime * r,  playbackRate = rate / r  (preservesPitch on).
 * A requestAnimationFrame loop maps currentTime to the active word (60 fps) and only
 * writes to the store when the word changes.
 */

import { ttsApi, type Synthesis, type Zone } from "@/lib/api";
import { createPlayer, type SpeechPlayer } from "@/lib/platform";
import type { WordRange } from "@/lib/stores/annotations";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";

import { boundaryAfter } from "./units";

/** A zone to read, optionally only words [from, to] (selection / highlights-only). */
interface Item {
  zone: Zone;
  from?: number;
  to?: number;
}

interface Loaded {
  zone: Zone;
  synth: Synthesis;
  /** For each timing: index into zone.words (or -1) */
  wordIndex: number[];
}

const WORD_GAP_S = 0.45; // pause between words in word-by-word mode, at 1×

function pitchFactor(semitones: number) {
  return Math.pow(2, semitones / 12);
}

class ReadAloudController {
  private audio: SpeechPlayer | null = null;
  private queue: Item[] = [];
  /** Original-audio time at which the current ranged item stops. */
  private rangeEnd = Infinity;
  private pos = -1;
  private current: Loaded | null = null;
  private cache = new Map<string, Promise<Synthesis>>();
  private cacheVoice: string | null = null;
  private raf = 0;
  private wordIdx = -1;
  private pausedAtBoundary = -1;
  /** Timing index we started from; boundaries before it never pause (click-to-read). */
  private minIdx = 0;
  private resumeTimer = 0;
  private generation = 0;

  private el(): SpeechPlayer {
    if (!this.audio) {
      const a = createPlayer();
      a.preload = "auto";
      a.preservesPitch = true;
      a.addEventListener("ended", () => void this.onEnded());
      a.addEventListener("error", () => {
        if (a.src) useTts.setState({ status: "paused", error: "Audio could not be played." });
      });
      // Speech engines report the end of each spoken chunk instead of a running clock.
      a.addEventListener("chunkend", () => this.update());
      this.audio = a;
    }
    return this.audio;
  }

  private prefs() {
    return usePreferences.getState();
  }

  /** Zones that are spoken, in document reading order. */
  private buildQueue(): Item[] {
    const { pages, layouts } = useReader.getState();
    return pages
      .flatMap((p) => layouts[p.page_index]?.zones ?? [])
      .filter((z) => z.behavior === "READ_ALOUD" && z.words.length > 0)
      .sort((a, b) => a.order_index - b.order_index)
      .map((zone) => ({ zone }));
  }

  private lastIndex(item: Item) {
    return item.to ?? item.zone.words.length - 1;
  }

  private synth(zone: Zone): Promise<Synthesis> {
    const voice = this.prefs().ttsVoice;
    if (voice !== this.cacheVoice) {
      this.cache.clear();
      this.cacheVoice = voice;
    }
    let p = this.cache.get(zone.id);
    if (!p) {
      p = ttsApi.synthesize(zone.id, voice);
      p.catch(() => this.cache.delete(zone.id));
      this.cache.set(zone.id, p);
    }
    return p;
  }

  /** Start reading at a zone (and optionally a word); defaults to the first zone. */
  async start(zoneId?: string, wordId?: string) {
    await useReader.getState().loadAllLayouts();
    this.queue = this.buildQueue();
    useTts.setState({ scope: "document" });
    if (!this.queue.length) {
      useTts.setState({ status: "idle", error: "There is no text set to Read aloud in this document." });
      return;
    }
    let idx = zoneId ? this.queue.findIndex((it) => it.zone.id === zoneId) : 0;
    if (idx < 0) {
      // Clicked zone is Silent/Ignore: start at the next spoken zone after it.
      const all = useReader.getState().layouts;
      const target = Object.values(all).flatMap((l) => l.zones).find((z) => z.id === zoneId);
      idx = target ? this.queue.findIndex((it) => it.zone.order_index > target.order_index) : 0;
      wordId = undefined;
      if (idx < 0) return;
    }
    await this.playAt(idx, wordId);
  }

  /**
   * Read only some words: a selection, or every highlight in reading order. Silent and
   * Ignore zones are still read here because the reader chose these words explicitly.
   */
  async startRanges(ranges: WordRange[], scope: "selection" | "highlights") {
    this.stop();
    this.queue = ranges.filter((r) => r.zone.words.length).map((r) => ({ zone: r.zone, from: r.from, to: r.to }));
    if (!this.queue.length) {
      useTts.setState({
        status: "idle",
        error: scope === "highlights" ? "There are no highlights to read." : "Nothing is selected.",
      });
      return;
    }
    useTts.setState({ scope });
    await this.playAt(0);
  }

  private async playAt(idx: number, wordId?: string) {
    const gen = ++this.generation;
    this.cancelTimers();
    this.pos = idx;
    const item = this.queue[idx];
    if (!item) return this.finish();
    const zone = item.zone;
    if (!wordId && item.from !== undefined) wordId = zone.words[item.from]?.id;
    useTts.setState({ status: "loading", zoneId: zone.id, error: null });
    let synth: Synthesis;
    try {
      synth = await this.synth(zone);
    } catch (e) {
      if (gen !== this.generation) return;
      useTts.setState({ status: "idle", error: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (gen !== this.generation) return; // superseded by another action

    const index = new Map(zone.words.map((w, i) => [w.id, i]));
    this.current = { zone, synth, wordIndex: synth.timings.map((t) => (t.word_id ? index.get(t.word_id) ?? -1 : -1)) };
    this.wordIdx = -1;
    this.pausedAtBoundary = -1;
    this.minIdx = 0;
    this.rangeEnd = Infinity;
    if (item.to !== undefined) {
      const last = this.current.wordIndex.lastIndexOf(item.to);
      if (last >= 0) this.rangeEnd = synth.timings[last].end_ts;
    }

    const { ttsPitch } = this.prefs();
    const a = this.el();
    a.src = `${synth.audio_url}${ttsPitch ? `?pitch=${ttsPitch}` : ""}`;
    a.stopAfter = (i) => {
      const { readingMode, readingUnit } = this.prefs();
      if (i >= this.lastIndex(item)) return true;
      if (readingMode === "continuous") return false;
      return boundaryAfter(readingMode === "word_by_word" ? "word" : readingUnit, zone, i, this.queue[idx + 1]?.zone);
    };
    this.applyRate();
    if (wordId) {
      const t = synth.timings.find((x) => x.word_id === wordId);
      if (t) {
        // Seeking before metadata loads is ignored by some browsers.
        if (a.readyState < 1) {
          await new Promise<void>((resolve) => a.addEventListener("loadedmetadata", () => resolve(), { once: true }));
          if (gen !== this.generation) return;
        }
        a.currentTime = t.start_ts / pitchFactor(ttsPitch) + 0.001;
        this.minIdx = synth.timings.indexOf(t);
      }
    }
    useTts.setState({ estimated: synth.estimated });
    try {
      await a.play();
    } catch (e) {
      useTts.setState({ status: "paused", error: e instanceof Error ? e.message : String(e) });
      return;
    }
    useTts.setState({ status: "playing" });
    this.loop();
    const next = this.queue[idx + 1];
    if (next && next.zone.id !== zone.id) void this.synth(next.zone).catch(() => undefined); // prefetch
  }

  private applyRate() {
    if (!this.audio) return;
    const { ttsRate, ttsPitch } = this.prefs();
    this.audio.playbackRate = Math.min(16, Math.max(0.25, ttsRate / pitchFactor(ttsPitch)));
  }

  private loop = () => {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      this.update();
      if (useTts.getState().status === "playing") this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  };

  /** Map currentTime → active word; handle self-paced / word-by-word boundaries. */
  private update() {
    const cur = this.current;
    const a = this.audio;
    if (!cur || !a) return;
    const t = a.currentTime * pitchFactor(this.prefs().ttsPitch);
    if (t >= this.rangeEnd) {
      // End of a ranged item: behave like the audio ended.
      this.rangeEnd = Infinity;
      a.pause();
      void this.onEnded();
      return;
    }
    const timings = cur.synth.timings;
    // Binary search: last timing whose start <= t
    let lo = 0;
    let hi = timings.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (timings[mid].start_ts <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found !== this.wordIdx) {
      this.wordIdx = found;
      const wi = found >= 0 ? cur.wordIndex[found] : -1;
      const w = wi >= 0 ? cur.zone.words[wi] : null;
      useTts.setState({
        wordId: w?.id ?? null,
        sentence: w?.sentence_index ?? null,
        line: w?.line_index ?? null,
      });
    }

    const { readingMode, readingUnit } = this.prefs();
    if (readingMode === "continuous" || found < this.minIdx || found === this.pausedAtBoundary) return;
    const wi = cur.wordIndex[found];
    if (wi < 0 || t < timings[found].end_ts) return;
    const unit = readingMode === "word_by_word" ? "word" : readingUnit;
    const isLastWord = wi >= this.lastIndex(this.queue[this.pos]);
    if (isLastWord) return; // item end is handled by onEnded
    if (!boundaryAfter(unit, cur.zone, wi, this.queue[this.pos + 1]?.zone)) return;
    this.pausedAtBoundary = found;
    a.pause();
    if (readingMode === "word_by_word") {
      useTts.setState({ status: "waiting" });
      this.resumeTimer = window.setTimeout(() => void this.resume(), (WORD_GAP_S / this.prefs().ttsRate) * 1000);
    } else {
      useTts.setState({ status: "waiting" });
    }
  }

  private async onEnded() {
    const cur = this.current;
    if (!cur) return;
    const { readingMode, readingUnit } = this.prefs();
    const next = this.queue[this.pos + 1];
    if (!next) return this.finish();
    const lastIdx = this.lastIndex(this.queue[this.pos]);
    const pauseHere =
      readingMode === "word_by_word" ||
      (readingMode === "self_paced" && boundaryAfter(readingUnit, cur.zone, lastIdx, next.zone));
    if (pauseHere) {
      useTts.setState({ status: "waiting" });
      this.pausedAtBoundary = Number.MAX_SAFE_INTEGER; // resume() moves to the next zone
      if (readingMode === "word_by_word") {
        this.resumeTimer = window.setTimeout(() => void this.resume(), (WORD_GAP_S / this.prefs().ttsRate) * 1000);
      }
      return;
    }
    await this.playAt(this.pos + 1);
  }

  private finish() {
    this.cancelTimers();
    this.current = null;
    useTts.setState({ status: "idle", zoneId: null, wordId: null, sentence: null, line: null, scope: "document" });
  }

  private cancelTimers() {
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.resumeTimer);
  }

  async resume() {
    window.clearTimeout(this.resumeTimer);
    const a = this.audio;
    if (!this.current || !a) return this.start();
    if (a.ended || this.pausedAtBoundary === Number.MAX_SAFE_INTEGER) return this.playAt(this.pos + 1);
    this.applyRate();
    await a.play();
    useTts.setState({ status: "playing" });
    this.loop();
  }

  pause() {
    this.cancelTimers();
    this.audio?.pause();
    if (this.current) useTts.setState({ status: "paused" });
  }

  async toggle() {
    const s = useTts.getState().status;
    if (s === "playing" || s === "loading") return this.pause();
    if (s === "paused" || s === "waiting") return this.resume();
    const sel = useReader.getState().selected[0];
    return this.start(sel);
  }

  stop() {
    this.generation++;
    this.audio?.pause();
    if (this.audio) this.audio.removeAttribute("src");
    this.finish();
  }

  async skip(delta: number) {
    if (!this.queue.length) return this.start();
    const idx = Math.min(Math.max(this.pos + delta, 0), this.queue.length - 1);
    await this.playAt(idx);
  }

  /** Live speed change (no re-synthesis). */
  setRate() {
    this.applyRate();
  }

  /** Pitch or voice change: reload the current zone at the current word. */
  async reload() {
    const s = useTts.getState();
    if (!this.current || s.status === "idle") {
      this.cache.clear();
      return;
    }
    this.cache.clear();
    const wasPaused = s.status !== "playing";
    await this.playAt(this.pos, s.wordId ?? undefined);
    if (wasPaused) this.pause();
  }

  /** Document changed: forget everything. */
  reset() {
    this.stop();
    this.queue = [];
    this.cache.clear();
  }
}

export const readAloud = new ReadAloudController();
