"""FastAPI application: PO verification, delivery confirmation and dashboard."""

from __future__ import annotations

import json
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from .database import get_db, init_db, storage_dir
from .matching import match_delivery
from .models import Delivery, DeliveryItem, PurchaseOrder, utcnow
from .normalize import convert_quantity, normalize_code, text_similarity
from .ocr_extract import LlmFailed, LlmUnavailable, extract_document
from .schemas import (
    ConfirmRequest,
    DeliveryDetail,
    ExtractedDocument,
    DeliveryItemOut,
    DeliveryLookup,
    DeliverySummary,
    PurchaseOrderItemOut,
    PurchaseOrderOut,
    ResolveRequest,
    VerificationResult,
    VerifyRequest,
)

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
MAX_DOCUMENT_BYTES = 15 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="Tiong Seng Delivery Verification API",
    version="1.0.0",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---- Helpers ----


def _load_purchase_orders(db: Session) -> list[PurchaseOrder]:
    statement = (
        select(PurchaseOrder)
        .options(
            selectinload(PurchaseOrder.supplier),
            selectinload(PurchaseOrder.project),
            selectinload(PurchaseOrder.items),
        )
        .order_by(PurchaseOrder.id)
    )
    return list(db.scalars(statement).all())


def _delivery_query():
    return select(Delivery).options(
        selectinload(Delivery.items),
        selectinload(Delivery.matched_purchase_order),
    )


def _load_delivery(db: Session, delivery_id: int) -> Delivery | None:
    return db.scalar(_delivery_query().where(Delivery.id == delivery_id))


# Below this supplier similarity, two deliveries with the same DO number are
# treated as different suppliers that happen to reuse a number.
SAME_SUPPLIER_MIN_SIMILARITY = 0.5


# Letters OCR often reads in place of digits (and the other way round). DO
# numbers are compared with these folded together, so "MRM-D0-2026-9516"
# (zero) and "MRM-DO-2026-9516" (letter O) are the same DO.
_OCR_CONFUSABLE = str.maketrans({"O": "0", "I": "1", "L": "1", "S": "5", "B": "8"})


def do_number_key(value: str | None) -> str:
    """Comparison key for a DO number: no case, spaces, punctuation or OCR mix-ups."""
    return normalize_code(value).translate(_OCR_CONFUSABLE)


def _find_saved_delivery(
    db: Session,
    do_number: str | None,
    supplier_name: str | None = None,
    *,
    exclude_scan_id: str | None = None,
) -> Delivery | None:
    """The saved delivery with this DO number, or None.

    DO numbers are compared with do_number_key. When both
    sides name a supplier, a clearly different supplier is not a match. The
    table is small, so rows are compared in Python and no index is needed.
    """
    key = do_number_key(do_number)
    if not key:
        return None
    statement = (
        _delivery_query()
        .where(Delivery.do_number.is_not(None))
        .order_by(Delivery.id.desc())
    )
    best: Delivery | None = None
    best_score = -1.0
    for delivery in db.scalars(statement).all():
        if exclude_scan_id is not None and delivery.scan_id == exclude_scan_id:
            continue
        if do_number_key(delivery.do_number) != key:
            continue
        if supplier_name and delivery.supplier_name:
            score = text_similarity(supplier_name, delivery.supplier_name)
            if score < SAME_SUPPLIER_MIN_SIMILARITY:
                continue
        else:
            score = SAME_SUPPLIER_MIN_SIMILARITY
        if score > best_score:
            best, best_score = delivery, score
    return best


def _lookup_status(delivery: Delivery) -> str:
    if delivery.status == "rejected":
        return "rejected"
    if delivery.status == "flagged":
        return "needs_review"
    return "processed"


