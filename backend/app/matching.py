"""PO matching and delivery verification.

The matcher compares an extracted delivery order with the company purchase
orders. It never auto-approves a delivery: every discrepancy or uncertain
match sets ``requires_review``.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable

from .models import PurchaseOrder, PurchaseOrderItem
from .normalize import (
    canonical_unit,
    code_matches,
    code_similarity,
    convert_quantity,
    normalize_text,
    text_similarity,
    units_compatible,
)
from .schemas import (
    Discrepancy,
    ExtractedDocument,
    ExtractedMaterial,
    MatchedItem,
    MissingPoItem,
    PurchaseOrderSummary,
    SupplierMatch,
    VerificationResult,
)

MATCH_STATUS_THRESHOLD = 0.70
UNCERTAIN_STATUS_THRESHOLD = 0.40
ITEM_MATCH_THRESHOLD = 0.62
ITEM_UNCERTAIN_THRESHOLD = 0.45
SUPPLIER_MATCH_THRESHOLD = 0.65
SUPPLIER_UNCERTAIN_THRESHOLD = 0.45
PROJECT_MATCH_THRESHOLD = 0.50
QUANTITY_TOLERANCE_RATIO = 0.001
QUANTITY_TOLERANCE_MIN = 0.005

CRITICAL_FIELDS = ("doNumber", "supplierName", "materials")
FIELD_LABELS = {
    "doNumber": "DO number",
    "supplierName": "supplier",
    "deliveryDate": "delivery date",
    "poReference": "PO reference",
    "projectOrLocation": "project or location",
    "remarks": "remarks",
    "receivingAcknowledgement": "receiving acknowledgement",
    "materials": "materials",
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _raw_quantity(material: ExtractedMaterial) -> float | None:
    if material.quantity is not None:
        return material.quantity
    text = (material.quantity_text or "").strip()
    if not text:
        return None
    try:
        value = float(text.replace(",", ""))
    except ValueError:
        return None
    return value if value >= 0 else None


def material_item_score(
    material: ExtractedMaterial, po_item: PurchaseOrderItem
) -> float:
    """Similarity of one extracted material and one PO line, in 0..1."""
    description = material.description or ""
    parts: list[tuple[float, float]] = [
        (text_similarity(description, po_item.description), 0.70)
    ]
    if material.code and po_item.code:
        parts.append((code_similarity(material.code, po_item.code), 0.20))
    if material.specification and po_item.specification:
        parts.append(
            (text_similarity(material.specification, po_item.specification), 0.10)
        )
    # Description can be missing on a very short table row. A matching code alone
    # must then carry the score.
    if not description.strip() and material.code and po_item.code:
        return round(code_similarity(material.code, po_item.code), 4)
    total_weight = sum(weight for _, weight in parts)
    if total_weight == 0:
        return 0.0
    return round(sum(score * weight for score, weight in parts) / total_weight, 4)


def _po_ref_matches(po_reference: str | None, po: PurchaseOrder) -> bool:
    if not po_reference:
        return False
    return code_matches(po_reference, po.po_number)


def _supplier_similarity(extracted: ExtractedDocument, po: PurchaseOrder) -> float:
    supplier_name = extracted.fields.supplier_name.value
    if not supplier_name:
        return 0.0
    return text_similarity(supplier_name, po.supplier.name)


def _project_similarity(extracted: ExtractedDocument, po: PurchaseOrder) -> float:
    project = extracted.fields.project_or_location.value
    if not project:
        return 0.0
    name_score = text_similarity(project, po.project.name)
    location_score = text_similarity(project, po.project.location)
    return max(name_score, location_score)


def _material_overlap(extracted: ExtractedDocument, po: PurchaseOrder) -> float:
    if not extracted.materials or not po.items:
        return 0.0
    scores: list[float] = []
    for material in extracted.materials:
        best = max((material_item_score(material, item) for item in po.items), default=0.0)
        scores.append(best)
    return round(sum(scores) / len(scores), 4)


def _candidate_score(extracted: ExtractedDocument, po: PurchaseOrder) -> float:
    """Weighted score for one PO, using every field that the OCR found."""
    weighted: list[tuple[float, float]] = []
    po_reference = extracted.fields.po_reference.value

    if po_reference:
        weighted.append((0.30, 1.0 if _po_ref_matches(po_reference, po) else 0.0))
    if extracted.fields.supplier_name.value:
        weighted.append((0.25, _supplier_similarity(extracted, po)))
    if extracted.fields.project_or_location.value:
        weighted.append((0.10, _project_similarity(extracted, po)))
    if extracted.materials:
        weighted.append((0.35, _material_overlap(extracted, po)))

    total_weight = sum(weight for weight, _ in weighted)
    if total_weight == 0:
        return 0.0
    return sum(weight * value for weight, value in weighted) / total_weight


def _pick_po(
    extracted: ExtractedDocument, purchase_orders: list[PurchaseOrder]
) -> tuple[PurchaseOrder | None, float]:
    best: PurchaseOrder | None = None
    best_score = 0.0
    for po in sorted(purchase_orders, key=lambda candidate: candidate.id or 0):
        score = _candidate_score(extracted, po)
        if best is None or score > best_score:
            best = po
            best_score = score
    return best, round(best_score, 4)


def _assign_items(
    extracted: ExtractedDocument, po: PurchaseOrder
) -> list[tuple[int, PurchaseOrderItem, float]]:
    """Greedy one-to-one assignment of extracted rows to PO lines."""
    pairs: list[tuple[float, int, int]] = []
    for index, material in enumerate(extracted.materials):
        for item_index, po_item in enumerate(po.items):
            score = material_item_score(material, po_item)
            if score >= ITEM_UNCERTAIN_THRESHOLD:
                pairs.append((score, index, item_index))
    pairs.sort(key=lambda entry: (-entry[0], entry[1], entry[2]))

    used_extracted: set[int] = set()
    used_items: set[int] = set()
    assigned: list[tuple[int, PurchaseOrderItem, float]] = []
    for score, index, item_index in pairs:
        if index in used_extracted or item_index in used_items:
            continue
        used_extracted.add(index)
        used_items.add(item_index)
        assigned.append((index, po.items[item_index], score))
    assigned.sort(key=lambda entry: entry[0])
    return assigned


def _threshold_for_remaining(remaining: float) -> float:
    return max(QUANTITY_TOLERANCE_MIN, abs(remaining) * QUANTITY_TOLERANCE_RATIO)


def match_delivery(
    extracted: ExtractedDocument,
    purchase_orders: Iterable[PurchaseOrder],
    scan_id: str,
) -> VerificationResult:
    """Compare one extracted delivery order with all purchase orders."""
    orders = list(purchase_orders)
    discrepancies: list[Discrepancy] = []
    missing_information = list(dict.fromkeys(extracted.missing_fields))

    def add_discrepancy(
        code: str,
        severity: str,
        message: str,
        field: str | None = None,
        requires_review: bool = True,
    ) -> None:
        discrepancies.append(
            Discrepancy(
                code=code,
                severity=severity,
                field=field,
                message=message,
                requires_review=requires_review,
            )
        )

    # OCR uncertainty from the mobile parser.
    for name in extracted.uncertain_fields:
        if name == "materials":
            continue
        label = FIELD_LABELS.get(name, name)
        add_discrepancy(
            "uncertain_extraction",
            "warning",
            f"OCR marked the {label} as uncertain. Check it against the paper.",
            field=name,
        )

    fields = extracted.fields
    if fields.do_number.value is None:
        add_discrepancy(
            "missing_do_number",
            "warning",
            "The DO number was not found. Enter it before you confirm.",
            field="doNumber",
        )

    if not extracted.materials:
        add_discrepancy(
            "no_materials",
            "error",
            "No material lines were found on the delivery order.",
            field="materials",
        )
        missing_information.append("materials")

    best_po, score = _pick_po(extracted, orders)
    po_reference = fields.po_reference.value

    if not orders:
        match_status = "unmatched"
        add_discrepancy(
            "no_purchase_orders",
            "error",
            "No purchase orders exist in the system for matching.",
            field="poReference",
        )
    elif best_po is None or score < UNCERTAIN_STATUS_THRESHOLD:
        match_status = "unmatched"
        add_discrepancy(
            "no_po_match",
            "error",
            "No purchase order matches this delivery.",
            field="poReference",
        )
    elif score < MATCH_STATUS_THRESHOLD:
        match_status = "uncertain"
        add_discrepancy(
            "match_uncertain",
            "warning",
            f"The best purchase order match ({best_po.po_number}) is uncertain "
            f"({round(score * 100)}% match).",
            field="poReference",
        )
    else:
        match_status = "matched"

    if po_reference and best_po is not None and not _po_ref_matches(po_reference, best_po):
        add_discrepancy(
            "po_reference_mismatch",
            "warning",
            f"The PO reference on the delivery ({po_reference}) does not match "
            f"the selected PO ({best_po.po_number}).",
            field="poReference",
        )
        if match_status == "matched":
            match_status = "uncertain"

    if po_reference and best_po is not None and not any(
        _po_ref_matches(po_reference, po) for po in orders
    ):
        add_discrepancy(
            "po_reference_not_found",
            "warning",
            f"The PO reference {po_reference} was not found in the system. "
            "The match uses other fields.",
            field="poReference",
        )

    supplier_match = SupplierMatch(similarity=0.0, status="unmatched")
    if best_po is not None:
        supplier_match = _evaluate_supplier(extracted, best_po, add_discrepancy)

    matched_summary: PurchaseOrderSummary | None = None
    items: list[MatchedItem] = []
    missing_from_delivery: list[MissingPoItem] = []

    if best_po is not None:
        matched_summary = PurchaseOrderSummary(
            id=best_po.id,
            po_number=best_po.po_number,
            supplier_name=best_po.supplier.name,
            project_name=best_po.project.name,
            status=best_po.status,
        )
        _evaluate_project(extracted, best_po, add_discrepancy)

        assigned = _assign_items(extracted, best_po)
        assigned_by_index = {index: (po_item, item_score) for index, po_item, item_score in assigned}
        matched_po_item_ids: set[int] = set()

        for index, material in enumerate(extracted.materials):
            assignment = assigned_by_index.get(index)
            matched_item = _evaluate_material(
                index,
                material,
                assignment,
                add_discrepancy,
            )
            items.append(matched_item)
            if matched_item.po_item_id is not None:
                matched_po_item_ids.add(matched_item.po_item_id)

        for po_item in best_po.items:
            remaining = max(0.0, po_item.quantity_expected - po_item.quantity_delivered)
            if po_item.id in matched_po_item_ids or remaining <= 0:
                continue
            missing_from_delivery.append(
                MissingPoItem(
                    po_item_id=po_item.id,
                    description=po_item.description,
                    remaining_quantity=round(remaining, 4),
                    unit=po_item.unit,
                )
            )
        for missing in missing_from_delivery:
            add_discrepancy(
                "po_item_not_in_delivery",
                "info",
                f"{missing.description}: {missing.remaining_quantity:g} "
                f"{missing.unit} remains on PO {best_po.po_number} and is not "
                "in this delivery.",
                field="materials",
                requires_review=False,
            )

    requires_review = any(entry.requires_review for entry in discrepancies)
    requires_review = requires_review or match_status != "matched" or not extracted.materials

    review_count = sum(1 for entry in discrepancies if entry.requires_review)
    if requires_review:
        if match_status == "unmatched":
            summary = "No purchase order match found. Review this delivery before you confirm it."
        elif match_status == "uncertain":
            summary = (
                f"Possible match {best_po.po_number if best_po else ''} "
                f"({round(score * 100)}%). Review the flagged items before you confirm."
            )
        else:
            summary = (
                f"Matched {best_po.po_number if best_po else 'a purchase order'} with "
                f"{review_count} item{'s' if review_count != 1 else ''} to review."
            )
    else:
        summary = (
            f"Matched {best_po.po_number if best_po else 'a purchase order'}. "
            "No discrepancies found."
        )

    return VerificationResult(
        scan_id=scan_id,
        verified_at=_now_iso(),
        match_status=match_status,
        match_score=score,
        matched_purchase_order=matched_summary,
        supplier_match=supplier_match,
        items=items,
        missing_from_delivery=missing_from_delivery,
        discrepancies=discrepancies,
        missing_information=missing_information,
        requires_review=requires_review,
        can_auto_approve=False,
        recommended_action="review" if requires_review else "confirm",
        summary=summary,
    )


def _evaluate_supplier(extracted: ExtractedDocument, po: PurchaseOrder, add_discrepancy) -> SupplierMatch:
    supplier_name = extracted.fields.supplier_name.value
    if not supplier_name:
        add_discrepancy(
            "missing_supplier",
            "warning",
            "The supplier name was not found. Enter it before you confirm.",
            field="supplierName",
        )
        return SupplierMatch(similarity=0.0, status="unmatched")

    similarity = text_similarity(supplier_name, po.supplier.name)
    if similarity >= SUPPLIER_MATCH_THRESHOLD:
        return SupplierMatch(similarity=round(similarity, 4), status="matched")
    if similarity >= SUPPLIER_UNCERTAIN_THRESHOLD:
        add_discrepancy(
            "supplier_uncertain",
            "warning",
            f"The supplier '{supplier_name}' may be '{po.supplier.name}' "
            f"({round(similarity * 100)}% name match).",
            field="supplierName",
        )
        return SupplierMatch(similarity=round(similarity, 4), status="uncertain")
    add_discrepancy(
        "supplier_mismatch",
        "warning",
        f"The supplier '{supplier_name}' does not match PO supplier "
        f"'{po.supplier.name}'.",
        field="supplierName",
    )
    return SupplierMatch(similarity=round(similarity, 4), status="unmatched")


def _evaluate_project(extracted: ExtractedDocument, po: PurchaseOrder, add_discrepancy) -> None:
    project = extracted.fields.project_or_location.value
    if not project:
        return
    similarity = _project_similarity(extracted, po)
    if similarity >= PROJECT_MATCH_THRESHOLD:
        return
    add_discrepancy(
        "project_mismatch",
        "warning",
        f"The project or location '{project}' does not clearly match PO project "
        f"'{po.project.name}'.",
        field="projectOrLocation",
    )


def _evaluate_material(
    index: int,
    material: ExtractedMaterial,
    assignment: tuple[PurchaseOrderItem, float] | None,
    add_discrepancy,
) -> MatchedItem:
    quantity = _raw_quantity(material)
    notes: list[str] = []
    field_name = f"materials[{index}]"

    if material.needs_review:
        add_discrepancy(
            "material_uncertain",
            "warning",
            f"Item {index + 1} ({material.description or 'no description'}) was "
            "flagged by OCR. Check the line against the paper.",
            field=field_name,
        )

    if assignment is None:
        if not (material.description or material.code):
            add_discrepancy(
                "incomplete_material",
                "warning",
                f"Item {index + 1} has no description or code.",
                field=field_name,
            )
        else:
            add_discrepancy(
                "unmatched_material",
                "warning",
                f"Item {index + 1} ({material.description or material.code}) was "
                "not found on the matched purchase order.",
                field=field_name,
            )
        return MatchedItem(
            extracted_index=index,
            description=material.description,
            code=material.code,
            specification=material.specification,
            delivered_quantity=quantity,
            unit=material.unit,
            match_score=0.0,
            status="unmatched",
            quantity_status="unknown",
            notes=notes,
        )

    po_item, item_score = assignment
    item_status = "matched" if item_score >= ITEM_MATCH_THRESHOLD else "uncertain"
    if item_status == "uncertain":
        add_discrepancy(
            "item_match_uncertain",
            "warning",
            f"Item {index + 1} ({material.description or material.code}) may match "
            f"PO line '{po_item.description}' ({round(item_score * 100)}% match).",
            field=field_name,
        )

    remaining = max(0.0, po_item.quantity_expected - po_item.quantity_delivered)
    delivered = quantity
    converted: float | None = None
    quantity_status = "unknown"

    if delivered is None:
        add_discrepancy(
            "missing_quantity",
            "warning",
            f"Item {index + 1} ({material.description or po_item.description}) has "
            "no delivered quantity.",
            field=field_name,
        )
    elif not material.unit:
        add_discrepancy(
            "missing_unit",
            "warning",
            f"Item {index + 1} ({material.description or po_item.description}) has "
            "no unit of measurement.",
            field=field_name,
        )
        quantity_status = "unknown"
    elif not units_compatible(material.unit, po_item.unit):
        add_discrepancy(
            "unit_mismatch",
            "warning",
            f"Item {index + 1} ({material.description or po_item.description}): "
            f"unit '{material.unit}' cannot be compared with PO unit '{po_item.unit}'.",
            field=field_name,
        )
        quantity_status = "unit_mismatch"
    else:
        converted = convert_quantity(delivered, material.unit, po_item.unit)
        if converted is None:
            quantity_status = "unit_mismatch"
            add_discrepancy(
                "unit_mismatch",
                "warning",
                f"Item {index + 1}: unit '{material.unit}' cannot be converted to "
                f"PO unit '{po_item.unit}'.",
                field=field_name,
            )
        else:
            if canonical_unit(material.unit) != canonical_unit(po_item.unit):
                notes.append(
                    f"Converted {delivered:g} {material.unit} to "
                    f"{converted:g} {po_item.unit}."
                )
            tolerance = _threshold_for_remaining(remaining)
            if abs(converted - remaining) <= tolerance:
                quantity_status = "match"
            elif converted < remaining:
                quantity_status = "short"
                add_discrepancy(
                    "quantity_short",
                    "warning",
                    f"Item {index + 1} ({material.description or po_item.description}): "
                    f"delivered {converted:g} {po_item.unit}, PO remaining "
                    f"{remaining:g} {po_item.unit}.",
                    field=field_name,
                )
            else:
                quantity_status = "over"
                add_discrepancy(
                    "quantity_over",
                    "warning",
                    f"Item {index + 1} ({material.description or po_item.description}): "
                    f"delivered {converted:g} {po_item.unit}, PO remaining "
                    f"{remaining:g} {po_item.unit}.",
                    field=field_name,
                )

    return MatchedItem(
        extracted_index=index,
        description=material.description,
        code=material.code,
        specification=material.specification,
        delivered_quantity=delivered,
        unit=material.unit,
        po_item_id=po_item.id,
        po_item_description=po_item.description,
        match_score=round(item_score, 4),
        status=item_status,
        expected_quantity=po_item.quantity_expected,
        previously_delivered=po_item.quantity_delivered,
        remaining_quantity=round(remaining, 4),
        quantity_status=quantity_status,
        notes=notes,
    )
