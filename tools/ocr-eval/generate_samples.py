"""Generate fictional delivery orders (DOs) for measuring OCR accuracy.

For each sample this writes, under tools/ocr-eval/samples/<id>/:
  page.html   the document
  page.png    a rendered image (print it or show it on a screen and scan it,
              and the backend AI eval sends it to the model)
  truth.json  the values a perfect reader would extract
  layout.json every rendered text line with its box, in the same shape as
              ML Kit's result (blocks -> lines -> corners). The layout and
              parser stages can be tested on it without a phone.

layout.json and truth.json are also copied to
mobile/__tests__/fixtures/ocr/synthetic/<id>/ for the Jest accuracy test.

layout.json is "perfect OCR with realistic layout": each table cell and
label is its own block, and blocks are put in column-major order, which is
how ML Kit scatters table rows. The "faint" samples also get character
confusions (O/0, I/1, S/5) like a weak print.

Every document is marked SAMPLE and uses made-up companies and numbers.

Usage (Windows, needs Microsoft Edge):
  python tools/ocr-eval/generate_samples.py
"""

from __future__ import annotations

import html
import json
import random
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "tools" / "ocr-eval" / "samples"
FIXTURE_DIR = ROOT / "mobile" / "__tests__" / "fixtures" / "ocr" / "synthetic"
EDGE_CANDIDATES = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
]

SUPPLIERS = [
    ("Kranji Building Supplies Pte Ltd", "18 Kranji Loop #02-11, Singapore 739555"),
    ("Tuas Bay Steel Trading Pte Ltd", "7 Tuas Avenue 21, Singapore 638900"),
    ("Mandai Ready Mix Concrete Pte Ltd", "45 Mandai Estate #01-02, Singapore 729920"),
    ("Senoko Timber & Board Pte Ltd", "3 Senoko Drive, Singapore 758201"),
    ("Pioneer Electrical Supplies Pte Ltd", "62 Pioneer Road North, Singapore 628505"),
    ("Changi Fasteners & Hardware Pte Ltd", "11 Changi South Street 3, Singapore 486122"),
]

PROJECTS = [
    "Tengah Garden Residences Block 12",
    "Punggol North Primary School Extension",
    "Woodlands Health Campus Car Park",
    "Bayshore Park Condominium Phase 2",
    "Jurong Lake District Office Tower B",
    "Sengkang Community Club Upgrading",
]

# code, description, unit, quantity choices
MATERIALS = [
    ("RB-T13-12", "High tensile rebar T13 x 12m", "PCS", [40, 60, 120, 200]),
    ("RB-T16-12", "High tensile rebar T16 x 12m", "PCS", [30, 50, 80]),
    ("OPC-50", "Ordinary Portland Cement 50kg", "BAG", [80, 100, 150, 240]),
    ("RMC-C32", "Ready mixed concrete Grade C32/40", "M3", [6, 7.5, 9, 12]),
    ("PLY-18", "Marine plywood 18mm 1220 x 2440", "SHT", [25, 40, 60]),
    ("BRC-A10", "BRC wire mesh A10 2.4m x 4.8m", "PCS", [20, 35, 50]),
    ("SB-M12", "Hex bolt M12 x 75 c/w nut and washer", "BOX", [4, 6, 10]),
    ("GI-25", "GI pipe 25mm x 6m class B", "LEN", [18, 24, 36]),
    ("CBL-4C", "PVC armoured cable 4C 16sqmm", "M", [100, 150, 250]),
    ("SAND-W", "Washed river sand", "TON", [5, 8, 12.5]),
    ("BLK-100", "Lightweight concrete block 100mm", "NOS", [300, 450, 600]),
    ("WP-20L", "Waterproofing membrane primer 20L", "PAIL", [3, 5, 8]),
    ("TMB-50", "Kempas timber 50 x 100 x 3.6m", "PCS", [40, 64, 90]),
    ("SC-M10", "Self drilling screw M10 x 25", "BOX", [12, 20]),
    ("SCF-TUBE", "Scaffold tube 48.3mm x 6m galvanised", "PCS", [50, 75, 100]),
    ("GRT-25", "Non-shrink cementitious grout 25kg", "BAG", [20, 30, 45]),
    ("EXP-JNT", "Expansion joint filler board 20mm", "PCS", [15, 25]),
    ("PVC-110", "uPVC drainage pipe 110mm x 3m", "LEN", [10, 16, 22]),
]

