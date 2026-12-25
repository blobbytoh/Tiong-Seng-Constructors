"""Pydantic request/response schemas.

API field names use camelCase so the mobile app can send and read its own
object shape without a separate mapping layer.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


# ---- Extracted delivery order (same shape as the mobile app) ----


ExtractionSource = Literal["device", "llm", "both"]


class ExtractedField(ApiModel):
    value: str | None = None
    confidence: float = 0.0
    needs_review: bool = False
    evidence: list[str] = Field(default_factory=list)
    # Which reader produced the value. None for older clients.
    source: ExtractionSource | None = None


class ExtractedFields(ApiModel):
    do_number: ExtractedField = Field(default_factory=ExtractedField)
    supplier_name: ExtractedField = Field(default_factory=ExtractedField)
    delivery_date: ExtractedField = Field(default_factory=ExtractedField)
    po_reference: ExtractedField = Field(default_factory=ExtractedField)
    project_or_location: ExtractedField = Field(default_factory=ExtractedField)
    remarks: ExtractedField = Field(default_factory=ExtractedField)
    receiving_acknowledgement: ExtractedField = Field(default_factory=ExtractedField)


class ExtractedMaterial(ApiModel):
    description: str | None = None
    code: str | None = None
    specification: str | None = None
    quantity: float | None = None
    quantity_text: str | None = None
    unit: str | None = None
    raw_text: str = ""
    confidence: float = 0.0
    needs_review: bool = False
    source: ExtractionSource | None = None


class ExtractedDocument(ApiModel):
    schema_version: Literal[1] = 1
    fields: ExtractedFields = Field(default_factory=ExtractedFields)
    materials: list[ExtractedMaterial] = Field(default_factory=list)
    other_information: list[ExtractedField] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)
    uncertain_fields: list[str] = Field(default_factory=list)
    raw_text: str = ""


# ---- Verification ----


class VerifyRequest(ApiModel):
    scan_id: str = Field(min_length=1, max_length=80)
    extracted: ExtractedDocument


class PurchaseOrderSummary(ApiModel):
    id: int
    po_number: str
    supplier_name: str
    project_name: str
    status: str


class SupplierMatch(ApiModel):
    similarity: float
    status: Literal["matched", "uncertain", "unmatched"]


class MatchedItem(ApiModel):
    extracted_index: int
    description: str | None = None
    code: str | None = None
    specification: str | None = None
    delivered_quantity: float | None = None
    unit: str | None = None
    po_item_id: int | None = None
    po_item_description: str | None = None
    match_score: float = 0.0
    status: Literal["matched", "uncertain", "unmatched"] = "unmatched"
    expected_quantity: float | None = None
    previously_delivered: float | None = None
    remaining_quantity: float | None = None
    quantity_status: Literal[
        "match", "short", "over", "unknown", "unit_mismatch"
    ] = "unknown"
    notes: list[str] = Field(default_factory=list)


class MissingPoItem(ApiModel):
    po_item_id: int
    description: str
    remaining_quantity: float
    unit: str


class Discrepancy(ApiModel):
    code: str
    severity: Literal["info", "warning", "error"]
    field: str | None = None
    message: str
    requires_review: bool = True


class VerificationResult(ApiModel):
    scan_id: str
    verified_at: str
    match_status: Literal["matched", "uncertain", "unmatched"]
    match_score: float
    matched_purchase_order: PurchaseOrderSummary | None = None
    supplier_match: SupplierMatch
    items: list[MatchedItem] = Field(default_factory=list)
    missing_from_delivery: list[MissingPoItem] = Field(default_factory=list)
    discrepancies: list[Discrepancy] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    requires_review: bool
    can_auto_approve: bool = False
    recommended_action: Literal["confirm", "review"]
    summary: str


# ---- Delivery confirmation ----


class ConfirmRequest(ApiModel):
    scan_id: str = Field(min_length=1, max_length=80)
    captured_at: str | None = None
    extracted: ExtractedDocument
    corrected_extracted: ExtractedDocument
    raw_text: str | None = None
    acknowledge_discrepancies: bool = False


class DeliveryItemOut(ApiModel):
    id: int
    extracted_index: int
    description: str | None = None
    code: str | None = None
    specification: str | None = None
    quantity: float | None = None
    unit: str | None = None
    raw_text: str | None = None
    needs_review: bool = False
    po_item_id: int | None = None
    match_status: str
    match_score: float
    quantity_status: str


class DeliverySummary(ApiModel):
    id: int
    scan_id: str
    do_number: str | None = None
    supplier_name: str | None = None
    delivery_date: str | None = None
    status: str
    match_status: str
    match_score: float
    requires_review: bool
    acknowledged: bool
    matched_po_id: int | None = None
    matched_po_number: str | None = None
    discrepancy_count: int = 0
    review_flag_count: int = 0
    po_update_applied: bool
    document_available: bool
    created_at: str


LookupStatus = Literal["processed", "needs_review", "rejected", "unprocessed"]


class DeliveryLookup(ApiModel):
    """Whether a DO number was already saved, for the scanner's AR status label."""

    status: LookupStatus
    do_number: str | None = None
    delivery: DeliverySummary | None = None


class DeliveryDetail(DeliverySummary):
    project_or_location: str | None = None
    matched_po_supplier: str | None = None
    matched_po_project: str | None = None
    matched_po_status: str | None = None
    extracted: ExtractedDocument | None = None
    corrected_extracted: ExtractedDocument | None = None
    verification: VerificationResult | None = None
    items: list[DeliveryItemOut] = Field(default_factory=list)
    raw_text: str | None = None
    resolution_note: str | None = None
    resolved_at: str | None = None


class ResolveRequest(ApiModel):
    decision: Literal["approve", "reject"]
    note: str | None = Field(default=None, max_length=500)


# ---- Purchase orders ----


class PurchaseOrderItemOut(ApiModel):
    id: int
    line_no: int
    description: str
    code: str | None = None
    specification: str | None = None
    quantity_expected: float
    quantity_delivered: float
    unit: str


class PurchaseOrderOut(ApiModel):
    id: int
    po_number: str
    supplier_name: str
    project_name: str
    project_location: str | None = None
    status: str
    order_date: str | None = None
    notes: str | None = None
    items: list[PurchaseOrderItemOut] = Field(default_factory=list)
