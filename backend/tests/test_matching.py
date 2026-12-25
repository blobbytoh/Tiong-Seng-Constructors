from __future__ import annotations

import copy

from app.matching import match_delivery
from app.models import Project, PurchaseOrder, PurchaseOrderItem, Supplier
from app.normalize import (
    canonical_unit,
    code_matches,
    convert_quantity,
    text_similarity,
    units_compatible,
)
from app.schemas import ExtractedDocument


def make_extracted(**overrides) -> ExtractedDocument:
    data = {
        "scanId": "scan-test",
        "schemaVersion": 1,
        "fields": {
            "doNumber": {"value": "TS-DO-2026-001", "confidence": 0.95, "needsReview": False, "evidence": []},
            "supplierName": {"value": "ABC Building Materials Pte Ltd", "confidence": 0.95, "needsReview": False, "evidence": []},
            "deliveryDate": {"value": "2026-12-24", "confidence": 0.95, "needsReview": False, "evidence": []},
            "poReference": {"value": "PO-4500123", "confidence": 0.95, "needsReview": False, "evidence": []},
            "projectOrLocation": {"value": "Marina Bay Site", "confidence": 0.9, "needsReview": False, "evidence": []},
            "remarks": {"value": "Deliver before 10am", "confidence": 0.9, "needsReview": False, "evidence": []},
            "receivingAcknowledgement": {"value": "John Tan", "confidence": 0.9, "needsReview": False, "evidence": []},
        },
        "materials": [
            {
                "description": "CEMENT OPC 50KG",
                "code": "ABC-123",
                "specification": None,
                "quantity": 20,
                "quantityText": "20",
                "unit": "bags",
                "rawText": "1 CEMENT OPC 50KG ABC-123 20 BAGS",
                "confidence": 0.9,
                "needsReview": False,
            },
            {
                "description": "STEEL REBAR 10MM",
                "code": "RB-010",
                "specification": None,
                "quantity": 5,
                "quantityText": "5",
                "unit": "tons",
                "rawText": "2 STEEL REBAR 10MM RB-010 5 TONS",
                "confidence": 0.9,
                "needsReview": False,
            },
            {
                "description": "PVC PIPE 20MM X 4M",
                "code": "PP-204",
                "specification": None,
                "quantity": 15,
                "quantityText": "15",
                "unit": "lengths",
                "rawText": "3 PVC PIPE 20MM X 4M PP-204 15 LENGTHS",
                "confidence": 0.9,
                "needsReview": False,
            },
        ],
        "otherInformation": [],
        "missingFields": [],
        "uncertainFields": [],
        "rawText": "DELIVERY ORDER",
    }
    data.update(overrides)
    return ExtractedDocument.model_validate(data)


def make_po(
    po_id: int = 1,
    number: str = "PO-4500123",
    supplier: str = "ABC Building Materials Pte Ltd",
    project: str = "Marina Bay Site",
    location: str = "123 Marina Boulevard, Singapore",
    status: str = "open",
) -> PurchaseOrder:
    po = PurchaseOrder(
        id=po_id,
        po_number=number,
        status=status,
        supplier=Supplier(id=po_id, name=supplier),
        project=Project(id=po_id, name=project, location=location),
    )
    po.items = [
        PurchaseOrderItem(
            id=po_id * 10 + 1,
            line_no=1,
            description="CEMENT OPC 50KG",
            code="ABC-123",
            quantity_expected=20,
            quantity_delivered=0,
            unit="bags",
        ),
        PurchaseOrderItem(
            id=po_id * 10 + 2,
            line_no=2,
            description="STEEL REBAR 10MM",
            code="RB-010",
            quantity_expected=5,
            quantity_delivered=0,
            unit="tonne",
        ),
        PurchaseOrderItem(
            id=po_id * 10 + 3,
            line_no=3,
            description="PVC PIPE 20MM X 4M",
            code="PP-204",
            quantity_expected=15,
            quantity_delivered=0,
            unit="length",
        ),
    ]
    return po


