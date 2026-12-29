package main

// documentReader is a small Python program, run with the libraries that come
// with Hermes. It lives in a Go file so the server stays one binary.
const documentReader = `"""Prints a PDF or Word file (stdin) as Markdown: python -I - pdf|docx.
Exit status 3 says that part of the text is missing.

Runs as the agent's own user, because the file is someone else's. It uses
the libraries that come with Hermes: pdfplumber, pypdfium2 and python-docx.
"""

import concurrent.futures
import io
import os
import re
import resource
import shutil
import subprocess
import sys
import threading
import time

LIMIT = 100 << 20
TABLES, SCANS = 120, 900  # seconds from the start, after which each is left out
resource.setrlimit(resource.RLIMIT_AS, (3 << 30, 3 << 30))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
started, partial = time.monotonic(), False


def cell(text):
    return re.sub(r"\s+", " ", text or "").strip().replace("|", "\\|")


def table(rows):
    rows = [[cell(c) for c in row] for row in rows]
    rows = [row for row in rows if any(row)]
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = ["| " + " | ".join(row) + " |" for row in rows]
    lines.insert(1, "|" + " --- |" * width)
    return "\n".join(lines)


def outside(boxes):
    def keep(item):
        x, y = (item["x0"] + item["x1"]) / 2, (item["top"] + item["bottom"]) / 2
        return not any(a <= x <= c and b <= y <= d for a, b, c, d in boxes)
    return keep


def layout(page):
    """The text of a page with its tables. Slow."""
    found = [t for t in page.find_tables() if len(t.rows) > 1]
    rest = page.filter(lambda o: o["object_type"] != "char" or outside([t.bbox for t in found])(o)) if found else page
    parts = [rest.extract_text() or ""] + [table(t.extract()) for t in found]
    page.close()
    return "\n\n".join(p for p in parts if p.strip())


def plain(pages, i):
    """Only its text. Fast."""
    page = pages[i]
    text = page.get_textpage().get_text_range().replace("\r\n", "\n").strip()
    page.close()
    return text


lock = threading.Lock()  # pdfium does one thing at a time


def scan(pages, i):
    """What Tesseract reads in a picture of the page."""
    global partial
    if time.monotonic() - started > SCANS:
        partial = True
        return ""
    with lock:
        page = pages[i]
        image = page.render(scale=min(200 / 72, 3500 / max(page.get_size())), grayscale=True).to_pil()
        page.close()
    picture = io.BytesIO()
    image.save(picture, "PNG")
    try:
        done = subprocess.run(["tesseract", "-", "-", "-l", "eng"], input=picture.getvalue(), capture_output=True, timeout=120,
                              env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    except subprocess.TimeoutExpired:
        partial = True
        return ""
    text = done.stdout.decode("utf-8", "replace").strip()
    return text and "<!-- read from a picture of the page, so check what matters in the original -->\n\n" + text


def pdf(data):
    global partial
    import pdfplumber
    import pypdfium2

    pages = pypdfium2.PdfDocument(data)
    can_scan = shutil.which("tesseract")
    with pdfplumber.open(io.BytesIO(data)) as doc, concurrent.futures.ThreadPoolExecutor(3) as pool:
        waiting = []  # pages in order, some still being read
        for i in range(len(pages)):
            text = ""
            if time.monotonic() - started < TABLES:
                try:
                    text = layout(doc.pages[i])
                except Exception:
                    pass  # the simpler way may work
            try:
                if not text:
                    with lock:
                        text = plain(pages, i)
                waiting.append(text or can_scan and pool.submit(scan, pages, i))
            except Exception:
                partial = True
                waiting.append("")
            while waiting and (i + 1 == len(pages) or not hasattr(waiting[0], "result") or waiting[0].done()):
                number, text = i + 2 - len(waiting), waiting.pop(0)
                if hasattr(text, "result"):
                    try:
                        text = text.result()
                    except Exception:
                        partial, text = True, ""
                if text:
                    yield f"<!-- page {number} -->\n\n{text}"


def docx(data):
    import docx as word
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = word.Document(io.BytesIO(data))
    for item in doc.iter_inner_content():
        if isinstance(item, Table):
            yield table([[c.text for c in row.cells] for row in item.rows])
            continue
        text = item.text.strip()
        if not text:
            continue
        style = (item.style.name if item.style is not None else "") or ""
        heading = re.match(r"Heading (\d)", style)
        if style == "Title":
            text = "# " + text
        elif heading:
            text = "#" * min(6, int(heading[1])) + " " + text
        elif style.startswith("List Number"):
            text = "1. " + text
        elif style.startswith("List") or item._p.pPr is not None and item._p.pPr.numPr is not None:
            text = "- " + text
        yield text


out, size = sys.stdout.buffer, 0
for part in {"pdf": pdf, "docx": docx}[sys.argv[1]](sys.stdin.buffer.read()):
    if not part:
        continue
    if size >= LIMIT:
        partial = True
        break
    block = part.encode("utf-8", "replace") + b"\n\n"
    size += len(block)
    out.write(block)
out.flush()
sys.exit(3 if partial else 0)
`
