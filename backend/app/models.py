"""SQLAlchemy models for delivery scanning, PO matching and confirmation."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Supplier(Base):
    __tablename__ = "suppliers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    contact: Mapped[str | None] = mapped_column(String(200))
    purchase_orders: Mapped[list["PurchaseOrder"]] = relationship(back_populates="supplier")


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    location: Mapped[str | None] = mapped_column(String(300))
    purchase_orders: Mapped[list["PurchaseOrder"]] = relationship(back_populates="project")


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    po_number: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    supplier_id: Mapped[int] = mapped_column(ForeignKey("suppliers.id"), nullable=False)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"), nullable=False)
    # open | partially_delivered | delivered
    status: Mapped[str] = mapped_column(String(30), default="open", nullable=False)
    order_date: Mapped[str | None] = mapped_column(String(20))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    supplier: Mapped[Supplier] = relationship(back_populates="purchase_orders")
    project: Mapped[Project] = relationship(back_populates="purchase_orders")
    items: Mapped[list["PurchaseOrderItem"]] = relationship(
        back_populates="purchase_order",
        cascade="all, delete-orphan",
        order_by="PurchaseOrderItem.line_no",
    )
    deliveries: Mapped[list["Delivery"]] = relationship(back_populates="matched_purchase_order")


class PurchaseOrderItem(Base):
    __tablename__ = "purchase_order_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    purchase_order_id: Mapped[int] = mapped_column(
        ForeignKey("purchase_orders.id"), nullable=False, index=True
    )
    line_no: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    description: Mapped[str] = mapped_column(String(300), nullable=False)
    code: Mapped[str | None] = mapped_column(String(80))
    specification: Mapped[str | None] = mapped_column(String(200))
    quantity_expected: Mapped[float] = mapped_column(Float, nullable=False)
    quantity_delivered: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    unit: Mapped[str] = mapped_column(String(30), nullable=False)

    purchase_order: Mapped[PurchaseOrder] = relationship(back_populates="items")


class Delivery(Base):
    __tablename__ = "deliveries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # One scan produces one delivery record. scan_id makes confirmation idempotent.
    scan_id: Mapped[str] = mapped_column(String(80), unique=True, nullable=False, index=True)
    do_number: Mapped[str | None] = mapped_column(String(120))
    supplier_name: Mapped[str | None] = mapped_column(String(200))
    delivery_date: Mapped[str | None] = mapped_column(String(40))
    project_or_location: Mapped[str | None] = mapped_column(String(300))

    # confirmed | flagged | rejected
    status: Mapped[str] = mapped_column(String(30), default="flagged", nullable=False)
    # matched | uncertain | unmatched
    match_status: Mapped[str] = mapped_column(String(30), default="unmatched", nullable=False)
    match_score: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    requires_review: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    po_update_applied: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    matched_purchase_order_id: Mapped[int | None] = mapped_column(
        ForeignKey("purchase_orders.id"), nullable=True
    )
    matched_purchase_order: Mapped[PurchaseOrder | None] = relationship(
        back_populates="deliveries"
    )

    raw_text: Mapped[str | None] = mapped_column(Text)
    extracted_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    corrected_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    verification_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)

    document_path: Mapped[str | None] = mapped_column(String(400))
    original_filename: Mapped[str | None] = mapped_column(String(200))
    captured_at: Mapped[str | None] = mapped_column(String(40))

    resolution_note: Mapped[str | None] = mapped_column(Text)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    items: Mapped[list["DeliveryItem"]] = relationship(
        back_populates="delivery",
        cascade="all, delete-orphan",
        order_by="DeliveryItem.extracted_index",
    )


class DeliveryItem(Base):
    __tablename__ = "delivery_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    delivery_id: Mapped[int] = mapped_column(
        ForeignKey("deliveries.id"), nullable=False, index=True
    )
    extracted_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    description: Mapped[str | None] = mapped_column(String(300))
    code: Mapped[str | None] = mapped_column(String(80))
    specification: Mapped[str | None] = mapped_column(String(200))
    quantity: Mapped[float | None] = mapped_column(Float)
    unit: Mapped[str | None] = mapped_column(String(30))
    raw_text: Mapped[str | None] = mapped_column(Text)
    needs_review: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    po_item_id: Mapped[int | None] = mapped_column(
        ForeignKey("purchase_order_items.id"), nullable=True
    )
    match_status: Mapped[str] = mapped_column(String(30), default="unmatched", nullable=False)
    match_score: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    quantity_status: Mapped[str] = mapped_column(String(30), default="unknown", nullable=False)

    delivery: Mapped[Delivery] = relationship(back_populates="items")