LONG_SUFFIX = [
    " to SS 560:2016, cut and bent per BBS",
    " (supplied in bundles of 10, tagged by grid line)",
    ", delivered on pallets with shrink wrap",
    " per approved shop drawing rev C",
]

DATE_FORMATS = {
    "dmy_slash": lambda d: d.strftime("%d/%m/%Y"),
    "d_mon_y": lambda d: f"{d.day} {d.strftime('%b')} {d.year}",
    "iso": lambda d: d.isoformat(),
    "mon_d_y": lambda d: f"{d.strftime('%b')} {d.day}, {d.year}",
    "d_mon_yy": lambda d: d.strftime("%d-%b-%y").upper(),
    "dmy_dot": lambda d: d.strftime("%d.%m.%Y"),
}


@dataclass
class Spec:
    id: str
    template: str  # classic | grid | stacked | landscape
    do_label: str
    po_label: str | None  # None = no PO on the document
    project_label: str
    date_label: str
    date_format: str
    rows: int
    wrap: bool = False
    faint: bool = False
    stamp: bool = False
    notes: list[str] = field(default_factory=list)


SPECS = [
    Spec("s01-classic", "classic", "DO No", "PO No", "Project", "Date", "dmy_slash", 5),
    Spec("s02-two-col-wrap", "classic", "D/O No.", "Your Ref", "Site", "Delivery Date", "d_mon_y", 6, wrap=True),
    Spec("s03-grid", "grid", "Delivery Order No", "Customer PO", "Deliver To", "Date", "iso", 5),
    Spec("s04-stacked", "stacked", "DELIVERY NOTE NO", "P/O NO", "JOB SITE", "DATE", "mon_d_y", 4),
    Spec("s05-long-table", "classic", "DO No", "PO No", "Project", "Date", "dmy_slash", 15),
    Spec("s06-landscape", "landscape", "DO Number", "PO Number", "Project", "Delivery Date", "d_mon_y", 7),
    Spec("s07-faint", "classic", "DO No", "PO No", "Project", "Date", "dmy_slash", 5, faint=True),
    Spec("s08-stamp", "classic", "DO No", "PO No", "Site", "Date", "d_mon_y", 5, stamp=True),
    Spec("s09-no-po", "grid", "DO No", None, "Deliver To", "Date", "dmy_dot", 6),
    Spec("s10-grid-wrap", "grid", "D/O No", "Cust PO", "Project", "Date", "dmy_slash", 12, wrap=True),
    Spec("s11-stacked-short-date", "stacked", "DELIVERY ORDER #", "PO NO", "SITE", "DATE", "d_mon_yy", 5),
    Spec("s12-ticket", "classic", "Ticket No", "Order Ref", "Job Site", "Date", "d_mon_y", 3),
]

CSS = """
* { box-sizing: border-box; }
body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111; background: #fff; }
.page { width: 1240px; min-height: 1754px; padding: 70px 80px; position: relative; }
.page.landscape { width: 1754px; min-height: 1240px; }
.sample { position: absolute; top: 24px; right: 80px; font-size: 14px; color: #b91c1c; letter-spacing: 2px; }
.company { font-size: 30px; font-weight: 700; }
.address { font-size: 16px; margin-top: 6px; color: #333; }
.title { font-size: 34px; font-weight: 700; letter-spacing: 3px; margin: 34px 0 24px; }
.head { display: flex; justify-content: space-between; gap: 40px; }
.kv { font-size: 19px; line-height: 1.9; }
.kv .lab { display: inline-block; min-width: 190px; font-weight: 700; }
table.items { width: 100%; border-collapse: collapse; margin-top: 34px; font-size: 18px; }
table.items th, table.items td { border: 1px solid #444; padding: 9px 10px; text-align: left; vertical-align: top; }
table.items th { background: #eee; }
td.num { text-align: right; }
table.grid { border-collapse: collapse; width: 100%; font-size: 19px; }
table.grid td { border: 1px solid #444; padding: 10px 12px; }
table.grid td.lab { background: #f3f3f3; font-weight: 700; width: 22%; }
.stack { display: flex; flex-wrap: wrap; gap: 26px 60px; margin-top: 10px; }
.stack .cell { min-width: 300px; }
.stack .lab { font-size: 13px; font-weight: 700; letter-spacing: 1.5px; color: #444; }
.stack .val { font-size: 21px; margin-top: 4px; }
.remarks { margin-top: 30px; font-size: 18px; }
.ack { margin-top: 50px; font-size: 17px; }
.sign { display: flex; gap: 120px; margin-top: 60px; font-size: 17px; }
.faint { font-family: "Courier New", monospace; color: #555; }
.faint table.items th, .faint table.items td { border-color: #999; }
.stamp { position: absolute; left: 640px; top: 760px; transform: rotate(-14deg); border: 5px solid rgba(200,30,30,.65);
         color: rgba(200,30,30,.65); font-size: 34px; font-weight: 700; padding: 10px 26px; letter-spacing: 3px; }
.desc-narrow { width: 30%; }
"""