def _iso(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return value
    return value.isoformat()


def _discrepancy_counts(verification: dict | None) -> tuple[int, int]:
    entries = (verification or {}).get("discrepancies") or []
    total = len(entries)
    review = sum(1 for entry in entries if entry.get("requiresReview"))
    return total, review


def _summary(delivery: Delivery) -> DeliverySummary:
    total, review = _discrepancy_counts(delivery.verification_json)
    po = delivery.matched_purchase_order
    return DeliverySummary(
        id=delivery.id,
        scan_id=delivery.scan_id,
        do_number=delivery.do_number,
        supplier_name=delivery.supplier_name,
        delivery_date=delivery.delivery_date,
        status=delivery.status,
        match_status=delivery.match_status,
        match_score=delivery.match_score,
        requires_review=delivery.requires_review,
        acknowledged=delivery.acknowledged,
        matched_po_id=delivery.matched_purchase_order_id,
        matched_po_number=po.po_number if po is not None else None,
        discrepancy_count=total,
        review_flag_count=review,
        po_update_applied=delivery.po_update_applied,
        document_available=bool(delivery.document_path),
        created_at=_iso(delivery.created_at) or "",
    )


def _detail(delivery: Delivery) -> DeliveryDetail:
    summary = _summary(delivery).model_dump()
    po = delivery.matched_purchase_order
    verification = (
        VerificationResult.model_validate(delivery.verification_json)
        if delivery.verification_json
        else None
    )
    extracted = (
        delivery.extracted_json if delivery.extracted_json is not None else None
    )
    corrected = (
        delivery.corrected_json if delivery.corrected_json is not None else None
    )
    return DeliveryDetail(
        **summary,
        project_or_location=delivery.project_or_location,
        matched_po_supplier=po.supplier.name if po is not None and po.supplier else None,
        matched_po_project=po.project.name if po is not None and po.project else None,
        matched_po_status=po.status if po is not None else None,
        extracted=extracted,
        corrected_extracted=corrected,
        verification=verification,
        items=[DeliveryItemOut.model_validate(item) for item in delivery.items],
        raw_text=delivery.raw_text,
        resolution_note=delivery.resolution_note,
        resolved_at=_iso(delivery.resolved_at),
    )


def _save_document(upload: UploadFile) -> str:
    content_type = (upload.content_type or "").lower()
    if content_type and not content_type.startswith("image/"):
        raise HTTPException(
            status_code=415,
            detail="Only image uploads are accepted for the original document.",
        )
    suffix = ALLOWED_IMAGE_TYPES.get(content_type, "")
    if not suffix and upload.filename:
        candidate = Path(upload.filename).suffix.lower()
        if candidate in {".jpg", ".jpeg", ".png", ".webp"}:
            suffix = ".jpg" if candidate == ".jpeg" else candidate
    suffix = suffix or ".jpg"

    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = upload.file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_DOCUMENT_BYTES:
            raise HTTPException(
                status_code=413,
                detail="The original document is larger than 15 MB.",
            )
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(status_code=400, detail="The document upload is empty.")

    folder = storage_dir() / "deliveries" / uuid.uuid4().hex
    folder.mkdir(parents=True, exist_ok=True)
    file_path = folder / f"original{suffix}"
    try:
        with file_path.open("wb") as handle:
            for chunk in chunks:
                handle.write(chunk)
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="The document image could not be saved."
        ) from exc
    return str(file_path.relative_to(storage_dir()))


def _delete_document(relative_path: str | None) -> None:
    if not relative_path:
        return
    try:
        target = storage_dir() / relative_path
        if target.exists():
            target.unlink()
        if target.parent.exists() and not any(target.parent.iterdir()):
            target.parent.rmdir()
    except OSError:
        pass


def _refresh_po_status(po: PurchaseOrder) -> None:
    if not po.items:
        po.status = "open"
        return
    delivered_all = all(
        item.quantity_delivered + max(0.005, abs(item.quantity_expected) * 0.001)
        >= item.quantity_expected
        for item in po.items
    )
    any_delivered = any(item.quantity_delivered > 0 for item in po.items)
    if delivered_all:
        po.status = "delivered"
    elif any_delivered:
        po.status = "partially_delivered"
    else:
        po.status = "open"


def _apply_po_updates(
    delivery: Delivery, verification: dict | None, db: Session
) -> None:
    """Add delivered quantities to the matched PO and update its status.

    Runs once per delivery. Flagged deliveries are skipped until a reviewer
    approves them.
    """
    if delivery.po_update_applied or delivery.matched_purchase_order_id is None:
        return
    po = db.scalar(
        select(PurchaseOrder)
        .options(selectinload(PurchaseOrder.items))
        .where(PurchaseOrder.id == delivery.matched_purchase_order_id)
    )
    if po is None:
        return
    items_by_id = {item.id: item for item in po.items}
    for entry in (verification or {}).get("items") or []:
        po_item_id = entry.get("poItemId")
        delivered = entry.get("deliveredQuantity")
        unit = entry.get("unit")
        if po_item_id is None or delivered is None:
            continue
        po_item = items_by_id.get(po_item_id)
        if po_item is None:
            continue
        converted = convert_quantity(float(delivered), unit, po_item.unit)
        if converted is None or converted <= 0:
            continue
        po_item.quantity_delivered = round(po_item.quantity_delivered + converted, 4)
    _refresh_po_status(po)
    delivery.po_update_applied = True


# ---- Routes ----


@app.get("/health")
def health(db: Session = Depends(get_db)) -> dict[str, str]:
    db.execute(select(1))
    return {"status": "ok"}


