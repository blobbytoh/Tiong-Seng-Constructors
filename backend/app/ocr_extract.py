"""AI extraction fallback for delivery orders.

The phone reads the document with ML Kit and parses it on the device. That
result can miss fields on unfamiliar layouts. This module sends the rectified
image and the OCR text to a Gemini model, asks for the same structured fields,
and merges both results.

Rules that keep the result honest:
- The model is told to copy only what is printed and to return null otherwise.
- Every model value must be found in the OCR text (grounding). A value that is
  not found is kept but capped at confidence 0.5 and flagged for review.
- When the phone and the model disagree, the field is flagged for review and
  both readings are kept as evidence.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass

from pydantic import BaseModel, Field

from .schemas import (
    ExtractedDocument,
    ExtractedField,
    ExtractedFields,
    ExtractedMaterial,
)

CORE_FIELDS = (
    "do_number",
    "supplier_name",
    "delivery_date",
    "po_reference",
    "project_or_location",
    "remarks",
    "receiving_acknowledgement",
)

# Mobile field names, used in missingFields / uncertainFields.
CAMEL_NAMES = {
    "do_number": "doNumber",
    "supplier_name": "supplierName",
    "delivery_date": "deliveryDate",
    "po_reference": "poReference",
    "project_or_location": "projectOrLocation",
    "remarks": "remarks",
    "receiving_acknowledgement": "receivingAcknowledgement",
}

REVIEW_THRESHOLD = 0.75
UNGROUNDED_CAP = 0.5


class LlmUnavailable(RuntimeError):
    """The fallback is turned off or has no API key."""


class LlmFailed(RuntimeError):
    """The model call failed or returned no usable result."""


# ---- Model output schema --------------------------------------------------


class LlmField(BaseModel):
    value: str | None = Field(
        default=None,
        description="The value exactly as printed, or null if it is not on the page.",
    )
    evidence: str | None = Field(
        default=None,
        description="A short verbatim quote from the page that contains the value.",
    )
    confidence: float = Field(
        default=0.0, description="0 to 1. How sure you are the value is correct."
    )


class LlmMaterial(BaseModel):
    description: str | None = None
    code: str | None = Field(default=None, description="Item, material or part code.")
    specification: str | None = None
    quantity: float | None = Field(
        default=None, description="Delivered quantity as a number."
    )
    quantity_text: str | None = Field(
        default=None, description="The quantity exactly as printed."
    )
    unit: str | None = Field(default=None, description="Unit of measure as printed.")
    evidence: str | None = Field(
        default=None, description="The printed table row this item comes from."
    )
    confidence: float = 0.0


class LlmDocument(BaseModel):
    do_number: LlmField = Field(description="Delivery order / delivery note number.")
    supplier_name: LlmField = Field(description="Company that issued the delivery order.")
    delivery_date: LlmField = Field(
        description="Delivery date. Value in ISO format YYYY-MM-DD."
    )
    po_reference: LlmField = Field(description="Customer purchase order number.")
    project_or_location: LlmField = Field(
        description="Project, site or delivery address."
    )
    remarks: LlmField
    receiving_acknowledgement: LlmField = Field(
        description="Name of the person who received the goods, or the printed "
        "acknowledgement statement."
    )
    materials: list[LlmMaterial] = Field(default_factory=list)


PROMPT = """You read construction delivery orders (DOs) from Singapore suppliers.
Layouts differ between suppliers. Extract the fields below from the page image.
OCR text from the same page is given to help with small print; the image is
the source of truth when they differ.

Rules:
- Copy values exactly as printed. Do not guess, infer or fill in values that
  are not on the page. Use null when a field is absent or unreadable.
- delivery_date: convert to YYYY-MM-DD. Singapore dates are day/month/year.
- po_reference is the customer's purchase order number, not the DO number.
- materials: one entry per delivered line item in the item table. Skip
  headers, totals and blank rows. Do not invent quantities.
- evidence: a short verbatim quote from the page for each value.
- confidence: your honest certainty from 0 to 1.