# Dumps each rendered line as an ML Kit-like block -> line structure.
DUMP_SCRIPT = r"""
(function () {
  function blockOf(node) {
    var el = node.parentElement;
    while (el && el !== document.body && getComputedStyle(el).display.indexOf('inline') === 0) {
      el = el.parentElement;
    }
    return el;
  }
  var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  var groups = new Map();
  var order = [];
  var node;
  while ((node = walker.nextNode())) {
    if (!node.textContent.trim() || node.parentElement.closest('#dump,script,style')) continue;
    var block = blockOf(node);
    if (!groups.has(block)) { groups.set(block, []); order.push(block); }
    var range = document.createRange();
    for (var i = 0; i < node.textContent.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1);
      var rects = range.getClientRects();
      var ch = node.textContent[i];
      if (!rects.length) { groups.get(block).push({ ch: ' ', r: null }); continue; }
      var r = rects[0];
      groups.get(block).push({ ch: ch, r: { l: r.left, t: r.top, rt: r.right, b: r.bottom } });
    }
  }
  var blocks = [];
  order.forEach(function (block) {
    var lines = [];
    var current = null;
    groups.get(block).forEach(function (item) {
      if (!item.r) { if (current) current.text += ' '; return; }
      var mid = (item.r.t + item.r.b) / 2;
      if (!current || mid > current.b || mid < current.t) {
        current = { text: '', l: item.r.l, t: item.r.t, rt: item.r.rt, b: item.r.b };
        lines.push(current);
      }
      current.text += item.ch;
      current.l = Math.min(current.l, item.r.l); current.rt = Math.max(current.rt, item.r.rt);
      current.t = Math.min(current.t, item.r.t); current.b = Math.max(current.b, item.r.b);
    });
    var out = lines.map(function (line) {
      return { text: line.text.replace(/\s+/g, ' ').trim(),
               box: [Math.round(line.l), Math.round(line.t), Math.round(line.rt), Math.round(line.b)] };
    }).filter(function (line) { return line.text.length > 0; });
    if (out.length) blocks.push(out);
  });
  var pre = document.createElement('pre');
  pre.id = 'dump'; pre.style.display = 'none';
  pre.textContent = JSON.stringify({ width: document.documentElement.scrollWidth,
                                     height: document.documentElement.scrollHeight, blocks: blocks });
  document.body.appendChild(pre);
})();
"""


def fmt_qty(value: float) -> str:
    if float(value).is_integer():
        value = int(value)
        return f"{value:,}" if value >= 1000 else str(value)
    return str(value)


