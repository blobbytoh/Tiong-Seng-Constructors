from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient

from tests.test_matching import make_extracted


def payload_for(scan_id: str, **material_overrides: Any) -> dict[str, Any]:
    extracted = make_extracted()
    for index, updates in material_overrides.items():
        material = extracted.materials[int(index)]
        for key, value in updates.items():
            setattr(material, key, value)
    extracted_dict = extracted.model_dump(by_alias=True, mode="json")
    return {
        "scanId": scan_id,
        "capturedAt": "2026-12-24T10:00:00.000Z",
        "extracted": extracted_dict,
        "correctedExtracted": extracted_dict,
        "rawText": "DELIVERY ORDER\nCEMENT OPC 50KG 20 BAGS",
        "acknowledgeDiscrepancies": False,
    }


def confirm(
    client: TestClient,
    payload: dict[str, Any],
    *,
    document: tuple[str, bytes, str] | None = None,
):
    data = {"payload": json.dumps(payload)}
    if document is not None:
        return client.post(
            "/api/deliveries/confirm",
            data=data,
            files={"document": document},
        )
    return client.post("/api/deliveries/confirm", data=data)


def test_health_and_seeded_purchase_orders(seeded_client: TestClient) -> None:
    assert seeded_client.get("/health").json() == {"status": "ok"}

    orders = seeded_client.get("/api/purchase-orders").json()
    assert len(orders) == 3
    first = orders[0]
    assert first["poNumber"] == "PO-4500123"
    assert first["status"] == "open"
    assert first["items"][0]["description"] == "CEMENT OPC 50KG"
    assert first["items"][0]["quantityDelivered"] == 0