@app.get("/api/purchase-orders", response_model=list[PurchaseOrderOut])
def list_purchase_orders(db: Session = Depends(get_db)) -> list[PurchaseOrderOut]:
    return [
        PurchaseOrderOut(
            id=po.id,
            po_number=po.po_number,
            supplier_name=po.supplier.name,
            project_name=po.project.name,
            project_location=po.project.location,
            status=po.status,
            order_date=po.order_date,
            notes=po.notes,
            items=[PurchaseOrderItemOut.model_validate(item) for item in po.items],
        )
        for po in _load_purchase_orders(db)
    ]


MAX_OCR_IMAGE_BYTES = 8 * 1024 * 1024


@app.post("/api/ocr/extract", response_model=ExtractedDocument)
def extract_ocr(
    image: UploadFile = File(...),
    extracted: str = Form(...),
    layout_text: str = Form(default="", alias="layoutText"),
) -> ExtractedDocument:
    """Improve the phone's OCR result with the AI fallback.

    The phone sends the rectified page image, its own parsed result and the
    layout text. The response has the same shape as the phone's result, with
    a `source` on each field. 503 means the fallback is not configured, and
    502 means the model call failed. In both cases the phone keeps its own
    result.
    """
    try:
        device = ExtractedDocument.model_validate_json(extracted)
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Invalid extracted document.",
                "errors": json.loads(exc.json(include_url=False))[:5],
            },
        ) from exc

    content_type = (image.content_type or "image/jpeg").lower()
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=415, detail="Upload a JPEG or PNG image.")
    data = image.file.read(MAX_OCR_IMAGE_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="The image upload is empty.")
    if len(data) > MAX_OCR_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="The image is larger than 8 MB.")

    try:
        return extract_document(data, content_type, device, layout_text)
    except LlmUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LlmFailed as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/deliveries/verify", response_model=VerificationResult)
def verify_delivery(
    request: VerifyRequest, db: Session = Depends(get_db)
) -> VerificationResult:
    purchase_orders = _load_purchase_orders(db)
    return match_delivery(request.extracted, purchase_orders, request.scan_id)


@app.post(
    "/api/deliveries/confirm",
    response_model=DeliveryDetail,
    status_code=201,
)
def confirm_delivery(
    response: Response,
    payload: str = Form(...),
    document: UploadFile | None = File(default=None),
    db: Session = Depends(get_db),
) -> DeliveryDetail:
    try:
        request = ConfirmRequest.model_validate_json(payload)
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Invalid confirmation payload.",
                "errors": json.loads(exc.json(include_url=False))[:5],
            },
        ) from exc

    existing = db.scalar(_delivery_query().where(Delivery.scan_id == request.scan_id))
    if existing is not None:
        response.status_code = 200
        return _detail(existing)

    duplicate = _find_saved_delivery(
        db,
        request.corrected_extracted.fields.do_number.value,
        request.corrected_extracted.fields.supplier_name.value,
        exclude_scan_id=request.scan_id,
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "message": (
                    f"DO {duplicate.do_number} was already processed. "
                    "It was not saved again."
                ),
                "code": "duplicate_do",
                "delivery": _summary(duplicate).model_dump(by_alias=True, mode="json"),
            },
        )

    purchase_orders = _load_purchase_orders(db)
    verification = match_delivery(
        request.corrected_extracted, purchase_orders, request.scan_id
    )
    verification_json = verification.model_dump(by_alias=True, mode="json")

    if verification.requires_review and not request.acknowledge_discrepancies:
        raise HTTPException(
            status_code=409,
            detail={
                "message": (
                    "This delivery has flagged items. Review them and acknowledge "
                    "the flags before you confirm."
                ),
                "verification": verification_json,
            },
        )

    corrected = request.corrected_extracted
    document_path = _save_document(document) if document is not None else None

    delivery = Delivery(
        scan_id=request.scan_id,
        do_number=corrected.fields.do_number.value,
        supplier_name=corrected.fields.supplier_name.value,
        delivery_date=corrected.fields.delivery_date.value,
        project_or_location=corrected.fields.project_or_location.value,
        status="flagged" if verification.requires_review else "confirmed",
        match_status=verification.match_status,
        match_score=verification.match_score,
        requires_review=verification.requires_review,
        acknowledged=request.acknowledge_discrepancies,
        matched_purchase_order_id=(
            verification.matched_purchase_order.id
            if verification.matched_purchase_order is not None
            else None
        ),
        raw_text=request.raw_text or corrected.raw_text,
        extracted_json=request.extracted.model_dump(by_alias=True, mode="json"),
        corrected_json=corrected.model_dump(by_alias=True, mode="json"),
        verification_json=verification_json,
        document_path=document_path,
        original_filename=document.filename if document is not None else None,
        captured_at=request.captured_at,
    )

    try:
        db.add(delivery)
        db.flush()
        for entry in verification.items:
            material = (
                corrected.materials[entry.extracted_index]
                if 0 <= entry.extracted_index < len(corrected.materials)
                else None
            )
            db.add(
                DeliveryItem(
                    delivery_id=delivery.id,
                    extracted_index=entry.extracted_index,
                    description=entry.description,
                    code=entry.code,
                    specification=entry.specification,
                    quantity=entry.delivered_quantity,
                    unit=entry.unit,
                    raw_text=material.raw_text if material is not None else None,
                    needs_review=bool(material.needs_review) if material is not None else False,
                    po_item_id=entry.po_item_id,
                    match_status=entry.status,
                    match_score=entry.match_score,
                    quantity_status=entry.quantity_status,
                )
            )
        if not verification.requires_review:
            _apply_po_updates(delivery, verification_json, db)
        db.commit()
    except IntegrityError:
        # Another request confirmed the same scan at the same time.
        db.rollback()
        _delete_document(document_path)
        existing = db.scalar(
            _delivery_query().where(Delivery.scan_id == request.scan_id)
        )
        if existing is None:
            raise
        response.status_code = 200
        return _detail(existing)
    except HTTPException:
        db.rollback()
        _delete_document(document_path)
        raise
    except Exception:
        db.rollback()
        _delete_document(document_path)
        raise

    saved = _load_delivery(db, delivery.id)
    assert saved is not None
    return _detail(saved)


