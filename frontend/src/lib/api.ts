/**
 * Typed client for the FastAPI backend (proxied at /api by next.config.ts).
 * Keep in sync with backend/app/api/schemas.py and CLAUDE.md §5.
 */

import { apiFetch } from "@/lib/platform";

export type DocumentStatus = "pending" | "processing" | "ready" | "failed";
export type ZoneBehavior = "READ_ALOUD" | "SILENT" | "IGNORE";
export type ZoneKind =
  | "paragraph"
  | "heading"
  | "list_item"
  | "table"
  | "figure"
  | "equation"
  | "caption"
  | "page_header"
  | "page_footer"
  | "footnote"
  | "code";
export type BBox = [number, number, number, number];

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
  status: DocumentStatus;
  created_at: string;
  updated_at: string;
  /** Title of the original when this document is a translation. */
  translated_from: string | null;
}

export interface DocumentDetail extends DocumentSummary {
  source_uri: string | null;
  error: string | null;
  meta: {
    layout_engine?: "pymupdf" | "docling" | "reflow";
    needs_ocr?: number[];
    approximate_word_boxes?: boolean;
    original_filename?: string;
  } & Record<string, unknown>;
  has_pdf: boolean;
}

export interface PageInfo {
  id: string;
  page_index: number;
  width: number;
  height: number;
  rotation: number;
  ocr_applied: boolean;
}

interface Boxed {
  x0: number | null;
  y0: number | null;
  x1: number | null;
  y1: number | null;
}

export interface Word extends Boxed {
  id: string;
  order_index: number;
  line_index: number;
  sentence_index: number;
  char_start: number;
  char_end: number;
  text: string;
}

export interface Zone extends Boxed {
  id: string;
  page_id: string;
  order_index: number;
  kind: ZoneKind;
  behavior: ZoneBehavior;
  heading_level: number | null;
  text: string;
  user_edited: boolean;
  words: Word[];
}

export interface PageLayout {
  page: PageInfo;
  zones: Zone[];
}

