"""DO lookup for the scanner's AR status label, and the duplicate DO guard."""

from __future__ import annotations

from fastapi.testclient import TestClient

from tests.test_api import confirm, payload_for

DO_NUMBER = "TS-DO-2026-001"


def lookup(client: TestClient, do_number: str, supplier: str | None = None):
    params = {"doNumber": do_number}
    if supplier is not None:
        params["supplier"] = supplier
    return client.get("/api/deliveries/lookup", params=params)


def test_unknown_do_is_unprocessed(seeded_client: TestClient) -> None:
    response = lookup(seeded_client, DO_NUMBER)
    assert response.status_code == 200
    assert response.json() == {
        "status": "unprocessed",
        "doNumber": DO_NUMBER,
        "delivery": None,
    }


def test_lookup_requires_a_do_number(seeded_client: TestClient) -> None:
    assert seeded_client.get("/api/deliveries/lookup").status_code == 422
    assert lookup(seeded_client, "").status_code == 422


def test_confirmed_do_is_processed_despite_spacing_and_case(
    seeded_client: TestClient,
) -> None:
    assert confirm(seeded_client, payload_for("scan-lookup-1")).status_code == 201

    for variant in (DO_NUMBER, "ts do 2026 001", "TSDO2026001", " ts-do-2026/001 "):
        body = lookup(seeded_client, variant).json()
        assert body["status"] == "processed", variant
        assert body["doNumber"] == DO_NUMBER
        assert body["delivery"]["scanId"] == "scan-lookup-1"
        assert body["delivery"]["matchedPoNumber"] == "PO-4500123"

    assert lookup(seeded_client, "TS-DO-2026-002").json()["status"] == "unprocessed"


def test_flagged_and_rejected_statuses(seeded_client: TestClient) -> None:
    payload = payload_for("scan-lookup-flag", **{"0": {"quantity": 10, "quantity_text": "10"}})
    payload["acknowledgeDiscrepancies"] = True
    saved = confirm(seeded_client, payload)
    assert saved.status_code == 201
    assert lookup(seeded_client, DO_NUMBER).json()["status"] == "needs_review"

    delivery_id = saved.json()["id"]
    assert seeded_client.post(
        f"/api/deliveries/{delivery_id}/resolve", json={"decision": "reject"}
    ).status_code == 200
    assert lookup(seeded_client, DO_NUMBER).json()["status"] == "rejected"


def test_same_do_number_from_another_supplier_is_unprocessed(
    seeded_client: TestClient,
) -> None:
    assert confirm(seeded_client, payload_for("scan-lookup-2")).status_code == 201
    saved_supplier = seeded_client.get("/api/deliveries").json()[0]["supplierName"]

    assert lookup(seeded_client, DO_NUMBER, saved_supplier).json()["status"] == "processed"
    other = lookup(seeded_client, DO_NUMBER, "Zenith Glass Facades").json()
    assert other["status"] == "unprocessed"


def test_confirming_the_same_do_from_a_new_scan_is_rejected(
    seeded_client: TestClient,
) -> None:
    first = confirm(seeded_client, payload_for("scan-dup-1"))
    assert first.status_code == 201

    second = confirm(seeded_client, payload_for("scan-dup-2"))
    assert second.status_code == 409
    detail = second.json()["detail"]
    assert detail["code"] == "duplicate_do"
    assert detail["delivery"]["id"] == first.json()["id"]
    assert len(seeded_client.get("/api/deliveries").json()) == 1

    # The same scan sent again is still an idempotent repeat, not a duplicate.
    assert confirm(seeded_client, payload_for("scan-dup-1")).status_code == 200


def test_ocr_look_alike_characters_match_the_same_do(seeded_client: TestClient) -> None:
    assert confirm(seeded_client, payload_for("scan-ocr-1")).status_code == 201
    # Letter O read as zero, and I read as one.
    assert lookup(seeded_client, "TS-D0-2026-00I").json()["status"] == "processed"

    second = payload_for("scan-ocr-2")
    second["correctedExtracted"]["fields"]["doNumber"]["value"] = "TS-D0-2026-001"
    response = confirm(seeded_client, second)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "duplicate_do"


def test_do_number_key() -> None:
    from app.main import do_number_key

    assert do_number_key("MRM-D0-2026-9516") == do_number_key("mrm do 2026/9516")
    assert do_number_key("TS-DO-2026-001") != do_number_key("TS-DO-2026-002")
    assert do_number_key(None) == ""

