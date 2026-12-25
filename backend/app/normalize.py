"""Text and unit normalisation for supplier and PO matching.

The helpers handle different supplier naming conventions, abbreviations and
units of measurement. They are pure functions so they are easy to test.
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher

# Legal suffixes and filler words do not identify a supplier.
LEGAL_WORDS = {
    "PTE",
    "PTY",
    "LTD",
    "LIMITED",
    "SDN",
    "BHD",
    "BERHAD",
    "INC",
    "LLC",
    "CO",
    "COMPANY",
    "CORP",
    "CORPORATION",
    "THE",
    "AND",
    "OF",
    "ENTERPRISE",
    "ENTERPRISES",
}

# Common construction and OCR abbreviations. Keys are upper-case tokens.
TOKEN_ALIASES = {
    "CEM": "CEMENT",
    "CONC": "CONCRETE",
    "RM": "READYMIX",
    "REBAR": "REBAR",
    "BLDG": "BUILDING",
    "MATL": "MATERIALS",
    "MATLS": "MATERIALS",
    "SUPP": "SUPPLIES",
    "H/W": "HARDWARE",
    "STEEL": "STEEL",
    "PVC": "PVC",
    "OPC": "OPC",
}

UNIT_ALIASES = {
    "bag": "bag",
    "bags": "bag",
    "bgs": "bag",
    "sack": "bag",
    "sacks": "bag",
    "piece": "piece",
    "pieces": "piece",
    "pc": "piece",
    "pcs": "piece",
    "nos": "piece",
    "no": "piece",
    "unit": "piece",
    "units": "piece",
    "each": "piece",
    "ea": "piece",
    "kg": "kg",
    "kgs": "kg",
    "kilogram": "kg",
    "kilograms": "kg",
    "g": "g",
    "gram": "g",
    "grams": "g",
    "tonne": "tonne",
    "tonnes": "tonne",
    "ton": "tonne",
    "tons": "tonne",
    "mt": "tonne",
    "m3": "m3",
    "cum": "m3",
    "cubicmeter": "m3",
    "cubicmetre": "m3",
    "cubicmeters": "m3",
    "cubicmetres": "m3",
    "l": "litre",
    "ltr": "litre",
    "litre": "litre",
    "litres": "litre",
    "liter": "litre",
    "liters": "litre",
    "m": "m",
    "metre": "m",
    "metres": "m",
    "meter": "m",
    "meters": "m",
    "mm": "mm",
    "cm": "cm",
    "length": "length",
    "lengths": "length",
    "len": "length",
    "roll": "roll",
    "rolls": "roll",
    "sheet": "sheet",
    "sheets": "sheet",
    "box": "box",
    "boxes": "box",
    "set": "set",
    "sets": "set",
    "pair": "pair",
    "pairs": "pair",
    "bundle": "bundle",
    "bundles": "bundle",
    "pallet": "pallet",
    "pallets": "pallet",
    "drum": "drum",
    "drums": "drum",
    "tin": "tin",
    "tins": "tin",
    "carton": "carton",
    "cartons": "carton",
    "pack": "pack",
    "packs": "pack",
    "pkt": "pack",
    "packet": "pack",
    "packets": "pack",
}

# canonical unit -> (family, factor to the family base unit)
UNIT_FAMILIES: dict[str, tuple[str, float]] = {
    "bag": ("bag", 1.0),
    "piece": ("piece", 1.0),
    "kg": ("mass", 1.0),
    "g": ("mass", 0.001),
    "tonne": ("mass", 1000.0),
    "m3": ("volume", 1.0),
    "litre": ("volume", 0.001),
    "m": ("length", 1.0),
    "cm": ("length", 0.01),
    "mm": ("length", 0.001),
    "length": ("length_piece", 1.0),
    "roll": ("roll", 1.0),
    "sheet": ("sheet", 1.0),
    "box": ("box", 1.0),
    "set": ("set", 1.0),
    "pair": ("pair", 1.0),
    "bundle": ("bundle", 1.0),
    "pallet": ("pallet", 1.0),
    "drum": ("drum", 1.0),
    "tin": ("tin", 1.0),
    "carton": ("carton", 1.0),
    "pack": ("pack", 1.0),
}

_ALNUM = re.compile(r"[^A-Z0-9]+")


def normalize_text(value: str | None) -> str:
    """Upper-case text with punctuation replaced by single spaces."""
    if not value:
        return ""
    text = value.upper().replace("³", "3")
    text = _ALNUM.sub(" ", text)
    return " ".join(text.split())


def text_tokens(value: str | None) -> list[str]:
    tokens: list[str] = []
    for token in normalize_text(value).split():
        if token in LEGAL_WORDS:
            continue
        tokens.append(TOKEN_ALIASES.get(token, token))
    return tokens


def text_similarity(left: str | None, right: str | None) -> float:
    """Similarity in 0..1 that tolerates word order and extra words."""
    a = text_tokens(left)
    b = text_tokens(right)
    if not a or not b:
        return 0.0
    set_a, set_b = set(a), set(b)
    joined_a = " ".join(sorted(set_a))
    joined_b = " ".join(sorted(set_b))
    ratio = SequenceMatcher(None, joined_a, joined_b).ratio()
    common = len(set_a & set_b)
    if common == 0:
        return round(0.45 * ratio, 4)
    overlap = common / min(len(set_a), len(set_b))
    jaccard = common / len(set_a | set_b)
    return round(0.45 * ratio + 0.35 * overlap + 0.20 * jaccard, 4)


def normalize_code(value: str | None) -> str:
    """Upper-case letters and digits only, for codes and PO numbers."""
    if not value:
        return ""
    return "".join(ch for ch in value.upper() if ch.isalnum())


def code_matches(left: str | None, right: str | None) -> bool:
    a = normalize_code(left)
    b = normalize_code(right)
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) >= 3 and len(b) >= 3 and (a in b or b in a):
        return True
    return SequenceMatcher(None, a, b).ratio() >= 0.85


def code_similarity(left: str | None, right: str | None) -> float:
    a = normalize_code(left)
    b = normalize_code(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if len(a) >= 3 and len(b) >= 3 and (a in b or b in a):
        return 0.85
    return round(SequenceMatcher(None, a, b).ratio(), 4)


def canonical_unit(unit: str | None) -> str:
    if not unit:
        return ""
    text = unit.strip().lower().replace("³", "3").replace(".", "")
    text = " ".join(text.split())
    if text in UNIT_ALIASES:
        return UNIT_ALIASES[text]
    compact = text.replace(" ", "")
    if compact in UNIT_ALIASES:
        return UNIT_ALIASES[compact]
    return text


def unit_family(unit: str | None) -> tuple[str, float] | None:
    canonical = canonical_unit(unit)
    if not canonical:
        return None
    if canonical in UNIT_FAMILIES:
        return UNIT_FAMILIES[canonical]
    # Unknown units only convert to the exact same unit.
    return (f"unit:{canonical}", 1.0)


def units_compatible(from_unit: str | None, to_unit: str | None) -> bool:
    a = unit_family(from_unit)
    b = unit_family(to_unit)
    if a is None or b is None:
        return False
    return a[0] == b[0]


def convert_quantity(
    quantity: float | None, from_unit: str | None, to_unit: str | None
) -> float | None:
    """Convert a quantity to the target unit, or return None when incompatible."""
    if quantity is None:
        return None
    if canonical_unit(from_unit) == canonical_unit(to_unit) and canonical_unit(from_unit):
        return quantity
    a = unit_family(from_unit)
    b = unit_family(to_unit)
    if a is None or b is None or a[0] != b[0]:
        return None
    return quantity * a[1] / b[1]
