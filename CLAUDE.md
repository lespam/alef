# CLAUDE.md — LuminaRead

LuminaRead is a **local-first** assistive literacy, active reading, research and
scaffolded writing app. Target: full functional parity with Kurzweil 3000, a calm
editorial UI, a hybrid local/cloud AI copilot, and Google Drive + Obsidian connectors.

Read this file before changing code. Keep it current when you change architecture,
schema, commands or tokens.

---

## 1. Repository layout

```
backend/      Python 3.11+, FastAPI, async SQLAlchemy, SQLite (+FTS5)
  app/
    main.py       FastAPI app factory, CORS, lifespan (mkdir data dirs, init DB, seed)
    config.py     Settings (env prefix LUMINA_), see backend/.env.example
    db.py         Async engine, SessionLocal, init_db() (ORM tables + FTS5), get_session
    models.py     ALL ORM models and enums (single module, see §4)
    seed.py       Idempotent defaults: highlight palette, AI routes
    api/          One router module per feature area, mounted under /api
                  (deps.py: Session alias; schemas.py: all Pydantic models)
    services/     Business logic, no FastAPI imports:
      layout.py         pure helpers: RawWord/RawZone/PageLayout, build_words, assign_words,
                        running-head detection
      pdf_extract.py    PyMuPDF words + column-aware blocks (+ Tesseract OCR if present)
      docling_layout.py Docling regions/reading order merged with PyMuPDF words (optional)
      text_extract.py   TXT/MD/HTML/DOCX → virtual pages (stdlib only)
      ingest.py         store upload → convert to PDF → layout → persist → FTS
      zones.py          Zone Editor ops (draw, resize/move, merge, split, reorder, delete)
      search_index.py   zone_fts maintenance + safe FTS5 search
      pdf_export.py     annotated PDF export: marks/notes → PyMuPDF annotations on a copy
      annotations.py    body models per type, anchor resolution (word_ids → rects + quoted
                        text), bubble grading, study-outline extraction
      study.py          Cornell rows from annotations, Markdown export; vocabulary export
      reference.py      dictionary: Pyphen syllables, IPA (Wiktionary → CMU → espeak-ng),
                        WordNet (wn, own thread), Wiktionary es/fr + optional Gemini
      wiktionary.py     offline es/fr dictionaries from kaikki.org extracts → SQLite
      writing.py        mind-map templates, graph → outline, outline → draft scaffold
      prediction.py     word prediction (own bigrams + topic words + wordfreq) and
                        spell-check (pyspellchecker + repeated words)
      citations.py      CSL-JSON → APA 7 / MLA 9 / BibTeX, DOI lookup (doi.org, Crossref)
      stt.py            dictation: faster-whisper (local, `stt` extra) → Gemini audio
      gemini_text.py    Gemini structured JSON (Interactions API, response_format schema)
      calculator.py     safe arithmetic parser (no eval) + spoken wording (en/es)
      secrets.py        API keys: env → OS keyring → data/secrets.json (0600); never in DB
      tts/              base (engine protocol), kokoro_engine, gemini_engine (Interactions
                        API), timing (token↔word alignment / estimation), audio (WAV, pitch,
                        ffmpeg MP3/M4B + chapters), service (registry, cache, export)
      ai/               providers (native httpx adapters: Ollama, Gemini, Anthropic, OpenAI;
                        chat + embeddings), routing (per-task route + local→cloud fallback),
                        rag (FTS5 + vector hybrid retrieval, RRF, indexing, prompts),
                        study_ai (practice questions, picture explanations, writing help)
      languages.py      98 language names (word translation, AI answers)
      clips.py          article HTML from the extension → clean blocks / HTML / Markdown
      translation/      whole-document translation: segments (inline tags), engine (prompts,
                        retries), pdf_layout (paragraphs + styles from geometry), pdf_render
                        (typesetting, erase, overlay), pdf_document, files (docx/html/md/txt),
                        jobs (background runner, resume, cancel)
      vault.py          pure Markdown/Canvas renderer of study material (Obsidian flavor),
                        "keep my notes" marker merge; shared by Obsidian and Drive
      connectors/       obsidian (vault export + zip), gdrive (OAuth PKCE, sync, import;
                        plain httpx), opds (OPDS 1.x Atom + 2.0 JSON browse/search/download)
      profiles.py       exam profiles: FEATURES, scrypt passwords, unlock rate limit, timing
  scripts/init_db.py, scripts/reference_data.py (WordNet + Wiktionary downloads)
  tests/          pytest; conftest points LUMINA_DATA_DIR at a temp dir
frontend/     Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Zustand
  src/app/        Routes, layout.tsx (font imports), globals.css (design tokens)
  src/app/read/[id]/  Reader route
  src/components/ UI components (client components marked "use client")
    library/        LibraryView (upload, list, delete)
    reader/         Reader, PdfPage (PDF.js canvas), ZoneOverlay (SVG editor), ZonePanel,
                    ReflowView, TtsHighlight (click-to-read + drag-select), FocusStrip,
                    PlayerBar, VoiceSelect, AnnotationLayer (marks SVG + note markers),
                    TranslateMenu (dialog + language switch), ReadingProgress (line under the
                    top bar), BookmarkButton, PictureTool (choose a picture to explain),
                    SelectionPill, AnnotationEditor (popover per type), MarkMenu, NotesPanel
    settings/       VoiceSettings (Gemini key, engines, default voice), AISettings
                    (providers, Claude/OpenAI keys, cloud fallback, task routes, indexing),
                    ConnectorSettings (#connections: Obsidian vault, Google Drive),
                    ProfileSettings (#profiles: create / start exam profiles)
    sketch/         SketchLibrary (/sketch), SketchBoard (/sketch/[id]), ExcalidrawCanvas
                    (next/dynamic, ssr off; autosave on element version change)
    ProfileBanner   active exam profile: name, locks, countdown, leave with password
    catalogs/       FindBooks (/catalogs: OPDS catalogs + Google Drive import)
    bookmarks/      BookmarksView (/bookmarks), BookmarkItem
    ai/             CopilotPanel (reader "Ask AI" tab), AnswerText (safe mini-Markdown +
                    clickable [n] citations)
    study/          StudyPanel (reader tab), PracticeQuestions, CornellEditor (/study/cornell/[id]),
                    StudyLibrary (/study "Extracted Notes"), VocabCard
                    + reader/WordLookup (dictionary popover), TalkingCalculator (top bar)
    writing/        WritingLibrary (/write), WritingStudio (/write/[id]?view=map|outline|
                    draft), MindMapCanvas (React Flow), OutlineEditor, DraftEditor,
                    SpellCheckPanel, CitationsPanel, WritingHelpPanel
  src/lib/        theme.ts (tokens mirror), api.ts (typed client), pdf.ts (lazy PDF.js),
                  stores/ (preferences = persisted prefs incl. TTS, reader = document/zone
                  state, tts = live playback, annotations = notes + word selection +
                  placement tool + dictionary request, study = Cornell + vocab of the open
                  document, writing = editor bridge for side panels, copilot = AI chat,
                  inspector = open a drawer tab programmatically, profile = active exam
                  profile + useLocked(feature), place = reading position + bookmarks),
                  readingPosition.ts (where the reader is; go to a place), tts/ (controller.ts, units.ts,
                  speak.ts = one-off speech), writing/dictation.ts
  offline/        Offline web app (Vite), see §4 "Offline web app"
    server/         /api answered in the browser: index.ts (routes), db.ts (IndexedDB), ingest,
                    layout, text, zones, annotations, dictionary, writing, citations, profiles…
    drive/          Google Drive in the browser: signin (redirect, no secret), api, sync, store
    speech.ts       device voices behind the player interface; pwa.ts + sw.js (offline copy)
    shims/          next/link, next/navigation, next/dynamic on hash routes; router.ts
    public/data/    generated dictionaries (committed; `make offline-data`)
extension/    Manifest V3 companion ("Read & Clip the Web"), plain ES modules, no build step
  src/background.js  only part that calls the backend; menus; relays audio time to the tab
  src/content.js     injected on demand: article finder, read aloud (CSS Custom Highlights),
                     lookup card, clip; controls in a closed shadow root
  src/offscreen.*    audio player (works on sites whose CSP blocks outside media)
Makefile      Single entry point for dev commands
docker-compose.yml  backend + frontend (+ `--profile ollama`); data in volume `lumina-data`
```

