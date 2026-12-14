"""Audio helpers: WAV I/O, pitch shift, concatenation and ffmpeg encoding."""

from __future__ import annotations

import io
import shutil
import subprocess
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np


def to_wav_bytes(samples: np.ndarray, sample_rate: int) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def read_wav(path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(path)) as w:
        sr = w.getframerate()
        frames = w.readframes(w.getnframes())
    return np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0, sr


def pitch_factor(semitones: float) -> float:
    return float(2.0 ** (semitones / 12.0))


def pitch_shift(samples: np.ndarray, semitones: float) -> np.ndarray:
    """Resample so pitch rises by ``semitones`` (audio also gets shorter by the same factor).

    Playback compensates the tempo with ``playbackRate = rate / factor`` and
    ``preservesPitch``, and timings are divided by the factor.
    """
    if abs(semitones) < 1e-3 or len(samples) == 0:
        return samples
    r = pitch_factor(semitones)
    n_out = max(int(len(samples) / r), 1)
    x = np.arange(n_out, dtype=np.float64) * r
    return np.interp(x, np.arange(len(samples)), samples).astype(np.float32)


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


@dataclass
class Chapter:
    title: str
    start: float
    end: float


def _atempo_chain(rate: float) -> str:
    """ffmpeg's atempo accepts 0.5–2.0 per stage; chain stages for 0.5–3.5×."""
    stages = []
    while rate > 2.0:
        stages.append(2.0)
        rate /= 2.0
    while rate < 0.5:
        stages.append(0.5)
        rate /= 0.5
    stages.append(rate)
    return ",".join(f"atempo={s:.4f}" for s in stages)


def encode(
    samples: np.ndarray,
    sample_rate: int,
    fmt: str,
    out_path: Path,
    *,
    title: str,
    author: str | None = None,
    chapters: list[Chapter] | None = None,
    rate: float = 1.0,
) -> Path:
    """Write ``wav`` directly, or ``mp3``/``m4b`` through ffmpeg (with chapter markers)."""
    if fmt == "wav" and abs(rate - 1.0) < 1e-3:
        out_path.write_bytes(to_wav_bytes(samples, sample_rate))
        return out_path
    if not ffmpeg_available():
        raise RuntimeError("ffmpeg is required for MP3/M4B export. Install ffmpeg and retry.")
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "in.wav"
        src.write_bytes(to_wav_bytes(samples, sample_rate))
        meta = Path(tmp) / "meta.txt"
        lines = [";FFMETADATA1", f"title={_esc(title)}"]
        if author:
            lines.append(f"artist={_esc(author)}")
        for ch in chapters or []:
            lines += [
                "[CHAPTER]",
                "TIMEBASE=1/1000",
                f"START={int(ch.start / rate * 1000)}",
                f"END={int(ch.end / rate * 1000)}",
                f"title={_esc(ch.title)}",
            ]
        meta.write_text("\n".join(lines) + "\n", encoding="utf-8")
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src)]
        cmd += ["-i", str(meta), "-map_metadata", "1", "-map_chapters", "1"]
        if abs(rate - 1.0) >= 1e-3:
            cmd += ["-filter:a", _atempo_chain(rate)]
        if fmt == "mp3":
            cmd += ["-codec:a", "libmp3lame", "-q:a", "4", "-id3v2_version", "3"]
        elif fmt == "m4b":
            cmd += ["-codec:a", "aac", "-b:a", "64k", "-f", "mp4"]
        elif fmt != "wav":
            raise ValueError(f"Unsupported format {fmt}")
        cmd.append(str(out_path))
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg failed: {proc.stderr.strip()[:300]}")
    return out_path


def _esc(value: str) -> str:
    return "".join("\\" + c if c in "=;#\\\n" else c for c in value)
