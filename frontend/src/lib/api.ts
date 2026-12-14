/** Thin typed client for the FastAPI backend (proxied at /api by next.config.ts). */

export interface HealthResponse {
  status: string;
  version: string;
  fts5: boolean;
}

export interface DocumentSummary {
  id: string;
  title: string;
  author: string | null;
  language: string;
  source_type: string;
  page_count: number;
  status: "pending" | "processing" | "ready" | "failed";
  created_at: string;
  updated_at: string;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} on ${path}`);
  return (await res.json()) as T;
}

export const api = {
  health: () => getJson<HealthResponse>("/health"),
  documents: () => getJson<DocumentSummary[]>("/documents"),
};
