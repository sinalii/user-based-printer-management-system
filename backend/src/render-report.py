"""Read one authorized report on stdin and return a PDF or workbook on stdout."""
import html
import io
import json
import re
import sys
from datetime import datetime, timedelta, timezone


def label(field):
    return re.sub(r"([a-z])([A-Z])", r"\1 \2", field).replace("_", " ").capitalize()


def add_sheet(book, title, fields, rows):
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    sheet = book.create_sheet(title)
    sheet.freeze_panes = "A2"
    sheet.sheet_view.showGridLines = False
    header = PatternFill("solid", fgColor="153E6B")
    stripe = PatternFill("solid", fgColor="EEF4FD")
    sheet.append([label(field) for field in fields])
    sheet.row_dimensions[1].height = 24
    for cell in sheet[1]:
        cell.fill = header
        cell.font = Font(bold=True, color="FFFFFF")
        cell.alignment = Alignment(vertical="center")
    for index, row in enumerate(rows, 2):
        for column, value in enumerate(row, 1):
            cell = sheet.cell(index, column, value)
            if isinstance(value, str):
                cell.data_type = "s"  # User-provided text must never become a formula.
            if index % 2 == 0:
                cell.fill = stripe
    for column in sheet.columns:
        width = max(len(str(cell.value or "")) for cell in column)
        sheet.column_dimensions[get_column_letter(column[0].column)].width = min(65, max(16, width + 5))
    sheet.auto_filter.ref = sheet.dimensions
    return sheet


def workbook(title, fields, rows, budget=False):
    from openpyxl import Workbook
    book = Workbook()
    book.remove(book.active)
    if budget:
        from budget_report import budget_sheets
        budget_sheets(book, fields, rows, add_sheet)
    else:
        add_sheet(book, title, fields, rows)
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def pdf(title, fields, rows, budget=False):
    import pymupdf as fitz

    stamp = datetime.now(timezone(timedelta(hours=5, minutes=30))).strftime("%d %b %Y  %H:%M SLT")
    doc = fitz.open()
    doc.set_metadata({"title": title, "author": "PrintPilot"})
    if budget:
        from budget_report import budget_pdf
        return budget_pdf(doc, stamp, fields, rows)
    css = """
        body { font-family: sans-serif; font-size: 9pt; margin: 0; color: #102d52 }
        table { border-collapse: collapse; width: 100% }
        th, td { text-align: left; padding: 5pt; vertical-align: top }
        th { background-color: #153e6b; color: white }
        .stripe { background-color: #eef4fd }
    """
    headings = "".join("<th>" + html.escape(label(key)) + "</th>" for key in fields)

    def cell(value):
        text = "" if value is None else str(value)
        # Allow long IDs to wrap without enlarging the whole table.
        text = re.sub(r"(\S{14})(?=\S)", r"\1" + chr(8203), text)
        return "<td>" + html.escape(text).replace("\n", "<br>") + "</td>"

    position = 0
    while position < len(rows) or not doc.page_count:
        page = doc.new_page(width=842, height=595)
        page.insert_text((32, 30), "PRINTPILOT     /     REPORTS", fontsize=9, color=(0.12, 0.33, 0.57))
        page.insert_text((32, 57), title, fontsize=19, fontname="hebo", color=(0.06, 0.18, 0.32))
        page.insert_text((650, 55), stamp, fontsize=10)
        page.insert_text((32, 572), f"{len(rows):,} records", fontsize=9)
        page.insert_text((750, 572), f"Page {doc.page_count}", fontsize=9)
        size = min(24, len(rows) - position)
        while True:
            body = "".join(
                ('<tr class="stripe">' if i % 2 == 0 else '<tr>') + "".join(map(cell, row)) + "</tr>"
                for i, row in enumerate(rows[position:position + size])
            )
            markup = f"<table><tr>{headings}</tr>{body}</table>"
            if not rows:
                markup += "<p>No records available.</p>"
            spare, _ = page.insert_htmlbox(fitz.Rect(32, 74, 810, 550), markup, css=css,
                                           scale_low=0.90 if size > 1 else 0)
            if spare >= 0:
                break
            if size <= 1:
                raise ValueError("Report row cannot fit on the page")
            size = max(1, size - max(1, size // 5))
        position += size
    return doc.tobytes(garbage=4, deflate=True)


if __name__ == "__main__":
    render = {"xlsx": workbook, "pdf": pdf}[sys.argv[1]]
    sys.stdout.buffer.write(render(**json.load(sys.stdin.buffer)))
