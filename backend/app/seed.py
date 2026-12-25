"""Seed sample suppliers, projects and purchase orders.

Run once after the database is ready:

    python -m app.seed

The seed is idempotent: existing purchase orders are not duplicated.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import SessionLocal, init_db
from .models import Project, PurchaseOrder, PurchaseOrderItem, Supplier


def _item(
    line_no: int,
    description: str,
    code: str | None,
    quantity: float,
    unit: str,
    specification: str | None = None,
) -> PurchaseOrderItem:
    return PurchaseOrderItem(
        line_no=line_no,
        description=description,
        code=code,
        specification=specification,
        quantity_expected=quantity,
        quantity_delivered=0.0,
        unit=unit,
    )


def seed_database(db: Session) -> None:
    suppliers = {
        name: Supplier(name=name)
        for name in (
            "ABC Building Materials Pte Ltd",
            "Delta Hardware Pte Ltd",
            "Sin Heng Steel Supplies Pte Ltd",
        )
    }
    projects = {
        "Marina Bay Site": Project(
            name="Marina Bay Site",
            location="123 Marina Boulevard, Singapore",
        ),
        "Tuas Yard": Project(
            name="Tuas Yard",
            location="Tuas Road, Singapore",
        ),
    }

    existing_suppliers = {
        supplier.name: supplier for supplier in db.scalars(select(Supplier)).all()
    }
    for name, supplier in suppliers.items():
        if name in existing_suppliers:
            suppliers[name] = existing_suppliers[name]
        else:
            db.add(supplier)
    existing_projects = {
        project.name: project for project in db.scalars(select(Project)).all()
    }
    for name, project in projects.items():
        if name in existing_projects:
            projects[name] = existing_projects[name]
        else:
            db.add(project)
    db.flush()

    sample_orders = [
        PurchaseOrder(
            po_number="PO-4500123",
            supplier=suppliers["ABC Building Materials Pte Ltd"],
            project=projects["Marina Bay Site"],
            status="open",
            order_date="2026-12-01",
            notes="Main structure materials.",
            items=[
                _item(1, "CEMENT OPC 50KG", "ABC-123", 20, "bags"),
                _item(2, "STEEL REBAR 10MM", "RB-010", 5, "tonne"),
                _item(3, "PVC PIPE 20MM X 4M", "PP-204", 15, "length"),
            ],
        ),
        PurchaseOrder(
            po_number="PO-4500199",
            supplier=suppliers["ABC Building Materials Pte Ltd"],
            project=projects["Marina Bay Site"],
            status="open",
            order_date="2026-12-05",
            notes="Concrete pour for level 3.",
            items=[
                _item(1, "READY-MIX CONCRETE GRADE 30", "RC-30", 40, "m3"),
                _item(2, "CEMENT OPC 50KG", "ABC-123", 200, "bags"),
            ],
        ),
        PurchaseOrder(
            po_number="PO-4500201",
            supplier=suppliers["Delta Hardware Pte Ltd"],
            project=projects["Tuas Yard"],
            status="open",
            order_date="2026-12-10",
            notes="Yard backfill and general hardware.",
            items=[
                _item(1, "SAND", None, 50, "m3", "Washed river sand"),
                _item(2, "CEMENT OPC 50KG", "DH-CEM50", 100, "bags"),
            ],
        ),
    ]

    existing_numbers = set(db.scalars(select(PurchaseOrder.po_number)).all())
    for order in sample_orders:
        if order.po_number not in existing_numbers:
            db.add(order)
    db.commit()


def main() -> None:
    init_db()
    with SessionLocal() as db:
        seed_database(db)
    print("Seed complete.")


if __name__ == "__main__":
    main()