export interface SearchHit {
  zone_id: string;
  document_id: string;
  page_index: number;
  snippet: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api${path}`, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function bboxOf(b: Boxed): BBox | null {
  if (b.x0 === null || b.y0 === null || b.x1 === null || b.y1 === null) return null;
  return [b.x0, b.y0, b.x1, b.y1];
}

export const api = {
  health: () => request<HealthResponse>("/health"),
  documents: () => request<DocumentSummary[]>("/documents"),
  document: (id: string) => request<DocumentDetail>(`/documents/${id}`),
  importDocument: (file: File, language = "en") => {
    const form = new FormData();
    form.append("file", file);
    form.append("language", language);
    return request<DocumentDetail>("/documents/import", { method: "POST", body: form });
  },
  reprocess: (id: string) => request<DocumentDetail>(`/documents/${id}/reprocess`, { method: "POST" }),
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  fileUrl: (id: string) => `/api/documents/${id}/file`,
  downloadUrl: (id: string) => `/api/documents/${id}/download`,
  pages: (id: string) => request<PageInfo[]>(`/documents/${id}/pages`),
  layout: (id: string, pageIndex: number) =>
    request<PageLayout>(`/documents/${id}/pages/${pageIndex}/layout`),
  search: (q: string) => request<SearchHit[]>(`/search?q=${encodeURIComponent(q)}`),

  createZone: (pageId: string, bbox: BBox, behavior: ZoneBehavior = "READ_ALOUD") =>
    request<Zone>("/zones", json("POST", { page_id: pageId, bbox, behavior })),
  updateZone: (
    id: string,
    patch: Partial<{ behavior: ZoneBehavior; kind: ZoneKind; heading_level: number; bbox: BBox }>,
  ) => request<Zone>(`/zones/${id}`, json("PATCH", patch)),
  deleteZone: (id: string) => request<void>(`/zones/${id}`, { method: "DELETE" }),
  mergeZones: (ids: string[]) => request<Zone>("/zones/merge", json("POST", { zone_ids: ids })),
  splitZone: (id: string, atWordId: string) =>
    request<Zone[]>(`/zones/${id}/split`, json("POST", { at_word_id: atWordId })),
  reorderZones: (pageId: string, ids: string[]) =>
    request<Zone[]>("/zones/reorder", json("POST", { page_id: pageId, zone_ids: ids })),
};

// ------------------------------------------------------- document translation

export interface TranslationLanguage {
  code: string;
  label: string;
  english: string;
}

export interface TranslationJob {
  id: string;
  document_id: string;
  target_language: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  provider: AIProviderName;
  model: string;
  done: number;
  total: number;
  error: string | null;
  result_document_id: string | null;
}

export interface Translations {
  /** The original first, then its finished translations. */
  documents: { id: string; title: string; language: string; original: boolean }[];
  jobs: TranslationJob[];
  /** Passages left in the original language in this document. */
  kept_original: number;
}

export const translationApi = {
  languages: () => request<TranslationLanguage[]>("/translation/languages"),
  of: (documentId: string) => request<Translations>(`/documents/${documentId}/translations`),
  start: (documentId: string, language: string, provider?: AIProviderName) =>
    request<TranslationJob>(`/documents/${documentId}/translate`, json("POST", { language, provider: provider ?? null })),
  job: (id: string) => request<TranslationJob>(`/translations/${id}`),
  cancel: (id: string) => request<TranslationJob>(`/translations/${id}/cancel`, { method: "POST" }),
};

// ------------------------------------------------------------------- bookmarks

export interface Bookmark {
  id: string;
  document_id: string;
  document_title: string;
  page_index: number;
  zone_id: string | null;
  /** 0–1, share of the page height. */
  y: number | null;
  label: string;
  snippet: string;
  created_at: string;
}

export const bookmarksApi = {
  list: (documentId?: string) => request<Bookmark[]>(`/bookmarks${qs({ document_id: documentId })}`),
  add: (b: { document_id: string; page_index: number; zone_id: string | null; y: number | null }) =>
    request<Bookmark>("/bookmarks", json("POST", b)),
  rename: (id: string, label: string) => request<Bookmark>(`/bookmarks/${id}`, json("PATCH", { label })),
  remove: (id: string) => request<void>(`/bookmarks/${id}`, { method: "DELETE" }),
};

// ------------------------------------------------------------------- TTS & settings

export interface Voice {
  id: string; // "<engine>:<voice>"
  name: string;
  engine: string;
  language: string;
  gender: string | null;
  description: string | null;
}

export interface EngineStatus {
  name: string;
  label: string;
  local: boolean;
  available: boolean;
  reason: string | null;
}

export interface VoicesResponse {
  engines: EngineStatus[];
  voices: Voice[];
  default_voice: string | null;
}

export interface Timing {
  word_id: string | null;
  token: string;
  start_ts: number;
  end_ts: number;
}

export interface Synthesis {
  render_id?: string;
  zone_id?: string;
  voice: string;
  audio_url: string;
  duration_s: number;
  estimated: boolean;
  timings: Timing[];
}

export interface SecretStatus {
  name: string;
  configured: boolean;
  source: "env" | "keyring" | "file" | null;
  hint: string | null;
  read_only: boolean;
}

export interface TTSPrefs {
  voice: string | null;
  gemini_model: string | null;
  gemini_style: string | null;
}

export type ExportFormat = "mp3" | "m4b" | "wav";

export const ttsApi = {
  voices: () => request<VoicesResponse>("/tts/voices"),
  synthesize: (zoneId: string, voice?: string | null) =>
    request<Synthesis>("/tts/synthesize", json("POST", { zone_id: zoneId, voice: voice || null })),
  speak: (text: string, voice?: string | null, language = "en") =>
    request<Synthesis>("/tts/speak", json("POST", { text, voice: voice || null, language })),
  export: async (body: {
    document_id: string;
    format: ExportFormat;
    voice?: string | null;
    rate: number;
    pitch: number;
    pages?: [number, number];
  }): Promise<{ blob: Blob; filename: string }> => {
    const res = await apiFetch("/api/tts/export", json("POST", body));
    if (!res.ok) {
      const detail = await res.json().catch(() => ({ detail: res.statusText }));
      throw new ApiError(res.status, detail.detail ?? res.statusText);
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const filename = /filename="([^"]+)"/.exec(cd)?.[1] ?? `export.${body.format}`;
    return { blob: await res.blob(), filename };
  },
};

export const settingsApi = {
  keys: () => request<SecretStatus[]>("/settings/keys"),
  putKey: (name: string, value: string) => request<SecretStatus>(`/settings/keys/${name}`, json("PUT", { value })),
  deleteKey: (name: string) => request<SecretStatus>(`/settings/keys/${name}`, { method: "DELETE" }),
  testKey: (name: string) => request<{ ok: boolean; message: string }>(`/settings/keys/${name}/test`, { method: "POST" }),
  tts: () => request<TTSPrefs>("/settings/tts"),
  putTts: (prefs: Partial<TTSPrefs>) => request<TTSPrefs>("/settings/tts", json("PUT", prefs)),
};

// ------------------------------------------------------------------- annotations

export type AnnotationType =
  | "highlight"
  | "circle"
  | "strike"
  | "sticky_note"
  | "text_box"
  | "bubble_note"
  | "footnote"
  | "voice_note";

export type QuestionType = "multiple_choice" | "true_false" | "matching" | "short_answer" | "essay";
export type NoteColor = "yellow" | "pink" | "blue" | "green" | "orange" | "purple";

export interface Anchor {
  rects: BBox[];
  word_ids: string[];
  point?: [number, number];
}

export interface BubbleBody {
  question_type: QuestionType;
  prompt: string;
  choices: string[];
  answer: number | boolean | string[] | null;
  pairs: [string, string][];
  explanation: string;
}

export interface Annotation {
  id: string;
  document_id: string;
  page_index: number;
  type: AnnotationType;
  color_key: string | null;
  quoted_text: string | null;
  anchor: Anchor;
  // Shape depends on `type`; see CLAUDE.md §4.
  body: Record<string, unknown>;
  tags: string[];
  has_audio: boolean;
  created_at: string;
  updated_at: string;
}

export interface HighlightColor {
  key: string;
  label: string;
  color: string;
  tool: "highlight" | "circle";
  order_index: number;
}

export interface StudyOutline {
  document_id: string;
  title: string;
  groups: {
    color_key: string | null;
    label: string;
    color: string | null;
    items: { annotation_id: string; page_index: number; text: string; note: string; type: string }[];
  }[];
  markdown: string;
}

export interface NewAnnotation {
  document_id: string;
  page_index: number;
  type: AnnotationType;
  color_key?: string | null;
  anchor: Partial<Anchor>;
  body?: Record<string, unknown>;
}

export const annotationsApi = {
  list: (documentId: string) => request<Annotation[]>(`/documents/${documentId}/annotations`),
  /** The document's PDF with every mark as a real PDF annotation (the original is untouched). */
  annotatedPdf: async (documentId: string): Promise<{ blob: Blob; filename: string; count: number }> => {
    const res = await apiFetch(`/api/documents/${documentId}/annotated.pdf`);
    if (!res.ok) {
      const detail = await res.json().catch(() => ({ detail: res.statusText }));
      throw new ApiError(res.status, detail.detail ?? res.statusText);
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const filename = /filename="([^"]+)"/.exec(cd)?.[1] ?? "annotated.pdf";
    return { blob: await res.blob(), filename, count: Number(res.headers.get("x-annotation-count") ?? 0) };
  },
  create: (a: NewAnnotation) => request<Annotation>("/annotations", json("POST", a)),
  update: (id: string, patch: Partial<Pick<Annotation, "color_key" | "body" | "tags">> & { anchor?: Partial<Anchor> }) =>
    request<Annotation>(`/annotations/${id}`, json("PATCH", patch)),
  remove: (id: string) => request<void>(`/annotations/${id}`, { method: "DELETE" }),
  uploadAudio: (id: string, blob: Blob, durationS: number) => {
    const form = new FormData();
    const ext = blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm";
    form.append("file", blob, `note.${ext}`);
    return request<Annotation>(`/annotations/${id}/audio?duration_s=${durationS.toFixed(2)}`, {
      method: "POST",
      body: form,
    });
  },
  audioUrl: (id: string, version: string) => `/api/annotations/${id}/audio?v=${encodeURIComponent(version)}`,
  check: (id: string, response: unknown) =>
    request<{ graded: boolean; correct: boolean | null; explanation: string | null }>(
      `/annotations/${id}/check`,
      json("POST", { response }),
    ),
  outline: (documentId: string, colors: string[] = []) => {
    const q = colors.map((c) => `color=${encodeURIComponent(c)}`).join("&");
    return request<StudyOutline>(`/documents/${documentId}/study-outline${q ? `?${q}` : ""}`);
  },
  colors: () => request<HighlightColor[]>("/highlight-colors"),
  updateColor: (key: string, patch: { label?: string; color?: string }) =>
    request<HighlightColor>(`/highlight-colors/${key}`, json("PATCH", patch)),
};

// ------------------------------------------------------------------- study tools

export interface LookupResult {
  term: string;
  language: string;
  syllables: string[];
  phonetic: string | null;
  /** wiktionary | cmudict | espeak-ng */
  phonetic_source?: string | null;
  simple_definition: string | null;
  definitions: { pos: string; text: string; examples: string[] }[];
  synonyms: string[];
  translation: string | null;
  translation_language: string | null;
  icon: string | null;
  sources: string[];
  notice: string | null;
}

export interface ReferenceStatus {
  syllables: boolean;
  phonetic: boolean;
  phonetic_languages?: string;
  dictionaries?: Record<string, boolean>;
  wordnet: boolean;
  wordnet_reason: string | null;
  cloud: boolean;
}

export interface CalcResult {
  value: number | null;
  display: string;
  spoken: string;
  expression_spoken: string;
  error: string | null;
}

export interface CornellRow {
  id: string;
  cue: string;
  note: string;
  source: { annotation_id?: string; page_index?: number } | null;
}

export interface CornellNote {
  id: string;
  document_id: string | null;
  title: string;
  rows: CornellRow[];
  summary: string;
  created_at: string;
  updated_at: string;
}

export interface VocabEntry {
  id: string;
  document_id: string | null;
  annotation_id: string | null;
  term: string;
  language: string;
  definition: string | null;
  translation: string | null;
  translation_language: string | null;
  syllables: string[];
  phonetic: string | null;
  synonyms: string[];
  icon: string | null;
  page_index: number | null;
  created_at: string;
  updated_at: string;
}

const qs = (params: Record<string, string | number | boolean | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const studyApi = {
  referenceStatus: () => request<ReferenceStatus>("/reference/status"),
  lookup: (p: { term: string; language?: string; context?: string; translate_to?: string; cloud?: boolean }) =>
    request<LookupResult>(`/reference/lookup${qs(p)}`),
  calculate: (expression: string, language = "en") =>
    request<CalcResult>("/calculator/evaluate", json("POST", { expression, language })),

  cornellList: (documentId?: string) => request<CornellNote[]>(`/cornell${qs({ document_id: documentId })}`),
  cornellCreate: (body: { document_id?: string | null; title?: string; from_annotations?: boolean; colors?: string[] }) =>
    request<CornellNote>("/cornell", json("POST", body)),
  cornell: (id: string) => request<CornellNote>(`/cornell/${id}`),
  cornellUpdate: (id: string, patch: Partial<Pick<CornellNote, "title" | "rows" | "summary">>) =>
    request<CornellNote>(`/cornell/${id}`, json("PATCH", patch)),
  cornellSync: (id: string) => request<CornellNote>(`/cornell/${id}/sync`, { method: "POST" }),
  cornellDelete: (id: string) => request<void>(`/cornell/${id}`, { method: "DELETE" }),
  cornellExportUrl: (id: string) => `/api/cornell/${id}/export`,

  vocabList: (documentId?: string) => request<VocabEntry[]>(`/vocabulary${qs({ document_id: documentId })}`),
  vocabCreate: (body: {
    term: string;
    document_id?: string | null;
    annotation_id?: string | null;
    page_index?: number | null;
    language?: string;
    context?: string;
    translate_to?: string;
    cloud?: boolean;
  }) => request<VocabEntry>("/vocabulary", json("POST", body)),
  vocabFromAnnotations: (body: { document_id: string; color_key?: string; translate_to?: string; cloud?: boolean }) =>
    request<VocabEntry[]>("/vocabulary/from-annotations", json("POST", body)),
  vocabUpdate: (id: string, patch: Partial<Omit<VocabEntry, "id" | "created_at" | "updated_at">>) =>
    request<VocabEntry>(`/vocabulary/${id}`, json("PATCH", patch)),
  vocabDelete: (id: string) => request<void>(`/vocabulary/${id}`, { method: "DELETE" }),
  vocabExportUrl: (documentId: string | undefined, format: "md" | "csv") =>
    `/api/vocabulary/export${qs({ document_id: documentId, format })}`,
};

// ------------------------------------------------------------------- writing studio

export type NodeShape = "rounded" | "pill" | "rectangle" | "diamond" | "circle" | "note";
export type NodeColor = "blue" | "orange" | "green" | "pink" | "purple" | "yellow";

export interface IdeaData {
  label: string;
  shape: NodeShape;
  color: NodeColor;
  notes: string;
  collapsed: boolean;
  [key: string]: unknown;
}

export interface MapNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: IdeaData;
  [key: string]: unknown;
}

export interface MapEdge {
  id: string;
  source: string;
  target: string;
  [key: string]: unknown;
}

export interface OutlineItem {
  id: string;
  node_id: string | null;
  text: string;
  notes: string;
  children: OutlineItem[];
}

export interface MindMapSummary {
  id: string;
  title: string;
  template: string | null;
  created_at: string;
  updated_at: string;
}

export interface MindMap extends MindMapSummary {
  nodes: MapNode[];
  edges: MapEdge[];
  outline: OutlineItem[];
  draft_markdown: string;
  topic_words: string[];
}

export interface Prediction {
  word: string;
  source: "your writing" | "topic" | "dictionary" | "common" | "ai" | string;
}

export interface SpellIssue {
  start: number;
  end: number;
  word: string;
  kind: "spelling" | "repeated";
  suggestions: string[];
}

export interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export interface Csl {
  type?: string;
  title?: string;
  author?: CslName[];
  issued?: { "date-parts": number[][] };
  "container-title"?: string;
  publisher?: string;
  volume?: string;
  issue?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  edition?: string;
  [key: string]: unknown;
}

export interface Citation {
  id: string;
  document_id: string | null;
  csl: Csl;
  bibtex_key: string | null;
  formatted: { apa: string; mla: string; bibtex: string; apa_in_text: string; mla_in_text: string };
  created_at: string;
  updated_at: string;
}

export const writingApi = {
  templates: (language = "en") => request<{ key: string; label: string }[]>(`/mindmaps/templates${qs({ language })}`),
  list: () => request<MindMapSummary[]>("/mindmaps"),
  create: (body: { title?: string; template: string; language?: string }) =>
    request<MindMap>("/mindmaps", json("POST", body)),
  get: (id: string) => request<MindMap>(`/mindmaps/${id}`),
  update: (
    id: string,
    patch: Partial<Pick<MindMap, "title" | "nodes" | "edges" | "outline" | "draft_markdown" | "topic_words">>,
  ) => request<MindMap>(`/mindmaps/${id}`, json("PATCH", patch)),
  remove: (id: string) => request<void>(`/mindmaps/${id}`, { method: "DELETE" }),
  toOutline: (id: string) => request<MindMap>(`/mindmaps/${id}/outline`, { method: "POST" }),
  scaffold: (id: string) => request<{ markdown: string }>(`/mindmaps/${id}/scaffold`),
  exportUrl: (id: string, part: "all" | "outline" | "draft" = "all") => `/api/mindmaps/${id}/export${qs({ part })}`,

  predict: (body: { text: string; language: string; mind_map_id?: string; limit?: number; cloud?: boolean }, signal?: AbortSignal) =>
    request<{ predictions: Prediction[]; offline_dictionary: boolean; notice: string | null }>("/writing/predict", {
      ...json("POST", body),
      signal,
    }),
  spellcheck: (body: { text: string; language: string; ignore?: string[] }) =>
    request<{ available: boolean; issues: SpellIssue[] }>("/writing/spellcheck", json("POST", body)),
  sttStatus: () => request<{ local: boolean; model: string; cloud: boolean }>("/stt/status"),
  transcribe: (blob: Blob, language: string) => {
    const form = new FormData();
    form.append("file", blob, "dictation.webm");
    form.append("language", language);
    return request<{ text: string; engine: string }>("/stt/transcribe", { method: "POST", body: form });
  },
};

export const citationsApi = {
  list: (documentId?: string) => request<Citation[]>(`/citations${qs({ document_id: documentId })}`),
  create: (csl: Csl, document_id?: string | null) => request<Citation>("/citations", json("POST", { csl, document_id })),
  fromDoi: (doi: string) => request<Citation>("/citations/doi", json("POST", { doi })),
  fromDocument: (document_id: string) => request<Citation>("/citations/from-document", json("POST", { document_id })),
  update: (id: string, patch: { csl?: Csl; bibtex_key?: string }) => request<Citation>(`/citations/${id}`, json("PATCH", patch)),
  remove: (id: string) => request<void>(`/citations/${id}`, { method: "DELETE" }),
  bibliography: (ids: string[], style: "apa" | "mla" | "bibtex") =>
    request<{ style: string; text: string }>("/citations/bibliography", json("POST", { ids, style })),
};

// ------------------------------------------------------------------- AI copilot

export type AIProviderName = "ollama" | "gemini" | "anthropic" | "openai";
export type AILevel = "simple" | "standard" | "detailed";

export interface AIRouteStatus {
  task: string;
  label: string;
  provider: AIProviderName;
  model: string;
  effective: { provider: AIProviderName; model: string; note: string | null } | null;
  error: string | null;
}

export interface AIStatus {
  providers: Record<AIProviderName, { available: boolean; local: boolean; reason: string | null }>;
  settings: { cloud_fallback: boolean };
  routes: AIRouteStatus[];
  defaults: { chat: Record<string, string>; embeddings: Record<string, string> };
  index: { zones: number; embedded: number };
}

export interface AICitation {
  n: number;
  zone_id: string;
  document_id: string;
  title: string;
  page_index: number;
  snippet: string;
  cited: boolean;
}

export interface AIAnswer {
  answer: string;
  citations: AICitation[];
  provider: AIProviderName;
  model: string;
  local: boolean;
  note: string | null;
  notice: string | null;
}

export interface QuizQuestion {
  page_index: number;
  word_ids: string[];
  quoted_text: string;
  body: {
    question_type: "multiple_choice" | "true_false" | "short_answer";
    prompt: string;
    choices: string[];
    answer: number | boolean | string[];
    explanation: string;
  };
}

export type WritingHelpAction = "feedback" | "clearer" | "next";

export const aiApi = {
  quiz: (body: { document_id: string; page_index: number | null; count: number; language: string; level: AILevel }) =>
    request<{ questions: QuizQuestion[]; provider: AIProviderName; model: string; local: boolean; note: string | null }>(
      "/ai/quiz",
      json("POST", body),
    ),
  explainPicture: (body: { document_id: string; page_index: number; bbox: BBox; language: string; level: AILevel }) =>
    request<AIAnswer>("/ai/explain-picture", json("POST", body)),
  writingHelp: (body: { action: WritingHelpAction; text: string; language: string; level: AILevel }) =>
    request<AIAnswer>("/ai/writing-help", json("POST", body)),
  status: (documentId?: string) => request<AIStatus>(`/ai/status${qs({ document_id: documentId })}`),
  setRoute: (task: string, provider: AIProviderName, model: string) =>
    request<{ task: string }>(`/ai/routes/${task}`, json("PUT", { provider, model })),
  setSettings: (s: { cloud_fallback?: boolean }) => request<{ cloud_fallback: boolean }>("/ai/settings", json("PUT", s)),
  index: (documentId?: string) =>
    request<{ provider: string; model: string; embedded: number; total: number; note: string | null }>(
      "/ai/index",
      json("POST", { document_id: documentId ?? null }),
    ),
  ask: (body: {
    question: string;
    document_id?: string | null;
    history?: { role: "user" | "assistant"; content: string }[];
    language: string;
    level: AILevel;
  }) => request<AIAnswer>("/ai/ask", json("POST", body)),
  summarize: (body: { document_id?: string; page_index?: number | null; text?: string; language: string; level: AILevel }) =>
    request<AIAnswer>("/ai/summarize", json("POST", body)),
  explain: (body: { text: string; context?: string; language: string; level: AILevel }) =>
    request<AIAnswer>("/ai/explain", json("POST", body)),
};

// ------------------------------------------------------------ connectors (Step 5b)

export interface ExportOptions {
  documents: boolean;
  cornell: boolean;
  vocabulary: boolean;
  mindmaps: boolean;
  audio: boolean;
  originals: boolean;
}

export interface ObsidianStatus {
  vault_path: string | null;
  vault_ok: boolean;
  problem: string | null;
  last_export: { at: string; written: number; unchanged: number; conflicts: number } | null;
  /** Export on its own every N minutes; 0 = only by hand. */
  auto_minutes: number;
  auto_error: string | null;
}

export interface ObsidianExportResult {
  written: string[];
  unchanged: number;
  conflicts: string[];
  moved: string[];
}

export interface DriveStatus {
  client_configured: boolean;
  client_id_hint: string | null;
  connected: boolean;
  account: string | null;
  can_import: boolean;
  last_sync: { at: string; uploaded: number; unchanged: number; conflicts: number } | null;
}

export interface DriveSyncResult {
  uploaded: string[];
  unchanged: number;
  conflicts: string[];
  merged: string[];
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: string | null;
  modifiedTime: string | null;
}

export interface OPDSFeedInfo {
  id: string;
  url: string;
  title: string;
  username: string | null;
  has_password: boolean;
}

export interface OPDSAcquisition {
  href: string;
  type: string;
  title: string | null;
  size: number | null;
  importable: boolean;
  open_access: boolean;
}

export interface OPDSEntry {
  id: string;
  title: string;
  kind: "navigation" | "publication";
  href: string | null;
  authors: string[];
  summary: string | null;
  language: string | null;
  image: string | null;
  acquisitions: OPDSAcquisition[];
}

export interface OPDSFeedPage {
  url: string;
  title: string;
  entries: OPDSEntry[];
  next: string | null;
  previous: string | null;
  up: string | null;
  start: string | null;
  search: string | null;
  search_is_description: boolean;
}

export const connectorsApi = {
  obsidian: () => request<ObsidianStatus>("/connectors/obsidian"),
  setVault: (vault_path: string) => request<ObsidianStatus>("/connectors/obsidian", json("PUT", { vault_path })),
  exportObsidian: (options?: Partial<ExportOptions>, overwrite = false) =>
    request<ObsidianExportResult>("/connectors/obsidian/export", json("POST", { options: options ?? {}, overwrite })),
  setObsidianAuto: (minutes: number) => request<ObsidianStatus>("/connectors/obsidian/auto", json("PUT", { minutes })),
  zipUrl: "/api/connectors/obsidian/export.zip",

  drive: () => request<DriveStatus>("/connectors/gdrive"),
  setDriveClient: (client_json: string) => request<DriveStatus>("/connectors/gdrive/client", json("PUT", { client_json })),
  forgetDriveClient: () => request<DriveStatus>("/connectors/gdrive/client", { method: "DELETE" }),
  authorizeDrive: (origin: string, allow_import: boolean) =>
    request<{ url: string }>("/connectors/gdrive/authorize", json("POST", { origin, allow_import })),
  disconnectDrive: () => request<DriveStatus>("/connectors/gdrive", { method: "DELETE" }),
  syncDrive: (options?: Partial<ExportOptions>, overwrite = false) =>
    request<DriveSyncResult>("/connectors/gdrive/sync", json("POST", { options: options ?? {}, overwrite })),
  driveFiles: (q = "", pageToken?: string) =>
    request<{ files: DriveFile[]; next_page_token: string | null }>(`/connectors/gdrive/files${qs({ q, page_token: pageToken })}`),
  importFromDrive: (file_id: string, language: string) =>
    request<DocumentDetail>("/connectors/gdrive/import", json("POST", { file_id, language })),
};

export const opdsApi = {
  feeds: () => request<OPDSFeedInfo[]>("/opds/feeds"),
  suggested: () => request<{ title: string; url: string; description: string }[]>("/opds/suggested"),
  addFeed: (body: { url: string; title?: string; username?: string; password?: string }) =>
    request<OPDSFeedInfo>("/opds/feeds", json("POST", body)),
  removeFeed: (id: string) => request<void>(`/opds/feeds/${id}`, { method: "DELETE" }),
  browse: (url: string) => request<OPDSFeedPage>(`/opds/browse${qs({ url })}`),
  search: (url: string, q: string) => request<OPDSFeedPage>(`/opds/search${qs({ url, q })}`),
  importBook: (body: { href: string; title: string; authors: string[]; language: string | null; entry_id: string }) =>
    request<DocumentDetail>("/opds/import", json("POST", body)),
};

// --------------------------------------------------- profiles and sketches (Step 5c)

export interface AccommodationProfile {
  id: string;
  name: string;
  locked_features: string[];
  time_limit_minutes: number | null;
  reader_prefs: Record<string, unknown>;
  is_active: boolean;
}

export interface ActiveProfileState {
  profile: AccommodationProfile | null;
  locked: string[];
  ends_at: string | null;
  remaining_s: number | null;
  time_up: boolean;
  features: Record<string, string>;
}

export interface SketchSummary {
  id: string;
  title: string;
  document_id: string | null;
  updated_at: string;
}

export interface Sketch extends SketchSummary {
  scene: { elements?: unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> };
}

export const profilesApi = {
  list: () => request<AccommodationProfile[]>("/profiles"),
  active: () => request<ActiveProfileState>("/profiles/active"),
  create: (body: { name: string; password: string; locked_features: string[]; time_limit_minutes: number | null; reader_prefs: Record<string, unknown> }) =>
    request<AccommodationProfile>("/profiles", json("POST", body)),
  remove: (id: string) => request<void>(`/profiles/${id}`, { method: "DELETE" }),
  activate: (id: string) => request<ActiveProfileState>(`/profiles/${id}/activate`, { method: "POST" }),
  deactivate: (password: string) => request<ActiveProfileState>("/profiles/deactivate", json("POST", { password })),
};

export const sketchesApi = {
  list: () => request<SketchSummary[]>("/sketches"),
  get: (id: string) => request<Sketch>(`/sketches/${id}`),
  create: (title: string, document_id?: string | null) => request<Sketch>("/sketches", json("POST", { title, document_id: document_id ?? null })),
  update: (id: string, body: { title?: string; scene?: Sketch["scene"] }) => request<SketchSummary>(`/sketches/${id}`, json("PATCH", body)),
  remove: (id: string) => request<void>(`/sketches/${id}`, { method: "DELETE" }),
};
