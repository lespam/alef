# LuminaRead developer commands. Run `make help`.
.PHONY: help install install-backend install-frontend init-db reference-data dev dev-backend dev-frontend test lint typecheck build check

help:
	@grep -E '^[a-z-]+:.*?## ' $(MAKEFILE_LIST) | awk -F':.*?## ' '{printf "  %-18s %s\n", $$1, $$2}'

install: install-backend install-frontend ## Install backend + frontend dependencies

install-backend: ## uv sync (core + light reference extra; EXTRAS=tts|ingest|all for ML pipelines)
	cd backend && uv sync --extra reference $(if $(EXTRAS),--extra $(EXTRAS),)

reference-data: ## Download offline dictionaries once (WordNet + Wiktionary; LANGS="es fr" adds French)
	cd backend && uv run python -m scripts.reference_data "$(or $(LANGS),es)"

install-frontend: ## npm install
	cd frontend && npm install

init-db: ## Create SQLite schema + FTS5 and seed defaults
	cd backend && uv run python -m scripts.init_db

dev-backend: ## FastAPI on :8000 with reload
	cd backend && uv run uvicorn app.main:app --reload --port 8000

dev-frontend: ## Next.js on :3000
	cd frontend && npm run dev

dev: ## Run backend and frontend together (Ctrl+C stops both)
	$(MAKE) -j2 dev-backend dev-frontend

test: ## Backend tests
	cd backend && uv run pytest -q

lint: ## Backend lint + format check
	cd backend && uv run ruff check . && uv run ruff format --check .

typecheck: ## Frontend type check
	cd frontend && npm run typecheck

build: ## Frontend production build
	cd frontend && npm run build

check: lint test typecheck build ## Everything CI should run