@app.get("/api/deliveries/lookup", response_model=DeliveryLookup)
def lookup_delivery(
    do_number: str = Query(..., alias="doNumber", min_length=1, max_length=120),
    supplier: str | None = Query(default=None, max_length=200),
    db: Session = Depends(get_db),
) -> DeliveryLookup:
    """Tell the scanner whether this DO was already saved. Read only and fast."""
    delivery = _find_saved_delivery(db, do_number, supplier)
    if delivery is None:
        return DeliveryLookup(status="unprocessed", do_number=do_number)
    return DeliveryLookup(
        status=_lookup_status(delivery),
        do_number=delivery.do_number,
        delivery=_summary(delivery),
    )


@app.get("/api/deliveries", response_model=list[DeliverySummary])
def list_deliveries(db: Session = Depends(get_db)) -> list[DeliverySummary]:
    deliveries = db.scalars(
        _delivery_query().order_by(Delivery.created_at.desc(), Delivery.id.desc())
    ).all()
    return [_summary(delivery) for delivery in deliveries]


@app.get("/api/deliveries/{delivery_id}", response_model=DeliveryDetail)
def get_delivery(delivery_id: int, db: Session = Depends(get_db)) -> DeliveryDetail:
    delivery = _load_delivery(db, delivery_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery record not found.")
    return _detail(delivery)


@app.get("/api/deliveries/{delivery_id}/document")
def get_delivery_document(delivery_id: int, db: Session = Depends(get_db)):
    delivery = db.get(Delivery, delivery_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery record not found.")
    if not delivery.document_path:
        raise HTTPException(status_code=404, detail="No original document is stored.")
    target = (storage_dir() / delivery.document_path).resolve()
    allowed_root = storage_dir().resolve()
    if allowed_root not in target.parents or not target.is_file():
        raise HTTPException(status_code=404, detail="The stored document is missing.")
    media_type = "image/jpeg"
    if target.suffix.lower() == ".png":
        media_type = "image/png"
    elif target.suffix.lower() == ".webp":
        media_type = "image/webp"
    return FileResponse(target, media_type=media_type)


@app.post("/api/deliveries/{delivery_id}/resolve", response_model=DeliveryDetail)
def resolve_delivery(
    delivery_id: int, request: ResolveRequest, db: Session = Depends(get_db)
) -> DeliveryDetail:
    delivery = _load_delivery(db, delivery_id)
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery record not found.")
    if delivery.status != "flagged":
        raise HTTPException(
            status_code=409,
            detail="Only flagged deliveries can be approved or rejected.",
        )
    if request.decision == "approve":
        delivery.status = "confirmed"
        _apply_po_updates(delivery, delivery.verification_json, db)
    else:
        delivery.status = "rejected"
    delivery.resolution_note = request.note
    delivery.resolved_at = utcnow()
    db.commit()
    saved = _load_delivery(db, delivery_id)
    assert saved is not None
    return _detail(saved)


@app.get("/", include_in_schema=False)
def root() -> RedirectResponse:
    return RedirectResponse(url="/dashboard/")


if STATIC_DIR.is_dir():
    app.mount(
        "/dashboard",
        StaticFiles(directory=str(STATIC_DIR), html=True),
        name="dashboard",
    )