def test_unit_normalisation_and_conversion() -> None:
    assert canonical_unit("Bags") == "bag"
    assert canonical_unit("m³") == "m3"
    assert canonical_unit("TONS") == "tonne"
    assert units_compatible("tons", "tonne")
    assert not units_compatible("bags", "m3")
    assert convert_quantity(2000, "kg", "tonne") == 2.0
    assert convert_quantity(2, "tonne", "kg") == 2000.0
    assert convert_quantity(5, "bags", "m3") is None
    assert convert_quantity(3, "unknown-unit", "unknown-unit") == 3


def test_code_and_text_similarity_helpers() -> None:
    assert code_matches("PO-4500123", "po 4500123")
    assert code_matches("RB-010", "RB010")
    assert not code_matches("PO-4500123", "PO-4500199")
    assert text_similarity("ABC Building Materials Pte Ltd", "ABC Building Materials") > 0.9
    assert text_similarity("Cement OPC 50kg", "CEMENT OPC 50KG") == 1.0
    assert text_similarity("Delta Hardware", "ABC Building Materials") < 0.4
    assert text_similarity(None, "anything") == 0.0


def test_clean_delivery_matches_po_without_review_flags() -> None:
    po = make_po()
    result = match_delivery(make_extracted(), [po], "scan-clean")

    assert result.match_status == "matched"
    assert result.match_score > 0.9
    assert result.matched_purchase_order is not None
    assert result.matched_purchase_order.po_number == "PO-4500123"
    assert result.supplier_match.status == "matched"
    assert result.requires_review is False
    assert result.can_auto_approve is False
    assert result.recommended_action == "confirm"
    assert result.discrepancies == []
    assert result.missing_from_delivery == []
    assert all(item.status == "matched" for item in result.items)
    assert all(item.quantity_status == "match" for item in result.items)
    # "tons" and the PO unit "tonne" are the same canonical unit, so no
    # conversion note is needed.
    assert result.items[1].notes == []


def test_quantity_short_is_a_review_discrepancy() -> None:
    extracted = make_extracted()
    extracted.materials[0].quantity = 10
    extracted.materials[0].quantity_text = "10"
    result = match_delivery(extracted, [make_po()], "scan-short")

    codes = [entry.code for entry in result.discrepancies]
    assert "quantity_short" in codes
    assert result.requires_review is True
    assert result.recommended_action == "review"
    assert result.items[0].quantity_status == "short"
    assert result.items[0].expected_quantity == 20
    assert result.items[0].remaining_quantity == 20


def test_quantity_over_and_unit_mismatch_need_review() -> None:
    extracted = make_extracted()
    extracted.materials[0].quantity = 25
    extracted.materials[1].unit = "bags"
    result = match_delivery(extracted, [make_po()], "scan-over")

    codes = [entry.code for entry in result.discrepancies]
    assert "quantity_over" in codes
    assert "unit_mismatch" in codes
    assert result.requires_review is True
    assert result.items[0].quantity_status == "over"
    assert result.items[1].quantity_status == "unit_mismatch"


def test_kg_delivery_converts_to_tonne_po_unit() -> None:
    extracted = make_extracted()
    extracted.materials[1].quantity = 5000
    extracted.materials[1].unit = "kg"
    result = match_delivery(extracted, [make_po()], "scan-convert")

    item = result.items[1]
    assert item.quantity_status == "match"
    assert any("Converted 5000 kg to 5 tonne" in note for note in item.notes)
    assert result.requires_review is False


def test_unmatched_material_and_missing_po_item() -> None:
    extracted = make_extracted()
    extracted.materials = extracted.materials[:2]
    extracted.materials.append(
        extracted.materials[0].model_copy(
            update={"description": "Safety helmets blue", "code": "SH-01", "quantity": 3, "unit": "pieces"}
        )
    )
    result = match_delivery(extracted, [make_po()], "scan-extra")

    codes = [entry.code for entry in result.discrepancies]
    assert "unmatched_material" in codes
    assert "po_item_not_in_delivery" in codes
    assert result.requires_review is True
    assert len(result.missing_from_delivery) == 1
    assert result.missing_from_delivery[0].description == "PVC PIPE 20MM X 4M"
    info = [entry for entry in result.discrepancies if entry.code == "po_item_not_in_delivery"]
    assert info and all(entry.requires_review is False for entry in info)