def build_sample(spec: Spec, index: int) -> tuple[str, dict]:
    rng = random.Random(1000 + index)
    supplier, address = SUPPLIERS[index % len(SUPPLIERS)]
    project = PROJECTS[index % len(PROJECTS)]
    prefix = "".join(word[0] for word in supplier.split() if word[0].isalpha())[:3].upper()
    do_number = f"{prefix}-DO-2026-{rng.randint(1000, 9999)}"
    if spec.template == "grid" and index % 2:
        do_number = f"DO{rng.randint(100000, 999999)}"
    po_number = f"PO-TSC-{rng.randint(10000, 99999)}" if spec.po_label else None
    delivery = date(2026, rng.randint(1, 12), rng.randint(1, 28))
    date_text = DATE_FORMATS[spec.date_format](delivery)

    chosen = rng.sample(MATERIALS, k=min(spec.rows, len(MATERIALS)))
    while len(chosen) < spec.rows:
        chosen.append(rng.choice(MATERIALS))
    materials = []
    for code, desc, unit, quantities in chosen:
        description = desc + (rng.choice(LONG_SUFFIX) if spec.wrap and rng.random() < 0.6 else "")
        materials.append({
            "code": code,
            "description": description,
            "quantity": rng.choice(quantities),
            "unit": unit,
        })

    esc = html.escape
    kv = [(spec.do_label, do_number), (spec.date_label, date_text)]
    if spec.po_label:
        kv.append((spec.po_label, po_number))
    kv.append((spec.project_label, project))

    if spec.template in ("classic", "landscape"):
        left = (f'<div class="kv"><div><span class="lab">Bill To:</span> Tiong Seng Contractors (Sample)</div>'
                f'<div><span class="lab">{esc(spec.project_label)}:</span> {esc(project)}</div></div>')
        right_rows = [(l, v) for l, v in kv if l != spec.project_label]
        right = '<div class="kv">' + "".join(
            f'<div><span class="lab">{esc(l)}:</span> {esc(v)}</div>' for l, v in right_rows) + "</div>"
        header = f'<div class="head">{left}{right}</div>'
    elif spec.template == "grid":
        cells = list(kv)
        if len(cells) % 2:
            cells.append(("Vehicle No", f"GBA{rng.randint(1000, 9999)}X"))
        rows = []
        for i in range(0, len(cells), 2):
            (l1, v1), (l2, v2) = cells[i], cells[i + 1]
            rows.append(f'<tr><td class="lab">{esc(l1)}</td><td>{esc(v1)}</td>'
                        f'<td class="lab">{esc(l2)}</td><td>{esc(v2)}</td></tr>')
        header = f'<table class="grid">{"".join(rows)}</table>'
    else:  # stacked
        header = '<div class="stack">' + "".join(
            f'<div class="cell"><div class="lab">{esc(l)}</div><div class="val">{esc(v)}</div></div>'
            for l, v in kv) + "</div>"

    extra_cols = spec.template == "landscape"
    desc_class = ' class="desc-narrow"' if spec.wrap else ""
    head_cells = ["S/N", "Item Code", f"Description"]
    if extra_cols:
        head_cells.append("Size")
    head_cells += ["Qty", "UOM" if extra_cols else "Unit"]
    if extra_cols:
        head_cells.append("Remarks")
    th = "".join(
        f'<th{desc_class if c == "Description" else ""}>{c}</th>' for c in head_cells)
    body = []
    for n, item in enumerate(materials, start=1):
        cells = [f"<td>{n}</td>", f"<td>{esc(item['code'])}</td>", f"<td>{esc(item['description'])}</td>"]
        if extra_cols:
            cells.append(f"<td>{rng.choice(['-', 'Std', 'As per BBS'])}</td>")
        cells += [f'<td class="num">{fmt_qty(item["quantity"])}</td>', f"<td>{item['unit']}</td>"]
        if extra_cols:
            cells.append(f"<td>{rng.choice(['', 'Partial', 'Fragile'])}</td>")
        body.append("<tr>" + "".join(cells) + "</tr>")
    table = f'<table class="items"><tr>{th}</tr>{"".join(body)}</table>'

    page_class = "page" + (" landscape" if spec.template == "landscape" else "") + (" faint" if spec.faint else "")
    stamp = f'<div class="stamp">RECEIVED {esc(date_text.upper())}</div>' if spec.stamp else ""
    doc = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>SAMPLE DO {esc(spec.id)}</title><style>{CSS}</style></head>
