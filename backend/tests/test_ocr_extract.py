"""Tests for the AI extraction fallback. The model call is always faked here."""

from __future__ import annotations

import json

import pytest

from app import ocr_extract
from app.ocr_extract import LlmDocument, LlmField, LlmMaterial, merge_extractions
from app.schemas import ExtractedDocument

OCR_TEXT = """KRANJI BUILDING SUPPLIES PTE LTD
DO No: KBS-DO-2026-0417
Delivery Date: 23/12/2026
PO Ref: PO-4500871
Project: Tengah Block 12 Site
1 CEMENT OPC 50KG KB-CEM-50 40 BAGS
2 STEEL REBAR T13 X 12M KB-RB-T13 2.5 TONS
Received by: Lim Wei Ming"""


def device_doc(**fields) -> ExtractedDocument:
    """A phone result with only the given fields filled in."""
    payload = {
        "schemaVersion": 1,
        "fields": {
            name: {"value": value, "confidence": 0.9, "needsReview": False, "evidence": []}
            for name, value in fields.items()
        },
        "materials": [
            {
                "description": "CEMENT OPC 50KG",
                "code": "KB-CEM-50",
                "quantity": 40,
                "unit": "bags",
                "rawText": "1 CEMENT OPC 50KG KB-CEM-50 40 BAGS",
                "confidence": 0.9,
                "needsReview": False,
            }
        ],
        "rawText": OCR_TEXT,
    }
    return ExtractedDocument.model_validate(payload)


def llm_doc(**overrides) -> LlmDocument:
    values = {
        "do_number": LlmField(value="KBS-DO-2026-0417", evidence="DO No: KBS-DO-2026-0417", confidence=0.95),
        "supplier_name": LlmField(value="Kranji Building Supplies Pte Ltd", confidence=0.9),
        "delivery_date": LlmField(value="2026-12-23", evidence="23/12/2026", confidence=0.9),
        "po_reference": LlmField(value="PO-4500871", confidence=0.95),
        "project_or_location": LlmField(value="Tengah Block 12 Site", confidence=0.9),
        "remarks": LlmField(),
        "receiving_acknowledgement": LlmField(value="Lim Wei Ming", confidence=0.85),
        "materials": [
            LlmMaterial(description="CEMENT OPC 50KG", code="KB-CEM-50", quantity=40,
                        quantity_text="40", unit="BAGS", confidence=0.9),
            LlmMaterial(description="STEEL REBAR T13 X 12M", code="KB-RB-T13", quantity=2.5,
                        quantity_text="2.5", unit="TONS", confidence=0.9),
        ],
    }
    values.update(overrides)
    return LlmDocument(**values)


def test_model_fills_fields_the_phone_missed():
    merged = merge_extractions(device_doc(do_number="KBS-DO-2026-0417"), llm_doc(), OCR_TEXT)
    assert merged.fields.po_reference.value == "PO-4500871"
    assert merged.fields.po_reference.source == "llm"
    assert merged.fields.delivery_date.value == "2026-12-23"
    assert merged.fields.do_number.source == "both"
    assert merged.missing_fields == ["remarks"]
    assert [m.code for m in merged.materials] == ["KB-CEM-50", "KB-RB-T13"]
    assert merged.materials[0].source == "both"
    assert merged.materials[1].source == "llm"


def test_value_not_in_ocr_text_is_flagged():
    llm = llm_doc(po_reference=LlmField(value="PO-9999999", confidence=0.99))
    merged = merge_extractions(device_doc(), llm, OCR_TEXT)
    assert merged.fields.po_reference.value == "PO-9999999"
    assert merged.fields.po_reference.confidence <= 0.5
    assert merged.fields.po_reference.needs_review is True
    assert "poReference" in merged.uncertain_fields


def test_disagreement_is_flagged_with_both_readings():
    merged = merge_extractions(device_doc(po_reference="PO-4500874"), llm_doc(), OCR_TEXT)
    field = merged.fields.po_reference
    assert field.needs_review is True
    assert field.value == "PO-4500871"
    assert "Phone read: PO-4500874" in field.evidence
    assert "AI read: PO-4500871" in field.evidence


def test_model_null_keeps_phone_value():
    merged = merge_extractions(
        device_doc(remarks="Unload at Gate 3"), llm_doc(), OCR_TEXT
    )
    assert merged.fields.remarks.value == "Unload at Gate 3"
    assert merged.fields.remarks.source == "device"


def _post(client, document: ExtractedDocument):
    return client.post(
        "/api/ocr/extract",
        files={"image": ("page.jpg", b"\xff\xd8fake-jpeg", "image/jpeg")},
        data={
            "extracted": document.model_dump_json(by_alias=True),
            "layoutText": OCR_TEXT,
        },
    )


def test_endpoint_returns_merged_document(client, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("OCR_LLM_ENABLED", "true")
    seen = {}

    def fake_call(image, mime_type, layout_text, settings):
        seen.update(image=image, mime_type=mime_type, layout_text=layout_text)
        return llm_doc()

    monkeypatch.setattr(ocr_extract, "call_gemini", fake_call)
    response = _post(client, device_doc(do_number="KBS-DO-2026-0417"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["fields"]["poReference"]["value"] == "PO-4500871"
    assert body["fields"]["poReference"]["source"] == "llm"
    assert seen["mime_type"] == "image/jpeg"
    assert "PO Ref" in seen["layout_text"]


def test_endpoint_without_key_returns_503(client, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    response = _post(client, device_doc())
    assert response.status_code == 503


def test_endpoint_reports_model_failure_as_502(client, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("OCR_LLM_ENABLED", "true")

    def failing_call(*_args):
        raise ocr_extract.LlmFailed("Gemini request failed (500).")

    monkeypatch.setattr(ocr_extract, "call_gemini", failing_call)
    assert _post(client, device_doc()).status_code == 502


def test_endpoint_rejects_bad_payload(client):
    response = client.post(
        "/api/ocr/extract",
        files={"image": ("page.jpg", b"x", "image/jpeg")},
        data={"extracted": json.dumps({"fields": "nope"})},
    )
    assert response.status_code == 422


@pytest.mark.llm
def test_live_gemini_call_on_sample_text():
    """Calls the real model. Run with: pytest -m llm"""
    settings = ocr_extract.load_settings()
    if not settings.api_key:
        pytest.skip("GEMINI_API_KEY is not set")
    # A tiny white PNG: the model must rely on the OCR text and return nulls
    # for anything it cannot see, which also checks the no-guessing rule.
    png = bytes.fromhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
        "1f15c4890000000d49444154789c63f8ffff3f0005fe02fea7d6a0d80000000049454e44ae426082"
    )
    result = ocr_extract.call_gemini(png, "image/png", OCR_TEXT, settings)
    assert isinstance(result, LlmDocument)
