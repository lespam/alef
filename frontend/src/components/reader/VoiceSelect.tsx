"use client";

import { languageName, useVoices } from "@/lib/hooks/useVoices";

/** Voice picker grouped by engine. Voices of unavailable engines are disabled. */
export function VoiceSelect({
  value,
  onChange,
  id,
  className = "",
  allowDefault = true,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  id?: string;
  className?: string;
  allowDefault?: boolean;
}) {
  const { data } = useVoices();
  if (!data) return <span className="text-sm text-ink-muted">Loading voices…</span>;
  return (
    <select
      id={id}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={`rounded-md border border-line bg-elevated px-2 py-1.5 text-sm ${className}`}
    >
      {allowDefault && <option value="">Default{data.default_voice ? ` (${data.default_voice.split(":")[1]})` : ""}</option>}
      {data.engines.map((e) => (
        <optgroup key={e.name} label={e.available ? e.label : `${e.label} (unavailable)`}>
          {data.voices
            .filter((v) => v.engine === e.name)
            .map((v) => (
              <option key={v.id} value={v.id} disabled={!e.available}>
                {v.name} · {languageName(v.language)}
                {v.description ? ` · ${v.description}` : ""}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
