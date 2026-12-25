"""Accuracy of the server's AI extraction on the rendered sample delivery orders.

Calls the real Gemini model once per sample (12 calls, a few cents in all).
Run with:  pytest -m llm tests/test_ocr_extract_eval.py -s

Samples come from tools/ocr-eval/generate_samples.py. Each call gets the
rendered page image and the sample's line text, with an empty phone result,
so the score is what the AI step reaches on its own. The phone's result can
only add to it through the merge.
"""

from __future__ import annotations

import json
import time
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from app import ocr_extract
from app.schemas import ExtractedDocument

SAMPLES = Path(__file__).resolve().parents[2] / "tools" / "ocr-eval" / "samples"
TARGET = 0.90

FIELDS = {
    "doNumber": "do_number",
    "supplierName": "supplier_name",
    "deliveryDate": "delivery_date",
    "poReference": "po_reference",
    "projectOrLocation": "project_or_location",
}

UNIT_ALIASES = {
    "PC": "PCS", "PIECE": "PCS", "PIECES": "PCS", "NO": "NOS", "SHEET": "SHT", "SHEETS": "SHT",
    "SHTS": "SHT", "LENGTH": "LEN", "LENGTHS": "LEN", "BAGS": "BAG", "BOXES": "BOX", "PAILS": "PAIL",
    "TONS": "TON", "TONNE": "TON", "TONNES": "TON", "M³": "M3",
}


def _compact(value) -> str:
    return re.sub(r"[\s.,:;'\"()]+", "", str(value or "")).upper()


def _words(value) -> list[str]:
    return [w for w in re.split(r"[^a-z0-9/.]+", str(value or "").lower()) if w]


def _text_ok(expected: str, actual) -> bool:
    want, have = _words(expected), _words(actual)
    if not want:
        return not have
    recall = sum(w in set(have) for w in want) / len(want)
    noise = sum(w not in set(want) for w in have) / len(have) if have else 0
    return recall >= 0.8 and noise <= 0.34


def _unit(value) -> str:
    key = _compact(value)
    return UNIT_ALIASES.get(key, key)


def score(truth: dict, doc: ExtractedDocument) -> list[tuple[str, bool, str, str]]:
    items = []
    for name, attr in FIELDS.items():
        expected = truth["fields"][name]
        actual = getattr(doc.fields, attr).value
        if expected is None:
            ok = not actual
        elif name in ("doNumber", "poReference"):
            ok = _compact(actual) == _compact(expected)
        elif name == "deliveryDate":
            ok = actual == expected
        else:
            ok = _text_ok(expected, actual)
        items.append((name, ok, str(expected), str(actual)))

    remaining = list(doc.materials)
    for want in truth["materials"]:
        match = next((m for m in remaining if _compact(m.code) == _compact(want["code"])), None)
        if match is None:
            match = next((m for m in remaining if _text_ok(want["description"], m.description)), None)
        if match is not None:
            remaining.remove(match)
        items += [
            ("material.description", match is not None and _text_ok(want["description"], match.description),
             want["description"], str(match and match.description)),
            ("material.code", match is not None and _compact(match.code) == _compact(want["code"]),
             want["code"], str(match and match.code)),
            ("material.quantity", match is not None and match.quantity == want["quantity"],
             str(want["quantity"]), str(match and match.quantity)),
            ("material.unit", match is not None and _unit(match.unit) == _unit(want["unit"]),
             want["unit"], str(match and match.unit)),
        ]
    return items


def _run_sample(folder: Path, settings) -> tuple[str, list]:
    truth = json.loads((folder / "truth.json").read_text(encoding="utf-8"))
    layout = json.loads((folder / "layout.json").read_text(encoding="utf-8"))
    device = ExtractedDocument(raw_text=layout["text"])
    started = time.monotonic()
    doc = ocr_extract.extract_document(
        (folder / "page.png").read_bytes(), "image/png", device, layout["text"], settings
    )
    LATENCIES[folder.name] = time.monotonic() - started
    return folder.name, score(truth, doc)


LATENCIES: dict[str, float] = {}


@pytest.mark.llm
def test_ai_extraction_accuracy_on_samples():
    settings = ocr_extract.load_settings()
    if not settings.has_credentials:
        pytest.skip(f"No credentials for {settings.provider}")
    folders = sorted(p for p in SAMPLES.iterdir() if (p / "truth.json").exists()) if SAMPLES.exists() else []
    if not folders:
        pytest.skip("No samples; run python tools/ocr-eval/generate_samples.py")

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda folder: _run_sample(folder, settings), folders))

    total = sum(len(items) for _, items in results)
    correct = sum(ok for _, items in results for _, ok, _, _ in items)
    by_item: dict[str, list[int]] = {}
    for _, items in results:
        for name, ok, _, _ in items:
            entry = by_item.setdefault(name, [0, 0])
            entry[0] += ok
            entry[1] += 1
    print(
        f"\nAI extraction ({settings.provider}, {settings.model}): "
        f"{100 * correct / total:.1f}% of items correct"
    )
    times = sorted(LATENCIES.values())
    print(
        f"  time per DO: median {times[len(times) // 2]:.1f} s, "
        f"slowest {times[-1]:.1f} s (the phone waits up to 45 s)"
    )
    for name, (good, count) in by_item.items():
        print(f"  {name:22} {good:3}/{count:<3} {100 * good / count:.0f}%")
    for sample, items in results:
        misses = [item for item in items if not item[1]]
        print(f"  {sample}: {len(items) - len(misses)}/{len(items)}")
        for name, _, expected, actual in misses[:6]:
            print(f'      x {name}: expected "{expected}", got "{actual}"')
    assert correct / total >= TARGET
