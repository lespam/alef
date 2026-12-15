# LuminaRead API. Build arg EXTRAS picks optional features (see CLAUDE.md §2).
FROM python:3.12-slim
ARG EXTRAS="reference,stt"
ENV PYTHONUNBUFFERED=1 PYTHONPATH=/app UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
    LUMINA_DATA_DIR=/data LUMINA_DATABASE_URL=sqlite+aiosqlite:////data/luminaread.db
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tesseract-ocr espeak-ng \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project $(echo ",$EXTRAS" | sed 's/,\([a-z]\+\)/ --extra \1/g')
COPY app ./app
COPY scripts ./scripts
VOLUME /data
EXPOSE 8000
HEALTHCHECK CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')"
CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
