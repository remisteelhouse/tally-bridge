"""Makes the test PDFs: python3 make.py (needs reportlab). All names and numbers are invented."""
from decimal import Decimal as D, ROUND_HALF_UP
from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle

OUT = Path(__file__).parent
P = ParagraphStyle("p", fontName="Helvetica", fontSize=8.5, leading=11)
W = [23, 225, 45, 56, 34, 62, 79]
r2 = lambda d: d.quantize(D("0.01"), ROUND_HALF_UP)

def inr(d):
    neg, s = d < 0, f"{abs(d):.2f}"
    i, f = s.split("."); head, tail = i[:-3], i[-3:]
    parts = []
    while head: parts.insert(0, head[-2:]); head = head[:-2]
    return ("-" if neg else "") + ",".join(parts + [tail]) + "." + f

def make(name, seller, gstin, buyer, pi, date, pos, lines, charges, taxes):
    doc = SimpleDocTemplate(str(OUT / name), pagesize=A4, leftMargin=35, rightMargin=35, topMargin=35, bottomMargin=40, title=pi, invariant=1)
    head = [[Paragraph(f'<para align="center"><font size="16"><b>{seller}</b></font></para>', P)], [Paragraph(f'<para align="center"><b>GSTIN:</b> {gstin} | <b>Email:</b> sales@example.com</para>', P)], [Paragraph('<para align="center"><b>PROFORMA INVOICE</b></para>', P)]]
    info = f"<b>PI No.:</b> {pi}<br/><b>Date:</b> {date}<br/><b>Validity:</b> Rates valid for 1 day / subject to market change<br/><b>Place of Supply:</b> {pos}"
    rows, taxable = [["Sr", "Description of Goods", "HSN", "Qty", "Unit", "Rate (Rs.)", "Amount (Rs.)"]], D(0)
    for n, (d, hsn, q, u, rate) in enumerate(lines, 1):
        a = r2(D(q) * D(rate)); taxable += a
        rows.append([str(n), Paragraph(d, P), hsn, q, u, inr(D(rate)), inr(a)])
    for d, a in charges: taxable += D(a); rows.append(["", Paragraph(d, P), "", "", "", "", inr(D(a))])
    tot, foot = taxable, [["Taxable Value", inr(taxable)]]
    for k, r in taxes: a = r2(taxable * D(r) / 100); tot += a; foot.append([f"{k} @ {r}%", inr(a)])
    grand = tot.quantize(D(1), ROUND_HALF_UP); foot += [["Round Off", inr(grand - tot)], ["GRAND TOTAL", inr(grand)]]
    grid = [("FONTSIZE", (0, 0), (-1, -1), 8.5), ("GRID", (0, 0), (-1, -1), .5, colors.grey), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("ALIGN", (3, 0), (3, -1), "RIGHT"), ("ALIGN", (5, 0), (6, -1), "RIGHT"), ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold")]
    doc.build([Table(head, [524]), Table([[Paragraph(f"<b>Bill To:</b><br/>{buyer}", P), Paragraph(info, P)]], [310, 214], style=[("VALIGN", (0, 0), (-1, -1), "TOP")]),
        Table(rows, W, repeatRows=1, style=TableStyle(grid)), Table(foot, [445, 79], style=[("ALIGN", (0, 0), (-1, -1), "RIGHT"), ("FONTSIZE", (0, 0), (-1, -1), 8.5)]),
        Paragraph("Amount in words: Rupees Only", P), Paragraph("Terms &amp; Conditions:<br/>1. Freight Rs. 9,999 extra.<br/>2. Ref.: Shed-2 material.", P)])

A, B = ("ACME STEEL CENTRE", "24AAPFU0939F1Z1"), ("BETA STEEL", "27AAPFU0939F1ZV")
make("igst.pdf", *A, "TEST ENERGY WORKS<br/>Wada, Palghar, Maharashtra", "ASC/PI/2026-27/001", "21-12-2026", "Maharashtra (27)",
     [("MS Square Pipe 125 x 125 x 4 mm (31 Nos)", "7306", "2766.59", "Kg", "71"), ('MS Pipe 4" NB, 10 mm thk', "7304", "18.3", "Mtr", "2850"), ("SS Plate 4' x 8' x 5 mm (5 Nos)", "7219", "589.38", "Kg", "225")],
     [("Loading charges @ Rs. 0.50/kg on approx 12,970 kg (incl. pipe approx 480 kg and other loose material)", "6484.82"), ("Freight charges", "15000")], [("IGST", "18")])
make("cgst.pdf", *A, "M/s. LOCAL FABRICATORS<br/>Vapi, Gujarat<br/>GSTIN: 24AAPFU0939F1Z1", "ASC/PI/2026-27/002", "03/04/2026", "Gujarat (24)",
     [("MS Plate 1250 x 2500 x 10 mm with holes drilled as per drawing no. 14 revision B, edges ground and primed, one coat of red oxide, bundled in lots of five", "7208", "1000.37", "Kg", "66.10"), ("MS Angle 50 x 50 x 6 mm", "7216", "1.255", "MT", "61500")],
     [("Discount", "-500")], [("CGST", "9"), ("SGST", "9")])
make("long.pdf", *B, "BIG PROJECTS LTD<br/>Pune, Maharashtra", "BS/2026-27/77", "5-Jan-2026", "Maharashtra (27)",
     [(f"MS Beam {100 + i} x 75 mm ({i} Nos)", "7216", f"{100 + i}.5", "Kg", "70.25") for i in range(1, 61)], [("Freight charges", "2500")], [("CGST", "9"), ("SGST", "9")])
c = canvas.Canvas(str(OUT / "scan.pdf"), pagesize=A4, invariant=1); c.rect(50, 50, 400, 600); c.save()
