# alef — LuminaRead

**assistive-literacy-executive-function**

LuminaRead is a local-first assistive reading, active-study and scaffolded-writing
workspace (Kurzweil 3000 feature parity, modern editorial UI, hybrid local/cloud AI,
Google Drive and Obsidian connectors).

```bash
make install     # backend (uv) + frontend (npm)
make init-db     # create backend/data/luminaread.db
make dev         # API on :8000, web app on :3000
```

Load the browser companion from `extension/` via `chrome://extensions` → *Load unpacked*.

See [CLAUDE.md](./CLAUDE.md) for architecture, schema and conventions.
