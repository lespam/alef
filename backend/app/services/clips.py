"""Web clips: turn the article HTML sent by the browser extension into a clean document."""

from __future__ import annotations

from html import escape

from app.models import ZoneKind
from app.services.text_extract import Block, html_blocks


def blocks(html: str) -> list[Block]:
    """Readable blocks only: scripts, menus, forms and attributes never get through."""
    return html_blocks(html)[0]


def clean_html(title: str, items: list[Block]) -> str:
    body: list[str] = []
    for kind, text, level in items:
        tag = {
            ZoneKind.HEADING: f"h{min(max(level or 2, 1), 6)}",
            ZoneKind.LIST_ITEM: "li",
            ZoneKind.CODE: "pre",
        }.get(kind, "p")
        body.append(f"<{tag}>{escape(text)}</{tag}>")
    return (
        '<!doctype html>\n<html><head><meta charset="utf-8">'
        f"<title>{escape(title)}</title></head>\n<body>\n" + "\n".join(body) + "\n</body></html>\n"
    )


def markdown(title: str, url: str, items: list[Block]) -> str:
    out = [f"# {title}", f"[Original page](<{url.replace('>', '%3E')}>)"]
    for kind, text, level in items:
        if kind == ZoneKind.HEADING:
            if text != title:
                out.append(f"{'#' * min(max(level or 2, 2), 6)} {text}")
        elif kind == ZoneKind.LIST_ITEM:
            out.append(f"- {text}")
        elif kind == ZoneKind.CODE:
            out.append(f"```\n{text}\n```")
        else:
            out.append(text)
    return "\n\n".join(out)