def test_supplier_name_variation_can_still_match_po_reference() -> None:
    extracted = make_extracted()
    extracted.fields.supplier_name.value = "ABC Building Materials"
    result = match_delivery(extracted, [make_po()], "scan-supplier")

    assert result.supplier_match.status == "matched"
    assert result.match_status == "matched"
    assert result.requires_review is False


def test_po_reference_not_found_is_flagged() -> None:
    extracted = make_extracted()
    extracted.fields.po_reference.value = "PO-9999999"
    result = match_delivery(extracted, [make_po()], "scan-ref")

    codes = [entry.code for entry in result.discrepancies]
    assert "po_reference_mismatch" in codes
    assert "po_reference_not_found" in codes
    assert result.match_status in {"uncertain", "unmatched"}
    assert result.requires_review is True


def test_missing_fields_and_uncertain_ocr_are_flagged() -> None:
    extracted = make_extracted()
    extracted.fields.do_number.value = None
    extracted.fields.supplier_name.value = None
    extracted.fields.supplier_name.needs_review = True
    extracted.uncertain_fields = ["supplierName"]
    extracted.missing_fields = ["doNumber", "supplierName"]
    result = match_delivery(extracted, [make_po()], "scan-missing")

    codes = {entry.code for entry in result.discrepancies}
    assert "missing_do_number" in codes
    assert "missing_supplier" in codes
    assert "uncertain_extraction" in codes
    assert result.requires_review is True
    assert "doNumber" in result.missing_information


def test_no_materials_or_no_purchase_orders_cannot_confirm_cleanly() -> None:
    extracted = make_extracted()
    extracted.materials = []
    result = match_delivery(extracted, [make_po()], "scan-no-items")
    codes = [entry.code for entry in result.discrepancies]
    assert "no_materials" in codes
    assert result.requires_review is True

    result_empty = match_delivery(make_extracted(), [], "scan-no-pos")
    assert result_empty.match_status == "unmatched"
    assert result_empty.requires_review is True
    assert result_empty.matched_purchase_order is None


def test_chooses_best_of_multiple_purchase_orders() -> None:
    other = make_po(
        po_id=2,
        number="PO-4500201",
        supplier="Delta Hardware Pte Ltd",
        project="Tuas Yard",
        location="Tuas Road, Singapore",
    )
    other.items[0].description = "SAND"
    other.items[0].code = None
    other.items[1].description = "CEMENT OPC 50KG"
    other.items[1].code = "DH-CEM50"
    other.items[2].description = "GRAVEL 20MM"
    other.items[2].code = None

    result = match_delivery(make_extracted(), [other, make_po()], "scan-best")
    assert result.matched_purchase_order is not None
    assert result.matched_purchase_order.po_number == "PO-4500123"
    assert result.match_status == "matched"


def test_already_delivered_quantity_reduces_remaining() -> None:
    po = make_po()
    po.items[0].quantity_delivered = 12
    result = match_delivery(make_extracted(), [po], "scan-remaining")

    item = result.items[0]
    assert item.remaining_quantity == 8
    assert item.quantity_status == "over"  # delivering 20 against 8 remaining
    assert result.requires_review is True


def test_original_extracted_is_not_mutated_by_matching() -> None:
    extracted = make_extracted()
    before = copy.deepcopy(extracted.model_dump())
    match_delivery(extracted, [make_po()], "scan-pure")
    assert extracted.model_dump() == before


def test_empty_material_row_is_flagged() -> None:
    extracted = make_extracted()
    extracted.materials.append(
        extracted.materials[0].model_copy(
            update={
                "description": None,
                "code": None,
                "specification": None,
                "quantity": None,
                "quantity_text": None,
                "unit": None,
                "raw_text": "",
            }
        )
    )
    result = match_delivery(extracted, [make_po()], "scan-empty-row")

    codes = [entry.code for entry in result.discrepancies]
    assert "incomplete_material" in codes
    assert result.items[-1].status == "unmatched"
    assert result.requires_review is True
