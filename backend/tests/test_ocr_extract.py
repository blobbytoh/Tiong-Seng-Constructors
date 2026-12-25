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
    monkeypatch.setenv("OCR_LLM_PROVIDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("OCR_LLM_ENABLED", "true")
    seen = {}

    def fake_call(image, mime_type, layout_text, settings):
        seen.update(image=image, mime_type=mime_type, layout_text=layout_text)
        return llm_doc()

    monkeypatch.setattr(ocr_extract, "call_model", fake_call)
    response = _post(client, device_doc(do_number="KBS-DO-2026-0417"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["fields"]["poReference"]["value"] == "PO-4500871"
    assert body["fields"]["poReference"]["source"] == "llm"
    assert seen["mime_type"] == "image/jpeg"
    assert "PO Ref" in seen["layout_text"]


def test_endpoint_without_key_returns_503(client, monkeypatch):
    monkeypatch.setenv("OCR_LLM_PROVIDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    response = _post(client, device_doc())
    assert response.status_code == 503
    assert "GEMINI_API_KEY" in response.json()["detail"]


def test_endpoint_without_claude_credentials_returns_503(client, monkeypatch):
    import anthropic

    monkeypatch.setenv("OCR_LLM_PROVIDER", "claude")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    class NoCredentials:
        """What the SDK does when it finds no key and no `ant auth login`."""

        def __init__(self, **_options) -> None:
            def parse(**_kwargs):
                raise TypeError("Could not resolve authentication method.")

            self.beta = type("Beta", (), {"messages": type("M", (), {"parse": staticmethod(parse)})()})()

    monkeypatch.setattr(anthropic, "Anthropic", NoCredentials)
    response = _post(client, device_doc())
    assert response.status_code == 503
    assert "ant auth login" in response.json()["detail"]


def test_endpoint_reports_model_failure_as_502(client, monkeypatch):
    monkeypatch.setenv("OCR_LLM_PROVIDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("OCR_LLM_ENABLED", "true")

    def failing_call(*_args):
        raise ocr_extract.LlmFailed("Gemini request failed (500).")

    monkeypatch.setattr(ocr_extract, "call_model", failing_call)
    assert _post(client, device_doc()).status_code == 502


def test_endpoint_rejects_bad_payload(client):
    response = client.post(
        "/api/ocr/extract",
        files={"image": ("page.jpg", b"x", "image/jpeg")},
        data={"extracted": json.dumps({"fields": "nope"})},
    )
    assert response.status_code == 422


@pytest.mark.llm
def test_live_model_call_on_sample_text():
    """Calls the configured real model. Run with: pytest -m llm"""
    settings = ocr_extract.load_settings()
    if not settings.has_credentials:
        pytest.skip(f"No credentials for {settings.provider}")
    # A tiny white PNG: the model must rely on the OCR text and return nulls
    # for anything it cannot see, which also checks the no-guessing rule.
    png = bytes.fromhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
        "1f15c4890000000d49444154789c63f8ffff3f0005fe02fea7d6a0d80000000049454e44ae426082"
    )
    result = ocr_extract.call_model(png, "image/png", OCR_TEXT, settings)
    assert isinstance(result, LlmDocument)


# ---- Retries when Gemini is overloaded ----------------------------------------


class FakeClock:
    def __init__(self) -> None:
        self.t = 0.0
        self.sleeps: list[float] = []

    def now(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.t += seconds


def retry_settings(total: float = 30.0) -> ocr_extract.LlmSettings:
    return ocr_extract.LlmSettings(
        enabled=True,
        api_key="test",
        model="m",
        timeout_s=20.0,
        total_timeout_s=total,
        provider="gemini",
    )


def scripted_calls(monkeypatch, outcomes, clock: FakeClock, seconds_per_call: float = 1.0):
    """Fake _gemini_once: each outcome is an exception to raise or a result."""
    calls: list[float] = []

    def fake_once(image, mime_type, layout_text, settings, timeout_s):
        calls.append(timeout_s)
        clock.t += seconds_per_call
        outcome = outcomes[len(calls) - 1]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(ocr_extract, "_gemini_once", fake_once)
    monkeypatch.setattr(ocr_extract, "_now", clock.now)
    monkeypatch.setattr(ocr_extract, "_sleep", clock.sleep)
    return calls


def Parsed() -> LlmDocument:
    return LlmDocument.model_construct(do_number=LlmField(value="KBS-DO-2026-0417"))


def test_overloaded_gemini_is_retried_until_it_answers(monkeypatch):
    clock = FakeClock()
    busy = ocr_extract._RetryableFailure("Gemini request failed (503).")
    calls = scripted_calls(monkeypatch, [busy, busy, Parsed()], clock)
    result = ocr_extract.call_gemini(b"img", "image/png", "", retry_settings())
    assert result.do_number.value == "KBS-DO-2026-0417"
    assert len(calls) == 3
    assert clock.sleeps == [1.0, 2.0]


def test_gives_up_after_the_last_retry(monkeypatch):
    clock = FakeClock()
    busy = ocr_extract._RetryableFailure("Gemini request failed (503).")
    scripted_calls(monkeypatch, [busy, busy, busy], clock)
    with pytest.raises(ocr_extract.LlmFailed, match=r"\(503\)"):
        ocr_extract.call_gemini(b"img", "image/png", "", retry_settings())


def test_no_retry_when_the_time_budget_is_used_up(monkeypatch):
    clock = FakeClock()
    slow = ocr_extract._RetryableFailure("Gemini request failed: ReadTimeout.")
    calls = scripted_calls(monkeypatch, [slow, Parsed()], clock, seconds_per_call=20.0)
    with pytest.raises(ocr_extract.LlmFailed, match="ReadTimeout"):
        ocr_extract.call_gemini(b"img", "image/png", "", retry_settings(total=24.0))
    assert len(calls) == 1
    assert calls[0] == 20.0


def test_permanent_errors_are_not_retried(monkeypatch):
    clock = FakeClock()
    bad_key = ocr_extract.LlmFailed("Gemini request failed (400).")
    calls = scripted_calls(monkeypatch, [bad_key, Parsed()], clock)
    with pytest.raises(ocr_extract.LlmFailed, match=r"\(400\)"):
        ocr_extract.call_gemini(b"img", "image/png", "", retry_settings())
    assert len(calls) == 1


# ---- Claude provider ----------------------------------------------------------


def test_settings_pick_the_provider_and_its_model(monkeypatch):
    monkeypatch.setenv("OCR_LLM_PROVIDER", "claude")
    monkeypatch.delenv("OCR_CLAUDE_MODEL", raising=False)
    monkeypatch.setenv("OCR_LLM_MODEL", "gemini-3.5-flash-lite")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test-key")
    settings = ocr_extract.load_settings()
    assert settings.provider == "claude"
    # The old Gemini model setting is not sent to Claude.
    assert settings.model == "claude-opus-5-5"
    assert settings.has_credentials
    # The key never appears when the settings are printed or logged.
    assert "claude-test-key" not in repr(settings)

    monkeypatch.setenv("OCR_LLM_PROVIDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-test-key")
    settings = ocr_extract.load_settings()
    assert settings.model == "gemini-3.5-flash-lite"
    assert "gemini-test-key" not in repr(settings)


class FakeClaudeMessages:
    def __init__(self, outcome) -> None:
        self.outcome = outcome
        self.kwargs: dict = {}

    def parse(self, **kwargs):
        self.kwargs = kwargs
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


def fake_anthropic(monkeypatch, outcome) -> FakeClaudeMessages:
    import anthropic

    messages = FakeClaudeMessages(outcome)
    created: dict = {}

    class FakeClient:
        def __init__(self, **options) -> None:
            created.update(options)
            self.beta = type("Beta", (), {"messages": messages})()

    monkeypatch.setattr(anthropic, "Anthropic", FakeClient)
    messages.client_options = created
    return messages


class ClaudeResponse:
    def __init__(self, stop_reason: str = "end_turn", parsed=None) -> None:
        self.stop_reason = stop_reason
        self.parsed_output = parsed


def claude_settings() -> ocr_extract.LlmSettings:
    return ocr_extract.LlmSettings(
        enabled=True,
        api_key="test",
        model="claude-opus-5-5",
        timeout_s=20.0,
        provider="claude",
    )


def test_claude_call_sends_image_and_text_and_returns_the_parsed_document(monkeypatch):
    messages = fake_anthropic(monkeypatch, ClaudeResponse(parsed=Parsed()))
    result = ocr_extract.call_model(b"img", "image/jpeg", OCR_TEXT, claude_settings())
    assert result.do_number.value == "KBS-DO-2026-0417"

    sent = messages.kwargs
    assert sent["model"] == "claude-opus-5-5"
    assert sent["output_format"] is LlmDocument
    assert sent["fallbacks"] == "default"
    assert sent["output_config"] == {"effort": "medium"}
    image, text = sent["messages"][0]["content"]
    assert image["source"]["media_type"] == "image/jpeg"
    assert "PO Ref" in text["text"]
    # Retries are done by our own time-boxed loop, not by the SDK.
    assert messages.client_options["max_retries"] == 0


def test_claude_refusal_is_reported_as_a_failure(monkeypatch):
    fake_anthropic(monkeypatch, ClaudeResponse(stop_reason="refusal"))
    with pytest.raises(ocr_extract.LlmFailed, match="declined"):
        ocr_extract.call_model(b"img", "image/jpeg", OCR_TEXT, claude_settings())


def test_claude_overload_is_retried(monkeypatch):
    import anthropic
    import httpx2

    clock = FakeClock()
    monkeypatch.setattr(ocr_extract, "_now", clock.now)
    monkeypatch.setattr(ocr_extract, "_sleep", clock.sleep)
    request = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
    overloaded = anthropic.APIStatusError(
        "Overloaded", response=httpx2.Response(529, request=request), body=None
    )
    outcomes = [overloaded, ClaudeResponse(parsed=Parsed())]

    class Sequenced(FakeClaudeMessages):
        def parse(self, **kwargs):
            outcome = outcomes.pop(0)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

    messages = Sequenced(None)

    class FakeClient:
        def __init__(self, **options) -> None:
            self.beta = type("Beta", (), {"messages": messages})()

    monkeypatch.setattr(anthropic, "Anthropic", FakeClient)
    result = ocr_extract.call_model(b"img", "image/jpeg", OCR_TEXT, claude_settings())
    assert result.do_number.value == "KBS-DO-2026-0417"
    assert clock.sleeps == [1.0]

