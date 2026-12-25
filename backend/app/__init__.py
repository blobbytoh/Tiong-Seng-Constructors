"""Tiong Seng delivery verification backend."""

from pathlib import Path

from dotenv import load_dotenv

# Load backend/.env before any module reads configuration. Real environment
# variables win over values in the file.
load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)