The three packages are **decoupled**: they only talk over HTTP (`/api/*`).
Never import across packages. Shared contracts are documented here and mirrored in
`frontend/src/lib/api.ts`.

## 2. Run commands

| Task | Command |
|---|---|
| Install everything | `make install` |
| Install ML extras (Docling, Kokoro, Whisper, keyring, dictionaries) | `make install-backend EXTRAS=all` |
| Offline dictionaries, once (WordNet + Spanish Wiktionary; `LANGS="es fr"` adds French, ~600 MB) | `make reference-data` |
| Local dictation (faster-whisper) | `make install-backend EXTRAS=stt` (`LUMINA_WHISPER_MODEL`, default `base`) |
| Create DB + FTS5 + seed | `make init-db` |
| Run API (:8000) and web (:3000) | `make dev` |
| Backend tests | `make test` (`cd backend && uv run pytest -q`) |
| Backend lint/format | `make lint` / `cd backend && uv run ruff format .` |
| Frontend type check | `make typecheck` |
| Frontend build | `make build` |
| Offline web app: build / test / preview | `make offline` / `make test-offline` / `cd frontend && npm run preview:offline` (:4173) |
| Everything CI runs | `make check` |
| Containers | `docker compose up --build` → http://localhost:3000 (`--profile ollama` adds local AI; `LUMINA_EXTRAS`, `OBSIDIAN_VAULT` env) |
| Windows host: phone access, safe Docker start, daily backup | `LUMINA_BIND=0.0.0.0` in `.env` publishes :3000 on the LAN; `scripts/windows/install-protection.ps1` registers a logon task (clears Docker's stale `engine.sock` via WSL, then starts Docker Desktop) and a 9 PM backup to `%USERPROFILE%\LuminaRead-backups` (14 kept) |
| Extension | `chrome://extensions` → Developer mode → Load unpacked → `extension/` |

The Next.js dev server rewrites `/api/*` to `LUMINA_API_URL` (default
`http://localhost:8000`), so frontend code always calls relative `/api/...`.

## 3. Architecture rules

1. **Local-first.** Every core flow (import, OCR, TTS, annotations, study tools,
   writing) must work offline. Cloud AI and Drive are opt-in enhancements.
2. **SQLite is the source of truth.** Obsidian and Drive are sync targets; they never
   own state. Track every push/pull in `sync_records` so sync is idempotent.
3. **Heavy deps are optional extras** (`ingest`, `tts`, `ai`, `secrets`, `reference`, `stt` in
   `pyproject.toml`). Import them lazily inside the service that uses them and return
   a clear 503 if the extra is missing. Core API must start with core deps only.
4. **Coordinates:** all bounding boxes are PDF page space (points, origin top-left,
   PyMuPDF convention) stored as `x0, y0, x1, y1` floats. Frontend overlay scale =
   `renderedWidth / page.width`. Never store screen pixels.
5. **Reading order lives in `zones.order_index`** (document-wide). The Zone Editor
   mutates zones; it never rewrites words. Merging zones re-parents words; splitting
   creates new zones and moves words by `order_index`.
6. **Zone behavior:** `READ_ALOUD` (spoken), `SILENT` (shown, skipped by TTS — for
   comprehension checks), `IGNORE` (hidden from TTS, search and RAG — headers/footers).
7. **TTS caching:** `tts_renders` is keyed by zone + `text_sha256` + engine + voice.
   Editing zone text invalidates by hash mismatch; do not delete renders eagerly.
8. **Accommodation locks are enforced server-side.** The frontend hides locked tools,
   but every gated endpoint must also check the active profile (dependency, Step 5).
9. **Secrets** (API keys, OAuth tokens) go through `services/secrets.py`: env var, then OS
   keyring (`secrets` extra), then `data/secrets.json` (0600). Never the `settings` table,
   never the repo, never returned by the API (only `configured`/`source`/last-4 hint).
   `.env`, `credentials*.json`, `token*.json` are git-ignored.
10. **No placeholder TODO stubs in core flows.** If a feature isn't built yet, don't
    expose a dead button for it.
11. **Accessibility is a requirement, not polish:** WCAG 2.2 AAA contrast (7:1 body
    text), visible focus ring, full keyboard operation, `prefers-reduced-motion`,
    ARIA labels on icon-only buttons.

### Backend conventions
- Async everywhere (`AsyncSession`, `aiosqlite`). Use the `Session` alias
  (`Annotated[AsyncSession, Depends(get_session)]`) in routers.
- One router per feature in `app/api/`, mounted in `main.create_app()` under `/api`.
- Pydantic response models in `app/api/schemas.py` (`from_attributes=True`).
- IDs are UUID4 strings. Enums are `StrEnum`, stored as strings (`native_enum=False`).
- Ruff (line length 100) must pass. Tests use FastAPI `TestClient` with a temp DB.

### Frontend conventions
- App Router, server components by default; add `"use client"` only when needed.
- All UI state that persists (theme, typography) lives in `usePreferences`
  (Zustand + `persist`, key `luminaread.preferences`). Reader/TTS playback state will
  live in separate stores under `src/lib/stores/`.
- Style only with token utilities (`bg-canvas`, `text-ink`, `text-ink-muted`,
  `border-line`, `bg-accent`, `text-accent-text`, `bg-tts-word`…). No raw hex in
  components; add a token instead.
- Fonts are self-hosted via `@fontsource` (no Google Fonts network calls).

### Extension conventions
- MV3 service worker, ES modules, no bundler. Talks only to the configured backend
  (`chrome.storage.sync.apiBase`, default `http://localhost:8000`).
- Backend CORS allows `chrome-extension://*` via `LUMINA_CORS_ORIGIN_REGEX`.

## 4. Database schema (SQLite, `backend/app/models.py`)

| Table | Purpose | Key columns |
|---|---|---|
| `documents` | Imported source | `id`, `title`, `author`, `language`, `source_type` (pdf/epub/docx/markdown/txt/html/image/opds/web_clip), `source_uri`, `file_path`, `sha256`, `page_count`, `status` (pending/processing/ready/failed), `meta` JSON |
| `pages` | One per PDF page (or virtual page per section for reflowable formats) | `document_id`, `page_index` (0-based), `width`, `height` (pt), `rotation`, `image_path`, `ocr_applied` |
| `zones` | Reading zones (Zone Editor unit) | `document_id`, `page_id`, `order_index`, `kind` (paragraph/heading/list_item/table/figure/equation/caption/page_header/page_footer/footnote/code), `behavior` (READ_ALOUD/SILENT/IGNORE), `heading_level`, `text`, `user_edited`, bbox |
| `words` | Word boxes | `zone_id`, `order_index`, `line_index`, `sentence_index`, `char_start`, `char_end` (offsets into `zones.text`), `text`, bbox |
| `tts_renders` | Cached audio per zone | `zone_id`, `text_sha256`, `engine`, `voice`, `lang_code`, `speed`, `audio_path`, `duration_s`, `timings_estimated` |
| `word_timings` | Kokoro token timestamps | `render_id`, `word_id` (nullable), `order_index`, `token`, `start_ts`, `end_ts` (seconds) |
| `highlight_colors` | Semantic palette | `key` PK, `label`, `color`, `tool` (highlight/circle), `order_index`. Seeded: 6 highlight + 2 circle |
| `annotations` | All 8 annotation kinds | `document_id`, `page_index`, `type`, `color_key`, `quoted_text`, `anchor` JSON, `body` JSON, `tags` JSON, `audio_path` |
| `cornell_notes` | 3-column notes | `document_id`, `title`, `rows` JSON `[{id,cue,note,source:{annotation_id,page_index}}]`, `summary` |
| `vocabulary_entries` | Vocab builder | `term`, `language`, `definition`, `translation`, `syllables`, `phonetic`, `synonyms`, `icon`, `page_index`, `annotation_id` |
| `mind_maps` | Writing Studio | `title`, `template`, `nodes`/`edges` (React Flow JSON), `outline` JSON tree, `draft_markdown`, `topic_words` |
| `citations` | APA/MLA/BibTeX source | `document_id`, `csl` (CSL-JSON), `bibtex_key` |
| `accommodation_profiles` | Exam/focus locks | `name`, `password_hash` (hashlib.scrypt), `locked_features` JSON, `time_limit_minutes`, `is_active`, `activated_at`, `reader_prefs` |
| `sketch_boards` | Excalidraw boards | `title`, `document_id` (SET NULL), `scene` JSON `{elements, appState, files}` |
| `ai_routes` | Per-task model routing | `task` PK, `provider` (ollama/gemini/anthropic/openai), `model`, `params` |
| `zone_embeddings` | RAG vectors | `zone_id` PK, `model`, `dim`, `vector` (float32 bytes), `text_sha256` |
| `sync_records` | Connector bookkeeping | `connector` (obsidian/google_drive), `entity_type`, `entity_id`, `remote_id`, `remote_path`, `content_sha256`, `remote_modified_at`, `synced_at` |
| `bookmarks` | Saved places, one per page | `document_id`, `page_index`, `zone_id` (hint, no FK), `y` (0–1 of the page), `label`, `snippet` |
| `translation_jobs` | Document translation runs | `document_id`, `target_language`, `status` (queued/running/done/failed/cancelled), `provider`, `model`, `done`, `total`, `error`, `result_document_id` |
| `translation_memory` | Translated passages, so a stopped run resumes | `key` = sha256(model, language, text) PK, `text` |
| `settings` | Non-secret key/value prefs | `key`, `value` JSON |
| `zone_fts` | **FTS5 virtual table** (created in `db.init_db`) | `text`, `zone_id`, `document_id`, `page_index` (unindexed) |

Cascade: deleting a document removes pages → zones → words → renders → timings,
plus annotations. Study artifacts (`cornell_notes`, `vocabulary_entries`) keep their
row and set `document_id` to NULL.

### Annotation `anchor` and `body` shapes
```jsonc
anchor: { "rects": [[x0,y0,x1,y1]], "word_ids": ["…"], "point": [x,y] }
highlight / circle / strike: body = {}                      // color via color_key
sticky_note:  body = { "text": "…", "color": "#…", "collapsed": false }
text_box:     body = { "text": "…", "font_size": 14 }       // anchor.rects[0] = box
bubble_note:  body = { "question_type": "multiple_choice|true_false|matching|short_answer|essay",
                       "prompt": "…", "choices": ["…"], "answer": …, "pairs": [["a","b"]] }
footnote:     body = { "text": "…markdown…", "citation_id": "…" }
voice_note:   body = { "duration_s": 12.3, "transcript": "…" }  // audio in audio_path
```

### Ingestion pipeline (Step 2)
1. `POST /api/documents/import` stores `data/documents/{id}/original.{ext}` (SHA-256 dedupe:
   identical bytes return the existing document) and runs ingestion as a background task.
2. Paginated sources (PDF, EPUB, images) become a PDF (`meta.render_pdf`) that PDF.js renders.
   Reflowable sources (TXT, MD, HTML, DOCX) become virtual pages (no boxes, Reflow view only).
3. Layout: PyMuPDF words always; regions from Docling if the `ingest` extra is installed,
   else PyMuPDF blocks with a light XY-cut (columns, header/footer bands, font-size headings).
4. Pages with no text: Tesseract OCR via PyMuPDF if installed; else Docling OCR with
   approximated word boxes (`meta.approximate_word_boxes`); else listed in `meta.needs_ocr`.
5. `meta.layout_engine` records which path ran (`pymupdf` | `docling` | `reflow`).

### Zone Editor rules
- Drawing a zone captures words whose **center** lies inside the box; emptied source zones
  are deleted (figures/tables kept). A zone drawn inside one zone inherits its kind.
- Resizing pulls neighbor words in and spills words that left the box into a new zone
  right after it. Merge keeps the earliest zone's id. Split puts the chosen word first in
  the new zone. Reorder permutes one page's zones within that page's existing slots.
- The overlay SVG uses `viewBox="0 0 page.width page.height"`, so it is in PDF points and
  needs no scaling code.

### Text-to-speech (Step 3)
- Voice ids are `"<engine>:<voice>"` (`kokoro:af_heart`, `gemini:Kore`). Engines live in
  `service.ENGINES`; tests register fakes there. Default voice: `settings["tts"].voice`, else
  Kokoro for the document language, else the first Gemini voice.
- Zones are synthesized at 1× and cached (`tts_renders`, WAV in `data/audio/`). **Speed is
  applied on playback** (`playbackRate`, preservesPitch), so changing speed never re-synthesizes.
- **Pitch**: `GET /api/tts/audio/{id}?pitch=n` resamples by r = 2^(n/12); the player sets
  `playbackRate = rate / r` and maps `originalTime = currentTime * r`.
- **Word timings**: Kokoro token timestamps are aligned to zone words at character level
  (`timing.align`, handles "1990" → "nineteen ninety"). Gemini has no timestamps, so timings
  are estimated over the voiced span (`timings_estimated = true`; UI says "approximate").
- Reading modes: continuous, self-paced (pause at unit boundary: word, phrase, line,
  sentence, paragraph, section), word-by-word (auto pause between words). Highlights-only
  and selection reading: see Annotations below.
- Gemini uses `POST /v1beta/interactions` with `x-goog-api-key`, model from
  `settings["tts"].gemini_model` (default `gemini-3.8-flash-tts`). A key Google rejects is not
  saved; if Google is unreachable the key is saved and checked on first use.

### Annotations (Step 4a)
- Text-anchored types (highlight, circle, strike, bubble_note, footnote) send only
  `anchor.word_ids`; the server orders them, derives one rect per line and `quoted_text`.
  Clients never send quoted text. Sticky and voice notes need `anchor.point`; text boxes
  need `anchor.rects[0]` (normalized). Highlight and circle require a palette `color_key`.
- `PATCH` merges `body` keys (so a partial edit never wipes other fields) and re-resolves
  a new anchor. Voice audio: `data/audio/notes/{id}.{ext}`, ≤ 50 MB, mime kept in body.
- Bubble grading: MC = index, TF = bool, short answer = any accepted answer after
  lowercasing and trimming final punctuation, matching = every pair. Essays aren't graded.
- Study outline groups by palette order (uncolored kinds are skipped) and sorts by page,
  zone `order_index`, word `order_index`.
- UI: drag across words on a PDF page (or select text in Reflow) → selection pill.
  A plain click on a marked word (highlight / circle / strike) opens `MarkMenu` beside the
  click (recolor, add/edit note → editor opens at `editorAt`, read aloud, read from here,
  delete); on an unmarked word it reads aloud only if the `clickToRead` preference is on
  (default on; toggle in the player's options).
- Annotated PDF: Notes panel "Download PDF with notes" → `GET /documents/{id}/annotated.pdf`.
  Highlight/strike/underline/circle/free-text/text (sticky, footnote `[n]`, question, voice
  transcript) annotations; mark notes (`body.note`) go in the annotation content. The stored
  original is never modified.
  Keyboard: Alt+S selects the sentence being read and focuses the pill; arrows move in
  the pill; Esc clears. Sticky / text box / voice: top-bar tool, then click the page.
- TTS "read selection" and "read highlights aloud" use ranged queue items
  (`readAloud.startRanges`): each plays the zone's cached audio from the first word and
  stops after the last word's `end_ts`. Ranges may include Silent zones (explicit choice).

### Study tools (Step 4b)
- **Cornell**: `POST /api/cornell {document_id}` builds rows in reading order: highlight/circle
  → cue = its note or palette label, note = quoted text; footnote → cue = quoted text,
  note = footnote; bubble → cue = prompt; sticky (with text) → cue "Note". Strikes are skipped.
  `POST /cornell/{id}/sync` appends rows only for annotations not yet on the sheet. The
  editor autosaves (700 ms debounce) and exports Markdown (cues | notes table + summary).
- **Dictionary** (`GET /api/reference/lookup`): local first. Syllables = Pyphen (`left=1,
  right=1`, vowel-less fragments merged back); IPA = eng-to-ipa (English only); definitions +
  synonyms = WordNet `oewn:2024` in `data/wordnet` (`make reference-data`). `wn` holds one
  SQLite connection per thread, so every call goes through `reference.run_wn` (one dedicated
  thread, also used by the download script). Gemini (key + `cloud=true`) adds a context-aware
  simple definition, translation, an emoji picture, and definitions when nothing offline has
  them. Cloud failures become `notice`, never errors.
- **Spanish / French** (`services/wiktionary.py`): kaikki.org Wiktionary extracts streamed once
  into `data/dictionaries/{es,fr}.sqlite` (entries for es/en/fr words, ≤ 8 senses, 1 short
  example, IPA, synonyms, translations to es/en/fr). Offline translation = the word's own
  translation table, else the target edition's short gloss (es edition: "house" → "casa").
- **IPA** (`phonetic` + `phonetic_source`): Wiktionary IPA if the word is in an installed
  edition, else CMU (eng-to-ipa) for English, else espeak-ng through `espeakng-loader` +
  `phonemizer` (any espeak language). espeak puts stress marks before the vowel; they are
  moved to the syllable onset (`_stress_to_onset`: "efˈimeɾo" → "eˈfimeɾo").
- **Vocabulary**: entries are looked up on create (`definition` = simple definition, else the
  first WordNet sense). `from-annotations` adds every highlight of a color (default
  `vocabulary`), deduped by lowercase term per document. Export md / csv (Anki-friendly).
- **Talking Calculator**: `POST /api/calculator/evaluate` parses + − × ÷ ^ % √ ( ) with a
  recursive-descent parser (decimal comma accepted), returns `display` and `spoken`
  ("3 plus 4 times 2 equals 11" / "… es igual a 11"). Keys are spoken client-side.
- One-off speech (dictionary, calculator, Cornell) uses `lib/tts/speak.ts` →
  `/api/tts/speak` with the reader's voice/speed/pitch.
- Selecting one word on a PDF page: a short drag inside the word, or double-click.

### Writing Studio (Step 4c)
- **Mind map** = React Flow JSON in `mind_maps.nodes/edges`; node `type: "idea"`, `data =
  {label, shape (rounded|pill|rectangle|circle|diamond|note), color (blue|green|orange|pink|
  purple|yellow → note-* tokens), notes, collapsed}`. An idea has one parent (a new link
  into a node replaces the old one). Selection/drag/measured fields are stripped before save.
- **Templates** (`writing.TEMPLATES`, en/es labels): blank, essay, research, compare,
  cause_effect, narrative; laid out top-down by leaf count.
- **Outline** (`POST /mindmaps/{id}/outline`, replaces it): parent = edge source, roots =
  nodes without a parent, siblings sorted by y (40 px bands) then x; cycles can't loop;
  every node once. Outline items `{id, node_id, text, notes, children}`; numbering I./A./1./a.
- **Draft**: Markdown in `draft_markdown`. "Start from my outline" inserts `scaffold`
  (headings to level 3, notes as `>` prompts, deeper items as bullets). Autosave 800 ms.
- **Word prediction** (`POST /writing/predict`): bigrams from the map's draft + current text
  (score 10+), topic words from node labels/notes ≥ 4 letters (8), own words (6), `wordfreq`
  top 50k for the language (5). Sentence-start/partial capitals kept. `cloud=true` puts up
  to 3 Gemini words first. UI: chips with speaker buttons, Alt+1…6.
- **Speak as you type**: off | word (on space/punctuation) | sentence (on . ! ? …) | both,
  through `speak.ts` in the writing language (`preferences.writingLanguage`).
- **Dictation**: browser SpeechRecognition (live, interim text) when present, else
  MediaRecorder → `POST /stt/transcribe` (faster-whisper on ffmpeg-decoded 16 kHz audio, else
  Gemini audio input). Voice notes: `POST /annotations/{id}/transcribe` fills `body.transcript`.
- **Talking spell-check** (`POST /writing/spellcheck`): pyspellchecker (en, es, fr, pt, de, it…)
  + repeated words; skips acronyms/inner capitals and `ignore`; suggestions by frequency.
  Panel: say it, spell it letter by letter, hear / spell / apply each suggestion.
- **Citations**: CSL-JSON in `citations.csl`; formats computed on read (`formatted.apa|mla|
  bibtex|apa_in_text|mla_in_text`), Markdown italics. Sources: DOI (doi.org content
  negotiation, Crossref transform fallback; Crossref types normalized), a library document,
  or by hand. "Insert References / Works Cited" uses sources cited in the draft, else all.

### AI copilot (Step 5a)
- **Tasks** (`routing.TASKS`): rag_chat, summarize, socratic_tutor, draft_assist, quiz_generation,
  figure_explain, translate, embeddings. Each has an `ai_routes` row (default: Ollama). If the routed
  provider is unavailable and `settings["ai"].cloud_fallback` (default true) is on, the first
  cloud provider with a key is used (Gemini → Anthropic → OpenAI) and `note` says so. With
  fallback off, a down local provider is a 503: documents never leave the machine.
- **No LiteLLM / LangGraph.** Native httpx adapters keep the core deps small, support Gemini's
  Interactions API directly, and the flow is a fixed retrieve → generate (no agent graph).
- **Embeddings**: 768-d float32 in `zone_embeddings` (Ollama nomic-embed-text, Gemini
  gemini-embedding-2 with `outputDimensionality`, OpenAI text-embedding-3-small). Index keyed by
  `text_sha256` + model; stale rows re-embedded in batches of 100. `ask` auto-indexes a document
  with no vectors. IGNORE zones are never indexed or retrieved.
- **Retrieval**: FTS5 bm25 (terms OR'd, stopwords dropped) + brute-force cosine (numpy), fused
  with reciprocal rank fusion (k = 60), top 8. If embeddings fail, FTS alone runs (`notice`).
- **Answers** must cite sources as `[n]` with page numbers; the API returns only the cited
  sources. No hits → a fixed "I couldn't find that" answer without calling a model. Language
  (`aiLanguage`) and level (simple/standard/advanced) are user prefs.

### Connectors (Step 5b)
- **Vault renderer** (`services/vault.py`) is shared: `render_all` returns `VaultFile`s under
  `LuminaRead/`: `Documents/<title>.md` (annotations by page: `==highlight==` + `#lumina/<color>`
  tag, `**circle**`, `~~strike~~`, footnotes `[^n]`, callouts for sticky / text box / bubble quiz
  (answer in a folded `[!success]-`) / voice note with `![[audio]]` from `Attachments/`),
  `Cornell notes/`, `Vocabulary/<doc>.md`, `Mind maps/<title>.md` (outline + draft) and
  `<title> (map).canvas` (JSON Canvas; note colors → canvas presets), optional `Originals/`.
  YAML front matter has `luminaread_type` + `luminaread_id`. Names are sanitized and made unique.
- **Keep my notes**: every note ends with `vault.MARKER`. LuminaRead owns the text above it;
  text below it is merged back on every export. `sync_records.content_sha256` = hash of the
  managed part, so: unchanged → skipped; managed part edited outside → conflict (skipped unless
  `overwrite`); renamed title → file moved if unedited.
- **Obsidian**: vault path in `settings["obsidian"]` (or `LUMINA_OBSIDIAN_VAULT_PATH`), must be an
  absolute existing folder; writes are confined to it. `export.zip` gives the same files without
  bookkeeping (works when the app runs elsewhere, e.g. the cloud).
- **Google Drive**: OAuth "Desktop app" client JSON pasted in Settings → client id in
  `settings["gdrive"]`, client secret + refresh token in `secrets.py`. PKCE + state, redirect
  `{origin}/api/connectors/gdrive/callback` → back to `/settings?drive=…#connections`. Scope
  `drive.file`; `drive.readonly` only if the person allows importing their own files. Sync uses
  resumable uploads into `My Drive/LuminaRead/...` (folder ids are `sync_records` with
  `entity_type="folder"`); a file whose Drive `modifiedTime` is newer than the recorded one is
  downloaded and merged/conflicted like Obsidian; a trashed root folder resets the records.
  Import: PDF/EPUB/DOCX/TXT/MD/HTML/images, Google Docs exported as .docx; `entity_type="import"`.
- **OPDS**: feeds in `settings["opds"].feeds`, optional basic-auth password as secret
  `opds_password_<feed id>` (sent only to that feed's host). Atom and OPDS 2 JSON parsed with the
  stdlib; consecutive entries for the same book are merged; acquisitions sorted importable first
  (EPUB, PDF, …; Gutenberg "no images"/"older" variants last). Search: OpenSearch description,
  else `opds.KNOWN_SEARCH` (Gutenberg's description link is broken). Import ≤ 200 MB → normal
  ingestion with catalog title/author and `source_uri` = download link.
- Bookshare is not included: its API needs a partner key and agreement.
- No Google client libraries: Drive is plain httpx so tests use `httpx.MockTransport`.

### Exam profiles and sketches (Step 5c)
- **Features** (`profiles.FEATURES`): ai_chat, dictionary, translation, word_prediction,
  spell_check, calculator, tts, dictation, connectors. Gating = `app/api/locks.py`:
  `require("<feature>")` as a route (or router) dependency → 403 naming the profile.
  Translation is dropped from lookups (dictionary stays) when only it is locked.
  `no_active_profile` freezes profile CRUD, API keys, TTS and AI settings while one is active.
- One active profile at a time. Activation needs no password; leaving needs it (scrypt,
  `hmac.compare_digest`; 5 wrong tries → 30 s lockout, in memory). `time_limit_minutes` only
  drives the countdown (`ends_at`, `time_up`); locks stay until someone leaves the profile.
- `reader_prefs` (captured from the current preferences when created) are applied to
  `usePreferences` when the profile starts. The UI hides locked tools via `useLocked`.
- **Sketches**: scene cleaned on save (deleted elements and volatile appState dropped), ≤ 20 MB.
  Exports: PNG / SVG / `.excalidraw` client-side; Obsidian/Drive get `Sketches/<title>.excalidraw`.

### Document translation (Step 6)
- `POST /documents/{id}/translate` makes a **new library document** (`meta.translation = {source_id,
  source_title, source_language, language, provider, model, kept_original, scanned_pages}`); the
  original and its annotations are never touched. Targets: `segments.TARGETS` (es, en, fr, de, hi).
- **PDF / EPUB / images**: lines are regrouped into paragraphs from geometry; only the text is
  erased (per run) and the translation is typeset in the same box with MuPDF Story (same size,
  color, bold/italic, alignment, links), shrinking or using free room below when it is longer.
  Pictures, lines, tables and backgrounds are untouched. Word boxes come from the typesetter, so
  read-aloud highlighting is exact. Output zones reuse the source zones' order, kind, behavior.
- Inline styles travel through the model as `<t1>…</t1>` tags; a reply with missing or extra tags is
  retried, then accepted without styles. Built-up formulas (fractions, roots) and passages the
  model can't translate stay in the original language and are counted in `kept_original`.
- Scans: OCR words are covered with the page color and the translation is written on top.
- DOCX is edited in place in its XML; HTML, Markdown and text keep their markup.
- Hindi uses the bundled Noto Devanagari fonts (`app/assets/fonts`, OFL).
- One job runs at a time (`jobs.py`); a restart marks it failed and trying again resumes from
  `translation_memory`. The dialog's provider is used as chosen, never swapped silently.
- Translated PDFs can't be reprocessed (409). Read aloud picks a voice of the translation's
  language when a Kokoro voice of another language is saved (`tts.service.fit_language`).

### Reading progress and bookmarks (Step 6)
- `readingPosition()`: the spoken word while reading aloud; otherwise a line that slides from the
  window's top to its bottom as you scroll, so the ends are exactly 0% and 100%. After a pause the
  position stays on the last word until the person scrolls. Works in Page and Reflow.
- `goToPlace()` puts an exact place back on that same line (bookmark, Page ↔ Reflow switch).
  URLs: `/read/{id}?page=3` and `/read/{id}?bookmark={id}`. Toggle: `preferences.progressLine`.

### AI study and writing help (Step 6)
- **Practice questions**: the API only suggests; malformed or unanswerable items are dropped. Kept
  questions are normal `bubble_note` annotations anchored to the quoted words.
- **Explain a picture**: the server crops the page (drawings and labels included) and sends a PNG;
  `providers.chat(..., image=)` supports all four providers. Local default: `llava:7b`.
- **Writing help**: feedback, help to continue, and "clearer", which rewrites only the selection
  and only after the person accepts it.

### Extension (Step 6)
- Pages never talk to the backend: content script → service worker → API. Article text is sent as
  escaped HTML built from visible text; the server parses it again into clean blocks.
- The page's DOM is never modified. Text from outside is always set with `textContent`.

### Offline web app (Step 7)
- Published at https://alef.lesliedickinson.dev by `.github/workflows/pages.yml` (GitHub Pages,
  source "GitHub Actions"). The site is public and static: only code and dictionaries. Documents,
  notes and recordings stay in the visitor's IndexedDB. Never put personal data or keys in it.
- **Same components, other server.** `frontend/src` is shared. `src/lib/platform.ts` holds every
  difference: `OFFLINE`, `apiFetch` (transport), `createPlayer` (audio), `unavailable(feature)`.
  A new endpoint used by a shared component needs a route in `offline/server/index.ts`, or the
  component must hide that control when `OFFLINE`.
- **Not available there:** AI, document translation, Kokoro/Gemini voices, audio export, OCR,
  annotated PDF, transcription, Obsidian/OPDS.
- **Ids** contain their page (`<doc>.<page>.z<i>`, `<doc>.<page>.w<n>`): one IndexedDB row per page.
- **Speech time = word index**: timings are `{start_ts: i, end_ts: i + 0.95}`; `DevicePlayer`
  speaks up to the next pause (`stopAfter`) and reports `chunkend`.
- Ported logic is checked against the Python code: `python -m scripts.offline_fixtures` writes
  `offline/test/expected.json`. Regenerate it when those services change.
- The service worker caches files by content hash; an update waits until the person accepts it.
- The CSP in `offline/index.html` allows no outside address except Crossref (DOI lookup) and
  `www.googleapis.com` (Drive).
- **Google Drive** (`offline/drive/`, separate from the backend connector): full-page redirect to Google
  and back with a 1-hour token (`response_type=token`; no secret, no Google script, no popup), kept in
  `sessionStorage`. Scope `drive.file` only. The client id is public (`GOOGLE_CLIENT_ID` in
  `offline/vite.config.mts`, or the env var at build time); empty = the Drive buttons don't exist.
  "Open from Google Drive" uses Google's picker inside the sign-in (`trigger_onepick`).
- **Drive sync** (`drive/sync.ts`, only when the person presses the button): `LuminaRead data.zip` = all
  tables + deletions, merged row by row (newest `updated_at` wins); imported files and voice notes are
  separate Drive files sent once. So every edit must set `updated_at`, and `db.remove` records
  deletions in `settings` (`deleted:<table>/<id>`). Profiles, settings and preferences never sync.
- Document ids come from the file's SHA-256, so the same file on two devices is one document.

### Migrations
Step 1 uses `Base.metadata.create_all` (`make init-db`, also run on API startup).
Introduce Alembic before the first schema change that must preserve user data.

## 5. API surface

Implemented:
- `GET /api/health` → `{status, version, fts5}`
- `GET /api/documents`, `GET|DELETE /api/documents/{id}`
- `POST /api/documents/import` (multipart `file`, `language`) → 202 + document
- `POST /api/documents/{id}/reprocess`
- `GET /api/documents/{id}/file` (render PDF), `GET /api/documents/{id}/pages`
- `GET /api/documents/{id}/pages/{n}/layout` → `{page, zones[{…, words[]}]}`
- `GET /api/documents/{id}/pages/{n}/image?scale=` (PNG, cached)
- `GET /api/search?q=` (FTS5, IGNORE zones excluded)
- `POST /api/zones`, `PATCH|DELETE /api/zones/{id}`, `POST /api/zones/merge`,
  `POST /api/zones/{id}/split`, `POST /api/zones/reorder`
- `GET /api/highlight-colors`

- `GET /api/tts/voices`, `POST /api/tts/synthesize` {zone_id, voice?} → audio URL +
  `[{word_id, token, start_ts, end_ts}]`, `GET /api/tts/audio/{render_id}?pitch=`
- `POST /api/tts/speak` {text, voice?} (ad-hoc, cached by hash), `GET /api/tts/speak/{key}`
- `POST /api/tts/export` {document_id, format mp3|m4b|wav, voice, rate, pitch, pages?,
  zone_ids?} → file download with chapter markers (headings ≤ H2, else per page)
- `GET /api/settings/keys`, `PUT|DELETE /api/settings/keys/{name}`,
  `POST /api/settings/keys/{name}/test`, `GET|PUT /api/settings/tts`

- `GET /api/reference/status`, `GET /api/reference/lookup?term=&language=&context=&translate_to=&cloud=`,
  `POST /api/calculator/evaluate` {expression, language}
- `GET|POST /api/cornell`, `GET|PATCH|DELETE /api/cornell/{id}`, `POST /api/cornell/{id}/sync`,
  `GET /api/cornell/{id}/export` (Markdown)
- `GET|POST /api/vocabulary`, `POST /api/vocabulary/from-annotations`,
  `PATCH|DELETE /api/vocabulary/{id}`, `GET /api/vocabulary/export?document_id=&format=md|csv`
- `GET /api/documents/{id}/annotations?page=&type=`, `POST /api/annotations`,
  `PATCH|DELETE /api/annotations/{id}`, `POST|GET /api/annotations/{id}/audio`,
  `POST /api/annotations/{id}/check` {response}, `GET /api/documents/{id}/study-outline?color=`,
  `GET /api/documents/{id}/annotated.pdf` (PDF copy with real PDF annotations; `X-Annotation-Count`;
  locked by the `connectors` exam lock),
  `PATCH /api/highlight-colors/{key}` {label?, color?}

- `GET /api/mindmaps/templates?language=`, `GET|POST /api/mindmaps`, `GET|PATCH|DELETE
  /api/mindmaps/{id}`, `POST /api/mindmaps/{id}/outline`, `GET /api/mindmaps/{id}/scaffold`,
  `GET /api/mindmaps/{id}/export?part=all|outline|draft` (Markdown)
- `POST /api/writing/predict` {text, language, mind_map_id?, limit, cloud},
  `POST /api/writing/spellcheck` {text, language, ignore}
- `GET /api/stt/status`, `POST /api/stt/transcribe` (multipart file, language, cloud),
  `POST /api/annotations/{id}/transcribe`
- `GET|POST /api/citations`, `POST /api/citations/doi` {doi}, `POST /api/citations/from-document`
  {document_id}, `POST /api/citations/bibliography` {ids, style apa|mla|bibtex},
  `GET|PATCH|DELETE /api/citations/{id}`

- `GET /api/ai/status?document_id=` (providers, routes, settings, index status),
  `PUT /api/ai/routes/{task}` {provider, model, params}, `PUT /api/ai/settings` {cloud_fallback},
  `POST /api/ai/index` {document_id?}, `POST /api/ai/ask` {question, document_id?, history,
  language, level}, `POST /api/ai/summarize` {document_id+page_index | text},
  `POST /api/ai/explain` {text, context?} → `{answer, citations[], provider, model, note}`.
  No provider → 503; provider error → 502.

- `GET|PUT /api/connectors/obsidian` {vault_path}, `POST /api/connectors/obsidian/export`
  {options, overwrite} → {written, unchanged, conflicts, moved}, `GET /api/connectors/obsidian/export.zip`
- `GET|DELETE /api/connectors/gdrive` (status / disconnect), `PUT|DELETE /api/connectors/gdrive/client`
  {client_json}, `POST /api/connectors/gdrive/authorize` {origin, allow_import} → {url},
  `GET /api/connectors/gdrive/callback`, `POST /api/connectors/gdrive/sync` {options, overwrite},
  `GET /api/connectors/gdrive/files?q=&page_token=`, `POST /api/connectors/gdrive/import` {file_id}
- `GET|POST /api/opds/feeds`, `DELETE /api/opds/feeds/{id}`, `GET /api/opds/suggested`,
  `GET /api/opds/browse?url=`, `GET /api/opds/search?url=&q=`, `POST /api/opds/import`
  {href, title, authors, language, entry_id} → 202 + document

- `PUT /api/connectors/obsidian/auto` {minutes 0|15|60|1440}: export on a schedule (loop in
  `main.py`, once a minute; never overwrites edited notes; skipped while exports are locked)
- `GET /api/translation/languages`, `GET /api/documents/{id}/translations`,
  `POST /api/documents/{id}/translate` {language, provider?} → 202 job,
  `GET /api/translations/{job_id}`, `POST /api/translations/{job_id}/cancel`,
  `GET /api/documents/{id}/download` (always an attachment)
- `GET|POST /api/bookmarks` (`?document_id=`), `PATCH|DELETE /api/bookmarks/{id}`
- `POST /api/ai/quiz` {document_id, page_index?, count, language, level} → questions (not saved),
  `POST /api/ai/explain-picture` {document_id, page_index, bbox, language, level},
  `POST /api/ai/writing-help` {action feedback|clearer|next, text, language, level}
- `POST /api/clips` {url, title, author, html, language, to_obsidian} → 202 {document, created,
  obsidian_path, notice}

- `GET|POST /api/profiles`, `PATCH|DELETE /api/profiles/{id}`, `GET /api/profiles/active`,
  `POST /api/profiles/{id}/activate`, `POST /api/profiles/deactivate` {password}
- `GET|POST /api/sketches`, `GET|PATCH|DELETE /api/sketches/{id}`

## 6. Design system

Tokens live in `frontend/src/app/globals.css` (CSS variables + Tailwind `@theme inline`)
and are mirrored in `frontend/src/lib/theme.ts`. `<html data-theme="paper|dark"
data-overlay="none|cream|sage|slate">` is driven by `ThemeSync` from the store.

| Token | Warm Paper | Night | Note |
|---|---|---|---|
| canvas | `#FAF9F6` | `#111215` | |
| panel | `#F2F0EA` | `#181A1F` | |
| ink | `#1C1C1E` | `#ECECEF` | 16:1 |
| ink-muted | `#4B4B54` | `#B4B4BC` | spec `#5C5C66` was 6.3:1, darkened for AAA |
| accent (fills) | `#2563EB` | `#60A5FA` | Cobalt; non-text use |
| accent-text | `#1E40AF` | `#93C5FD` | accent as text, ≥7:1 |
| focus | `#D97706` | `#F59E0B` | Amber focus ring |
| tts-sentence | `rgba(37,99,235,.12)` | `rgba(96,165,250,.16)` | |
| tts-word | `#FDE047` | `#60A5FA` | spec dark `#3B82F6` max 5.3:1; lightened for AAA |
| tts-word-on-page / tts-sentence-on-page | `#FDE047` / `rgba(37,99,235,.14)` | same | PDF pages are white in every theme; drawn with `mix-blend-mode: multiply` |
| selection / selection-on-page | `rgba(37,99,235,.22)` / `.28` | `rgba(96,165,250,.3)` / same | word selection wash |
| annot-strike | `#B91C1C` | same | strikethrough line (non-text) |
| note-yellow…purple, note-ink | pastel papers + `#1C1C1E` | same | sticky notes; ink ≥ 13:1 on every paper |
| zone-read / zone-silent / zone-ignore | `#2563EB` / `#B45309` / `#6B6B75` | `#60A5FA` / `#F59E0B` / `#8B8B95` | Zone Editor strokes; behavior also shown by dash pattern |

Irlen overlays (light theme only): Soft Cream `#FDF6E3`, Sage Mist `#EEF5F0`,
Powder Slate `#EEF2F7` — applied as `.reading-surface` background.

Typography: UI = Inter (fallback Plus Jakarta Sans); reading = Newsreader, Literata,
Lexend, Atkinson Hyperlegible, OpenDyslexic, Inter; code/math = JetBrains Mono.
Live controls (ranges in `TYPE_RANGES`): size 14–40px, line height 1.2–2.2×,
tracking −0.02–0.2em, word spacing 0–0.6em, measure 40–100ch, Bionic toggle.
Reading surfaces must use the `.reading-surface` class so these apply.

Layout: collapsible left rail (Library, Bookmarks, Find Books, Extracted Notes, Mind Maps,
Writing Studio, Sketches, Settings) → exam banner → top bar → main canvas → toggleable right Inspector drawer.

## 7. Build plan & status

- [x] **Step 1** Scaffold, `CLAUDE.md`, DB schema + FTS5, theme tokens, fonts, shell, extension skeleton
- [x] **Step 2** Docling + PyMuPDF ingestion, page images, word boxes, zones; PDF.js + SVG overlay reader; Zone Editor
- [x] **Step 3** Kokoro TTS + word timestamps, `/api/tts/*`, 60fps dual-color sync, Magnified Focus Strip, MP3 export; Gemini voices + key settings
- [x] **Step 4** split in three blocks:
  - [x] **4a** 8 annotation kinds, 6 semantic highlighters + 2 circles, bubble quizzes, voice notes, Notes panel, study-outline extraction, read highlights / selection aloud
  - [x] **4b** Cornell notes, Vocabulary Builder, dictionary (offline + Gemini translation), Talking Calculator
  - [x] **4c** React Flow mind map → outline → split-screen draft, word prediction, speak-as-you-type, dictation, talking spell-check, APA/MLA/BibTeX citations; Spanish/French offline dictionaries and multilingual IPA
- [x] **Step 5** split in three blocks:
  - [x] **5a** AI routing (local-first, cloud fallback), hybrid RAG with page citations, Ask AI panel, summarize / explain with AI, AI settings
  - [x] **5b** Obsidian exporter (+ canvas, zip), Google Drive OAuth backup + import, OPDS catalogs (Bookshare not included)
  - [x] **5c** accommodation / exam locks (server-side), Excalidraw sketch boards, `docker-compose.yml`
- [x] **Step 6** document translation that keeps the layout (es, en, fr, de, hi), reading progress line,
  bookmarks, practice questions, explain a picture, writing help, working browser extension,
  scheduled Obsidian export, 98 languages for word translation.
  Left out on purpose: dragging text into Cornell notes (highlights already flow in), scheduled
  Google Drive sync (needs a test with a real OAuth client first), Bookshare (partner key)
- [x] **Step 7** offline web app (PWA) on GitHub Pages: device voices, IndexedDB, English and Spanish
  dictionaries, backup file
