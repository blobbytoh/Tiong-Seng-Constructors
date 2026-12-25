"""Shared pytest fixtures. A temporary SQLite database is used for every test."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import pytest

_TMP_ROOT = Path(tempfile.mkdtemp(prefix="delivery-backend-test-"))
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP_ROOT / 'test.db'}"
os.environ["STORAGE_DIR"] = str(_TMP_ROOT / "storage")

from fastapi.testclient import TestClient  # noqa: E402

from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import seed_database  # noqa: E402


def _reset_database() -> None:
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)


@pytest.fixture()
def client():
    _reset_database()
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def seeded_client():
    _reset_database()
    with SessionLocal() as session:
        seed_database(session)
    with TestClient(app) as test_client:
        yield test_client
