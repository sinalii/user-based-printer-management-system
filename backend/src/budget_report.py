"""Page-based budget summaries. A job can count against several cycles."""
from html import escape
from collections import defaultdict

COUNTS = ["normal_pages", "approved_extra_pages", "adjustment_pages", "total_pages",
          "printed_pages", "reserved_pages", "remaining_pages", "pending_pages"]
NOTES = [
    "Red printed totals indicate usage above the normal monthly allowance, even when extra pages remain.",
    "Normal pages use the recurring allowance. For one-time plans, we subtract approved extras from the total, with a minimum of zero.",
    "Normal + approved extras + adjustments = total. Adjustments show any difference from the saved limit.",
    "Remaining = total less printed and reserved pages. Pending requests do not increase the budget.",
    "Daily, weekly and monthly limits can overlap. Review each cycle separately.",
]


def breakdown(fields, rows):
    plans = [dict(zip(fields, row)) for row in rows]
    groups = defaultdict(list)
    approvals = []
    for plan in plans:
        if plan["status"] == "Active":
            groups[plan["cycle"]].append(plan)
        for event in plan["approvals"] or []:
            approvals.append([plan["department"], plan["cycle"], plan["period"], event["request"],
                              event["approved"], event["pages"]])
    totals = [[cycle.capitalize(), len(group)] + [sum(p[key] for p in group) for key in COUNTS]
              for cycle, group in groups.items()]
    return plans, totals, approvals


def above_monthly(plan):
    return plan["cycle"] == "monthly" and plan["printed_pages"] > plan["normal_pages"]


def above_monthly_total(row):
    return row[0] == "Monthly" and row[2 + COUNTS.index("printed_pages")] > row[2 + COUNTS.index("normal_pages")]


def budget_sheets(book, fields, rows, add):
    from openpyxl.styles import Font, PatternFill, Alignment

    plans, totals, approvals = breakdown(fields, rows)
    summary = add(book, "Budget Quota", ["Active cycle", "Plans", *COUNTS], totals)
    columns = [key for key in fields if key != "approvals"]
    register = add(book, "Department plans", columns, [[p[k] for k in columns] for p in plans])
    extras = add(book, "Approved extras", ["Department", "Cycle", "Period", "Request ID",
                 "Approved (SLT)", "Extra pages"], approvals)
    register.freeze_panes = "C2"
    for sheet in (summary, register, extras):
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0
        sheet.print_title_rows = "1:1"
        for col in sheet.columns:
            heading = col[0].value
            for cell in col[1:]:
                if isinstance(cell.value, (float, int)) and heading != "Request ID":
                    cell.number_format = '#,##0;[Red](#,##0);0'
                if heading in ("Approved extra pages", "Extra pages", "Total pages", "Remaining pages"):
                    cell.fill = PatternFill("solid", fgColor="DCF5EE" if "extra" in heading.lower() else "E1EDFF")
                    cell.font = Font(bold=True, color="103E62")
    for row, plan in enumerate(plans, 2):
        if above_monthly(plan):
            register.cell(row, columns.index("printed_pages") + 1).font = Font(bold=True, color="B42338")
    for row, values in enumerate(totals, 2):
        if above_monthly_total(values):
            summary.cell(row, 3 + COUNTS.index("printed_pages")).font = Font(bold=True, color="B42338")
    for sheet, count, message in [(summary, totals, "No active plans"), (extras, approvals, "No approved extras")]:
        if not count:
            sheet.cell(2, 1, message)
    missing = [p["department"] for p in plans if p["status"] == "No active plan"]
    line = summary.max_row + 3
    for note in [*NOTES, f"Departments without an active plan: {len(missing)}. See Department plans for details."]:
        summary.merge_cells(start_row=line, start_column=1, end_row=line, end_column=10)
        cell = summary.cell(line, 1, note)
        cell.font = Font(color="153E6B")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        summary.row_dimensions[line].height = 24
        line += 1
    for letter in ("A", "B"):
        register.column_dimensions[letter].width = max(22, register.column_dimensions[letter].width)
    extras.column_dimensions["E"].width = 24