OCR text, one visual row per line:
{layout_text}
"""


# ---- Configuration ----------------------------------------------------------


@dataclass(frozen=True)
class LlmSettings:
    enabled: bool
    api_key: str
    model: str
    timeout_s: float


def load_settings() -> LlmSettings:
    return LlmSettings(
        enabled=os.getenv("OCR_LLM_ENABLED", "true").strip().lower()
        not in {"0", "false", "no", "off"},
        api_key=os.getenv("GEMINI_API_KEY", "").strip(),
        model=os.getenv("OCR_LLM_MODEL", "gemini-3.5-flash-lite").strip()
        or "gemini-3.5-flash-lite",
        timeout_s=float(os.getenv("OCR_LLM_TIMEOUT_S", "20") or 20),
    )


# ---- Model call ---------------------------------------------------------------


def call_gemini(
    image: bytes, mime_type: str, layout_text: str, settings: LlmSettings
) -> LlmDocument:
    """Ask Gemini for the structured fields. Raises LlmFailed on any error."""
    from google import genai
    from google.genai import errors, types

    client = genai.Client(
        api_key=settings.api_key,
        http_options=types.HttpOptions(timeout=int(settings.timeout_s * 1000)),
    )
    try:
        response = client.models.generate_content(
            model=settings.model,
            contents=[
                types.Part.from_bytes(data=image, mime_type=mime_type),
                PROMPT.format(layout_text=layout_text[:12000] or "(none)"),
            ],
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=LlmDocument,
                temperature=0,
            ),
        )
    except errors.APIError as exc:
        raise LlmFailed(f"Gemini request failed ({exc.code}).") from exc
    except Exception as exc:  # network errors, timeouts
        raise LlmFailed(f"Gemini request failed: {type(exc).__name__}.") from exc

    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, LlmDocument):
        return parsed
    text = getattr(response, "text", None)
    if text:
        try:
            return LlmDocument.model_validate_json(text)
        except ValueError as exc:
            raise LlmFailed("Gemini returned JSON in an unexpected shape.") from exc
    raise LlmFailed("Gemini returned no result (it may have been blocked).")


# ---- Grounding and merge ------------------------------------------------------


def _norm(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def _is_grounded(value: str | None, evidence: str | None, corpus: str) -> bool:
    """True when the value, or its quoted evidence, appears in the OCR text."""
    for candidate in (value, evidence):
        key = _norm(candidate)
        if len(key) >= 2 and key in corpus:
            return True
    return False


def _same(a: str | None, b: str | None) -> bool:
    return bool(a) and bool(b) and _norm(a) == _norm(b)


def _merge_field(
    device: ExtractedField, llm: LlmField, corpus: str
) -> ExtractedField:
    llm_value = (llm.value or "").strip() or None
    if llm_value is None:
        if device.value is None:
            return ExtractedField()
        return device.model_copy(update={"source": "device"})

    grounded = _is_grounded(llm_value, llm.evidence, corpus)
    llm_conf = max(0.0, min(1.0, llm.confidence or 0.0))
    if not grounded:
        llm_conf = min(llm_conf, UNGROUNDED_CAP)
    llm_evidence = [llm.evidence] if llm.evidence else []

    if device.value is None:
        return ExtractedField(
            value=llm_value,
            confidence=llm_conf,
            needs_review=llm_conf < REVIEW_THRESHOLD,
            evidence=llm_evidence,
            source="llm",
        )

    if _same(device.value, llm_value):
        confidence = min(1.0, max(device.confidence, llm_conf) + 0.1)
        return ExtractedField(
            value=device.value,
            confidence=confidence,
            needs_review=confidence < REVIEW_THRESHOLD,
            evidence=list(dict.fromkeys(device.evidence + llm_evidence)),
            source="both",
        )

    # They disagree. Prefer a grounded model reading, keep both as evidence,
    # and always ask the employee to check.
    if grounded:
        value, confidence = llm_value, min(llm_conf, 0.7)
    else:
        value, confidence = device.value, min(device.confidence, 0.7)
    return ExtractedField(
        value=value,
        confidence=confidence,
        needs_review=True,
        evidence=list(
            dict.fromkeys(
                [f"Phone read: {device.value}", f"AI read: {llm_value}"]
                + device.evidence
                + llm_evidence
            )
        ),
        source="llm" if value == llm_value else "device",
    )


def _material_key(material: ExtractedMaterial | LlmMaterial) -> str:
    return _norm(material.code) or _norm(material.description)


def _merge_materials(
    device: list[ExtractedMaterial], llm: list[LlmMaterial], corpus: str
) -> list[ExtractedMaterial]:
    if not llm:
        return [m.model_copy(update={"source": "device"}) for m in device]

    device_by_key = {_material_key(m): m for m in device if _material_key(m)}
    merged: list[ExtractedMaterial] = []
    used: set[str] = set()
    for item in llm:
        if not (item.description or item.code):
            continue
        grounded = _is_grounded(
            item.code or item.description, item.evidence, corpus
        ) and (
            item.quantity_text is None
            or _is_grounded(item.quantity_text, None, corpus)
        )
        confidence = max(0.0, min(1.0, item.confidence or 0.0))
        if not grounded:
            confidence = min(confidence, UNGROUNDED_CAP)

        key = _material_key(item)
        match = device_by_key.get(key)
        source = "llm"
        if match is not None:
            used.add(key)
            if match.quantity == item.quantity and _same(match.unit, item.unit):
                confidence = min(1.0, max(confidence, match.confidence) + 0.1)
                source = "both"
            else:
                confidence = min(confidence, 0.7)

        merged.append(
            ExtractedMaterial(
                description=item.description,
                code=item.code,
                specification=item.specification,
                quantity=item.quantity,
                quantity_text=item.quantity_text,
                unit=item.unit.lower() if item.unit else None,
                raw_text=item.evidence or (match.raw_text if match else ""),
                confidence=confidence,
                needs_review=confidence < REVIEW_THRESHOLD,
                source=source,
            )
        )

    # Keep device rows the model did not return, flagged for review.
    for key, material in device_by_key.items():
        if key not in used:
            merged.append(
                material.model_copy(
                    update={"needs_review": True, "source": "device"}
                )
            )
    return merged


def merge_extractions(
    device: ExtractedDocument, llm: LlmDocument, ocr_text: str
) -> ExtractedDocument:
    """Combine the phone result and the model result into one document."""
    corpus = _norm(ocr_text)
    merged_fields = {
        name: _merge_field(getattr(device.fields, name), getattr(llm, name), corpus)
        for name in CORE_FIELDS
    }
    materials = _merge_materials(device.materials, llm.materials, corpus)

    missing: list[str] = []
    uncertain: list[str] = []
    for name in CORE_FIELDS:
        field = merged_fields[name]
        if field.value is None:
            missing.append(CAMEL_NAMES[name])
        elif field.needs_review:
            uncertain.append(CAMEL_NAMES[name])
    if not materials:
        missing.append("materials")
    elif any(m.needs_review for m in materials):
        uncertain.append("materials")

    return ExtractedDocument(
        fields=ExtractedFields(**merged_fields),
        materials=materials,
        other_information=device.other_information,
        missing_fields=missing,
        uncertain_fields=uncertain,
        raw_text=device.raw_text,
    )


def extract_document(
    image: bytes,
    mime_type: str,
    device: ExtractedDocument,
    layout_text: str,
    settings: LlmSettings | None = None,
) -> ExtractedDocument:
    settings = settings or load_settings()
    if not settings.enabled:
        raise LlmUnavailable("AI extraction is turned off (OCR_LLM_ENABLED).")
    if not settings.api_key:
        raise LlmUnavailable("GEMINI_API_KEY is not set on the server.")
    llm = call_gemini(image, mime_type, layout_text, settings)
    ocr_text = f"{device.raw_text}\n{layout_text}"
    return merge_extractions(device, llm, ocr_text)
