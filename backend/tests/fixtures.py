"""Builders for small, deterministic test documents."""

import io
import zipfile

import pymupdf

LEFT = "Alpha column text begins here. It continues on the left side."
RIGHT = "Beta column text is on the right. Read it after the left one."


def two_column_pdf(pages: int = 2) -> bytes:
    doc = pymupdf.open()
    for n in range(pages):
        page = doc.new_page(width=612, height=792)
        page.insert_text((72, 30), "Journal of Reading Studies", fontsize=9)
        page.insert_textbox(pymupdf.Rect(72, 80, 540, 120), f"Chapter {n + 1} Title", fontsize=22)
        page.insert_textbox(pymupdf.Rect(72, 150, 290, 400), LEFT, fontsize=11)
        page.insert_textbox(pymupdf.Rect(322, 150, 540, 400), RIGHT, fontsize=11)
        page.insert_text((300, 770), str(n + 1), fontsize=9)
    data = doc.tobytes()
    doc.close()
    return data


def blank_image_png() -> bytes:
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 100), 0)
    pix.clear_with(255)
    return pix.tobytes("png")


def docx_bytes() -> bytes:
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = (
        f'<w:document xmlns:w="{w}"><w:body>'
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Essay Title</w:t></w:r></w:p>'
        "<w:p><w:r><w:t>First paragraph of the essay.</w:t></w:r></w:p>"
        "</w:body></w:document>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", body)
    return buf.getvalue()