<body><div class="{page_class}">
<div class="sample">SAMPLE - NOT A REAL DOCUMENT</div>
<div class="company">{esc(supplier)}</div>
<div class="address">{esc(address)} &nbsp; Tel: 6{rng.randint(1000000, 9999999)}</div>
<div class="title">DELIVERY ORDER</div>
{header}
{table}
<div class="remarks"><b>Remarks:</b> Please call the site supervisor 30 minutes before arrival.</div>
<div class="ack">Received the above goods in good order and condition.</div>
<div class="sign"><div>Received by: ____________________</div><div>Date: ______________</div></div>
{stamp}
</div>
<script>{DUMP_SCRIPT}</script>
</body></html>"""

    truth = {
        "id": spec.id,
        "fields": {
            "doNumber": do_number,
            "supplierName": supplier,
            "deliveryDate": delivery.isoformat(),
            "poReference": po_number,
            "projectOrLocation": project,
        },
        "materials": [
            {"description": m["description"], "code": m["code"], "quantity": m["quantity"], "unit": m["unit"]}
            for m in materials
        ],
        "variant": {
            "template": spec.template, "dateText": date_text, "wrap": spec.wrap,
            "faint": spec.faint, "stamp": spec.stamp,
        },
    }
    return doc, truth


CONFUSIONS = {"O": "0", "0": "O", "I": "1", "1": "I", "S": "5", "B": "8"}


def add_noise(text: str, rng: random.Random, rate: float) -> str:
    return "".join(CONFUSIONS[c] if c in CONFUSIONS and rng.random() < rate else c for c in text)


def to_mlkit(dump: dict, faint: bool, seed: int) -> dict:
    """Convert the dump to ML Kit's shape, in column-major block order."""
    rng = random.Random(seed)
    width = dump["width"]
    blocks = []
    for lines in dump["blocks"]:
        out_lines = []
        for line in lines:
            left, top, right, bottom = line["box"]
            text = add_noise(line["text"], rng, 0.04) if faint else line["text"]
            out_lines.append({
                "text": text,
                "corners": [{"x": left, "y": top}, {"x": right, "y": top},
                            {"x": right, "y": bottom}, {"x": left, "y": bottom}],
                "confidence": 0.72 if faint else 0.95,
            })
        first = lines[0]["box"]
        blocks.append((first[0], first[1], {"text": "\n".join(l["text"] for l in out_lines), "lines": out_lines}))
    # ML Kit tends to read down one column of the page before the next.
    column = width / 3
    blocks.sort(key=lambda item: (int(item[0] // column), item[1]))
    ordered = [b for _, _, b in blocks]
    return {
        "width": width,
        "height": dump["height"],
        "text": "\n".join(b["text"] for b in ordered),
        "blocks": ordered,
    }


def find_edge() -> Path:
    for candidate in EDGE_CANDIDATES:
        if candidate.exists():
            return candidate
    sys.exit("Microsoft Edge was not found; it is needed to render the samples.")


def render(edge: Path, html_path: Path, png_path: Path, landscape: bool) -> dict:
    size = "1754,1240" if landscape else "1240,1754"
    url = html_path.resolve().as_uri()
    common = [str(edge), "--headless", "--disable-gpu", "--hide-scrollbars", f"--window-size={size}",
              "--virtual-time-budget=3000"]
    subprocess.run(common + [f"--screenshot={png_path.resolve()}", url], check=True, capture_output=True)
    dom = subprocess.run(common + ["--dump-dom", url], check=True, capture_output=True, text=True,
                         encoding="utf-8").stdout
    match = re.search(r'<pre id="dump"[^>]*>(.*?)</pre>', dom, re.S)
    if not match:
        raise RuntimeError(f"No layout dump in {html_path}")
    return json.loads(html.unescape(match.group(1)))


def main() -> None:
    edge = find_edge()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if FIXTURE_DIR.exists():
        shutil.rmtree(FIXTURE_DIR)
    FIXTURE_DIR.mkdir(parents=True)
    for index, spec in enumerate(SPECS):
        folder = OUT_DIR / spec.id
        folder.mkdir(parents=True, exist_ok=True)
        doc, truth = build_sample(spec, index)
        html_path = folder / "page.html"
        html_path.write_text(doc, encoding="utf-8")
        dump = render(edge, html_path, folder / "page.png", spec.template == "landscape")
        layout = to_mlkit(dump, spec.faint, seed=index)
        (folder / "truth.json").write_text(json.dumps(truth, indent=2), encoding="utf-8")
        (folder / "layout.json").write_text(json.dumps(layout, indent=1), encoding="utf-8")
        fixture = FIXTURE_DIR / spec.id
        fixture.mkdir()
        shutil.copy(folder / "truth.json", fixture / "truth.json")
        shutil.copy(folder / "layout.json", fixture / "layout.json")
        print(f"{spec.id}: {len(layout['blocks'])} blocks, {len(truth['materials'])} materials")
    print(f"Samples in {OUT_DIR}")


if __name__ == "__main__":
    main()