def budget_pdf(doc, stamp, fields, rows):
    import pymupdf as fitz

    plans, totals, approvals = breakdown(fields, rows)
    css = """
      body { margin:0; font-family:sans-serif; color:#153e6b; font-size:9pt }
      table { width:100%; border-collapse:collapse }
      td,th { padding:5pt; vertical-align:top; text-align:left }
      th { background-color:#153e6b; color:white }
      .stripe { background-color:#eff5fd }
      .extra { color:#006750; background-color:#e2f7f1; font-weight:bold }
      .total { background-color:#ddeafe; font-weight:bold }
      .negative { color:#a51e35; font-weight:bold }
      h2 { font-size:12pt; margin:0 0 6pt 0; color:#153e6b }
    """
    def new_page():
        page = doc.new_page(width=842, height=595)
        page.insert_text((32, 30), "PRINTPILOT     /     DEPARTMENT PLANNING", fontsize=9, color=(0.12, 0.33, 0.57))
        page.insert_text((32, 57), "Budget Quota", fontsize=21, fontname="hebo", color=(0.06, 0.18, 0.32))
        page.insert_text((650, 54), stamp, fontsize=10)
        page.insert_text((32, 575), "All allocations in pages    /    Times in Sri Lanka", fontsize=9)
        page.insert_text((750, 575), f"Page {doc.page_count}", fontsize=9)
        return page, 78

    def cell(value, heading, over=False):
        style = {"Extra": "extra", "Total": "total", "Remaining": "total"}.get(heading, "")
        if isinstance(value, (int, float)):
            if value < 0 or (heading == "Printed" and over):
                style = "negative"
            text = str(value) if heading == "Request" else f"{value:,.0f}"
        else:
            text = escape(str(value)) if value is not None else "-"
        return f'<td class="{style}">{text}</td>'

    page, y = new_page()

    def section(name, headers, data, warnings=None):
        nonlocal page, y
        start = 0
        while start < len(data):
            if y > 477:
                page, y = new_page()
            count = min(21, len(data)-start)
            while True:
                header = "".join(f"<th>{h}</th>" for h in headers)
                body = ""
                for i, values in enumerate(data[start:start+count]):
                    over = warnings is not None and warnings[start+i]
                    cells = "".join(cell(v, h, over) for v, h in zip(values, headers))
                    body += ('<tr class="stripe">' if i % 2 == 0 else '<tr>') + cells + "</tr>"
                title = name + (" (continued)" if start else "")
                markup = f"<h2>{title}</h2><table><tr>{header}</tr>{body}</table>"
                spare, _ = page.insert_htmlbox(fitz.Rect(32, y, 810, 548), markup, css=css, scale_low=0.97)
                if spare >= 0:
                    y = 548 - spare + 16
                    start += count
                    break
                if count > 1:
                    count = max(1, count - max(1, count // 4))
                elif y > 78:
                    page, y = new_page()
                else:
                    raise ValueError("Budget row is too large")

    amounts = ["Normal", "Extra", "Adj.", "Total", "Printed", "Reserved", "Remaining", "Pending"]
    section("Active budgets by cycle", ["Cycle", "Plans", *amounts], totals, [above_monthly_total(row) for row in totals])
    for status in ("Active", "No active plan", "Upcoming", "Ended"):
        group = [p for p in plans if p["status"] == status]
        if status == "No active plan":
            section("Departments without an active plan", ["Department"], [[p["department"]] for p in group])
            continue
        section(status + " department plans", ["Department", "Cycle", "Start / end", *amounts, "Renewal"],
                [[p["department"], p["cycle"], p["start_date"] + " / " + p["end_date"],
                  *[p[k] for k in COUNTS], p["renewal_pages"]] for p in group], [above_monthly(p) for p in group])
    section("Approved extra pages", ["Department", "Cycle", "Period", "Request", "Approved (SLT)", "Extra"], approvals)
    if y > 450:
        page, y = new_page()
    notes = (["No approved extra pages."] if not approvals else []) + NOTES
    for note in notes:
        page.insert_text((32, y + 10), note, fontsize=9, color=(0.21, 0.32, 0.47))
        y += 14
    return doc.tobytes(garbage=4, deflate=True)