def test_verify_endpoint_returns_camel_case_result(seeded_client: TestClient) -> None:
    response = seeded_client.post(
        "/api/deliveries/verify",
        json={"scanId": "scan-verify", "extracted": payload_for("scan-verify")["extracted"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["matchStatus"] == "matched"
    assert body["requiresReview"] is False
    assert body["canAutoApprove"] is False
    assert body["matchedPurchaseOrder"]["poNumber"] == "PO-4500123"
    assert len(body["items"]) == 3


def test_verify_rejects_invalid_payload(seeded_client: TestClient) -> None:
    response = seeded_client.post("/api/deliveries/verify", json={"scanId": ""})
    assert response.status_code == 422


def test_confirm_clean_delivery_updates_po_and_is_idempotent(
    seeded_client: TestClient,
) -> None:
    payload = payload_for("scan-clean-1")
    response = confirm(
        seeded_client,
        payload,
        document=("original.jpg", b"\xff\xd8\xff\xe0fake-jpeg-bytes", "image/jpeg"),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    delivery_id = body["id"]
    assert body["status"] == "confirmed"
    assert body["requiresReview"] is False
    assert body["poUpdateApplied"] is True
    assert body["matchStatus"] == "matched"
    assert body["documentAvailable"] is True
    assert len(body["items"]) == 3
    assert body["verification"]["summary"].startswith("Matched PO-4500123")

    orders = seeded_client.get("/api/purchase-orders").json()
    first = orders[0]
    assert first["status"] == "delivered"
    assert {item["description"]: item["quantityDelivered"] for item in first["items"]} == {
        "CEMENT OPC 50KG": 20.0,
        "STEEL REBAR 10MM": 5.0,
        "PVC PIPE 20MM X 4M": 15.0,
    }

    # Repeat with the same scanId: same record, no double PO update.
    again = confirm(seeded_client, payload)
    assert again.status_code == 200
    assert again.json()["id"] == delivery_id

    orders_after = seeded_client.get("/api/purchase-orders").json()
    assert orders_after[0]["items"][0]["quantityDelivered"] == 20.0

    document = seeded_client.get(f"/api/deliveries/{delivery_id}/document")
    assert document.status_code == 200
    assert document.content == b"\xff\xd8\xff\xe0fake-jpeg-bytes"
    assert document.headers["content-type"].startswith("image/jpeg")

    deliveries = seeded_client.get("/api/deliveries").json()
    assert len(deliveries) == 1
    assert deliveries[0]["doNumber"] == "TS-DO-2026-001"
    assert deliveries[0]["matchedPoNumber"] == "PO-4500123"
    assert deliveries[0]["discrepancyCount"] == 0


def test_confirm_flagged_delivery_requires_acknowledgement(
    seeded_client: TestClient,
) -> None:
    payload = payload_for(
        "scan-flagged-1",
        **{"0": {"quantity": 10, "quantity_text": "10"}},
    )

    blocked = confirm(seeded_client, payload)
    assert blocked.status_code == 409
    detail = blocked.json()["detail"]
    assert "flagged" in detail["message"].lower()
    assert detail["verification"]["requiresReview"] is True
    assert seeded_client.get("/api/deliveries").json() == []

    payload["acknowledgeDiscrepancies"] = True
    saved = confirm(seeded_client, payload)
    assert saved.status_code == 201
    body = saved.json()
    assert body["status"] == "flagged"
    assert body["requiresReview"] is True
    assert body["acknowledged"] is True
    assert body["poUpdateApplied"] is False

    # Flagged deliveries do not change PO quantities until a reviewer approves.
    orders = seeded_client.get("/api/purchase-orders").json()
    assert orders[0]["status"] == "open"
    assert orders[0]["items"][0]["quantityDelivered"] == 0.0

    delivery_id = body["id"]
    approved = seeded_client.post(
        f"/api/deliveries/{delivery_id}/resolve",
        json={"decision": "approve", "note": "Checked with site store."},
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "confirmed"
    assert approved.json()["poUpdateApplied"] is True
    assert approved.json()["resolutionNote"] == "Checked with site store."

    orders_after = seeded_client.get("/api/purchase-orders").json()
    first = orders_after[0]
    assert first["status"] == "partially_delivered"
    assert first["items"][0]["quantityDelivered"] == 10.0
    assert first["items"][1]["quantityDelivered"] == 5.0

    second = seeded_client.post(
        f"/api/deliveries/{delivery_id}/resolve",
        json={"decision": "approve"},
    )
    assert second.status_code == 409
    assert seeded_client.get("/api/purchase-orders").json()[0]["items"][0]["quantityDelivered"] == 10.0


def test_reject_flagged_delivery_does_not_update_po(seeded_client: TestClient) -> None:
    payload = payload_for(
        "scan-reject-1",
        **{"0": {"quantity": 10, "quantity_text": "10"}},
    )
    payload["acknowledgeDiscrepancies"] = True
    saved = confirm(seeded_client, payload)
    assert saved.status_code == 201
    delivery_id = saved.json()["id"]

    rejected = seeded_client.post(
        f"/api/deliveries/{delivery_id}/resolve",
        json={"decision": "reject", "note": "Wrong delivery."},
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    assert rejected.json()["poUpdateApplied"] is False
    assert seeded_client.get("/api/purchase-orders").json()[0]["items"][0]["quantityDelivered"] == 0.0


def test_uncertain_ocr_flags_need_acknowledgement(seeded_client: TestClient) -> None:
    payload = payload_for("scan-uncertain-1")
    payload["correctedExtracted"]["fields"]["supplierName"]["needsReview"] = True
    payload["correctedExtracted"]["uncertainFields"] = ["supplierName"]

    response = confirm(seeded_client, payload)
    assert response.status_code == 409
    codes = [entry["code"] for entry in response.json()["detail"]["verification"]["discrepancies"]]
    assert "uncertain_extraction" in codes


def test_partial_second_delivery_checks_remaining_quantity(seeded_client: TestClient) -> None:
    payload = payload_for("scan-part-1", **{"0": {"quantity": 10, "quantity_text": "10"}})
    payload["acknowledgeDiscrepancies"] = True
    assert confirm(seeded_client, payload).status_code == 201

    # Approve so the PO quantity changes.
    delivery_id = seeded_client.get("/api/deliveries").json()[0]["id"]
    assert seeded_client.post(
        f"/api/deliveries/{delivery_id}/resolve", json={"decision": "approve"}
    ).status_code == 200

    # A second delivery with only 10 bags of cement now matches the remaining 10.
    second = payload_for("scan-part-2", **{"0": {"quantity": 10, "quantity_text": "10"}})
    second["extracted"]["materials"] = second["extracted"]["materials"][:1]
    verified = seeded_client.post(
        "/api/deliveries/verify",
        json={"scanId": "scan-part-2", "extracted": second["extracted"]},
    )
    assert verified.status_code == 200
    body = verified.json()
    cement = body["items"][0]
    assert cement["remainingQuantity"] == 10
    assert cement["quantityStatus"] == "match"
    assert body["requiresReview"] is False
    # The rebar and pipe lines are already fully delivered, so nothing is missing.
    assert body["missingFromDelivery"] == []

    # The original three-item delivery against the partially delivered PO shows
    # rebar and pipe as over-delivered.
    over = seeded_client.post(
        "/api/deliveries/verify",
        json={"scanId": "scan-part-3", "extracted": payload_for("scan-part-3")["extracted"]},
    )
    assert over.status_code == 200
    statuses = {item["description"]: item["quantityStatus"] for item in over.json()["items"]}
    assert statuses["CEMENT OPC 50KG"] == "over"
    assert statuses["STEEL REBAR 10MM"] == "over"
    assert over.json()["requiresReview"] is True


def test_document_upload_rejects_non_image_and_bad_payload(seeded_client: TestClient) -> None:
    payload = payload_for("scan-bad-image")
    rejected = confirm(
        seeded_client,
        payload,
        document=("notes.txt", b"hello", "text/plain"),
    )
    assert rejected.status_code == 415
    assert seeded_client.get("/api/deliveries").json() == []

    bad = seeded_client.post(
        "/api/deliveries/confirm",
        data={"payload": "{not-json"},
    )
    assert bad.status_code == 422
    assert seeded_client.get("/api/deliveries").json() == []


def test_verify_with_no_purchase_orders_flags_review(client: TestClient) -> None:
    response = client.post(
        "/api/deliveries/verify",
        json={"scanId": "scan-empty", "extracted": payload_for("scan-empty")["extracted"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["matchStatus"] == "unmatched"
    assert body["matchedPurchaseOrder"] is None
    assert body["requiresReview"] is True
    codes = [entry["code"] for entry in body["discrepancies"]]
    assert "no_purchase_orders" in codes


def test_missing_delivery_returns_404(seeded_client: TestClient) -> None:
    assert seeded_client.get("/api/deliveries/999").status_code == 404
    assert seeded_client.get("/api/deliveries/999/document").status_code == 404
    assert seeded_client.post(
        "/api/deliveries/999/resolve", json={"decision": "approve"}
    ).status_code == 404


def test_dashboard_is_served(seeded_client: TestClient) -> None:
    root = seeded_client.get("/", follow_redirects=False)
    assert root.status_code in {302, 307}
    assert root.headers["location"] == "/dashboard/"
    page = seeded_client.get("/dashboard/")
    assert page.status_code == 200
    assert "Delivery Verification" in page.text
