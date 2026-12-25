# Delivery Verification Backend (Phases 6–7)

FastAPI service for the AR Delivery Order Scanning System. It checks an
extracted delivery order against purchase orders, stores confirmed
deliveries and serves a small web dashboard.

## Phase 6 and 7 objectives

Written before the implementation and checked again after it:

**Phase 6 — Backend integration and PO matching**

1. Receive the extracted delivery order from the React Native app.
2. Match the DO to existing PO records despite different supplier naming,
   abbreviations, units and material descriptions.
3. Identify the matching project, supplier and delivery record.
4. Compare material descriptions, codes, specifications and quantities
   (expected, already delivered and remaining).
5. List missing information, missing PO lines and discrepancies.
6. Flag uncertain matches for manual review.
7. Never auto-approve a delivery when values are uncertain or differ.
8. Return the verification result to the app.

**Phase 7 — Delivery confirmation workflow**

1. Give the app a review page with the extracted and verified data.
2. Allow corrections to OCR fields and material lines.
3. Show the matched PO and discrepancies on the review page.
4. Let the employee confirm the delivery.
5. Submit the confirmed data and original document to the backend.
6. Store the original image, extracted text/data and verification result.
7. Update the delivery status and the PO line quantities and status.
8. Keep flagged deliveries for further review instead of approving them.
9. Make updated delivery records available in the web dashboard.

## Review result

Checked after the implementation (see the tests and the live HTTP check):

| Objective | Result |
| --- | --- |
| Receive DO data over HTTP | Done: `POST /api/deliveries/verify` and `POST /api/deliveries/confirm` accept the same camelCase JSON shape as the app. |
| Match with naming and unit variations | Done: case/punctuation normalisation, legal-suffix removal, construction abbreviations, `difflib` text similarity, code matching and unit families (`kg`/`g`/`tonne`, `m3`/`litre`, `m`/`cm`/`mm`). Verified in unit tests, including 5000 kg against a 5 tonne PO line. |
| Project, supplier and delivery records | Done: the matched PO returns supplier and project; each confirmation creates a delivery record with items; flagged records are kept for review. |
| Compare descriptions, codes, specs, quantities | Done: one-to-one item assignment on description, code and specification; delivered quantity is converted to the PO unit and compared with the remaining PO quantity. |
| Missing information and discrepancies | Done: `missingInformation`, `missingFromDelivery`, and `discrepancies` with severity and `requiresReview` flags. |
| Flag uncertain matches | Done: uncertain match, supplier, project, item or OCR field sets `requiresReview`, and `canAutoApprove` is always `false`. |
| No automatic approval | Done in two places: the API rejects an unacknowledged flagged confirmation with HTTP 409, and a flagged delivery does not change PO quantities until a reviewer approves it. |
| Return result to the app | Done: the mobile review page shows the match, flags, missing fields and per-item statuses. |
| Review page and corrections | Done in the mobile app: editable fields, editable material rows, add/remove item, validation and a re-check step after edits. |
| Confirm and submit | Done: `Confirm delivery` re-verifies the edited data, then sends a multipart request with the corrected JSON and the original JPEG. |
| Store original, extracted and verification | Done on the server: image under `storage/deliveries/<uuid>/`, original and corrected extracted JSON, raw OCR text and verification JSON in the database. The app also saves `verification.json` and `confirmation.json` beside the image. |
| Update delivery and PO statuses | Done: clean deliveries become `confirmed` and update PO quantities/status (`open` → `partially_delivered` → `delivered`); flagged deliveries stay `flagged` until approved or rejected. Confirmation is idempotent by `scanId`, so a retry does not double-count quantities. |
| Dashboard records | Done: `/dashboard/` lists deliveries, PO matches, flag counts and PO progress, shows a detail drawer, and lets a reviewer approve or reject a flagged delivery. **Gap found and documented:** the brief names an "existing React web dashboard"; none existed, so the dashboard is a single static page served by FastAPI, not a React app. |

Other issues found during the review pass and fixed:

- Empty material rows are now flagged as `incomplete_material` instead of
  being ignored.
- Confirm validates an uploaded document's type and size before saving, and
  removes the file if the database write fails.
- A repeated confirmation with the same `scanId` returns the existing record
  and never applies PO updates twice.
- `resolve` only accepts a flagged delivery; a second approve returns 409 and
  does not apply PO updates again.
- Tests cover clean confirmation, acknowledgement enforcement, flagged
  approve/reject, quantity conversion, unknown PO reference, partial second
  delivery, bad uploads, bad payloads and missing records.

## Files

| Path | Purpose |
| --- | --- |
| `app/database.py` | Engine, session, `DATABASE_URL` (PostgreSQL or SQLite fallback) and storage folder. |
| `app/models.py` | Suppliers, projects, purchase orders and items, deliveries and delivery items. |
| `app/schemas.py` | Pydantic models with camelCase aliases shared with the app. |
| `app/normalize.py` | Text, code and unit normalisation and conversion. |
| `app/matching.py` | PO candidate scoring, item assignment, quantity checks and discrepancy rules. |
| `app/main.py` | FastAPI routes, document upload, PO updates, resolution and static dashboard mount. |
| `app/seed.py` | Idempotent sample suppliers, projects and three POs. |
| `static/index.html` | Web dashboard (vanilla HTML/CSS/JS, no build step). |
| `tests/` | 27 pytest tests for normalisation, matching and the HTTP API. |

## API

| Method and path | Purpose |
| --- | --- |
| `GET /health` | Service and database health check. |
| `GET /api/purchase-orders` | POs with supplier, project, status and line progress. |
| `POST /api/deliveries/verify` | `{ scanId, extracted }` → verification result. No data is saved. |
| `POST /api/deliveries/confirm` | Multipart: `payload` (JSON of `scanId`, `capturedAt`, `extracted`, `correctedExtracted`, `rawText`, `acknowledgeDiscrepancies`) and optional `document` image. Re-verifies, stores the delivery, returns the detail. HTTP 409 when flags exist without acknowledgement. Same `scanId` → returns the existing record. |
| `GET /api/deliveries` | Delivery records with status, PO match and flag counts. |
| `GET /api/deliveries/{id}` | Full record: extracted data, corrected data, verification, items, raw text. |
| `GET /api/deliveries/{id}/document` | Stored original image. |
| `POST /api/deliveries/{id}/resolve` | `{ decision: "approve" \| "reject", note? }` for a flagged delivery. Approve applies PO updates. |
| `GET /dashboard/` | Web dashboard. |

## Matching rules (short)

- Supplier names: legal words (`PTE`, `LTD`, `SDN BHD`, ...) are dropped,
  words are upper-cased and punctuation is removed; a blend of sequence
  similarity, token overlap and Jaccard decides matched / uncertain /
  unmatched.
- PO selection: weighted score over PO reference, supplier, project/location
  and material overlap. The reference uses letters and digits only, so
  `PO-4500123` and `po 4500123` match.
- Quantities: converted to the PO unit when both units share a family
  (`kg`/`g`/`tonne`, `m3`/`litre`, `m`/`cm`/`mm`). Short, over, missing or
  incompatible quantities are flagged with a message.
- PO lines with a remaining quantity that are not in the delivery are listed
  as information only (`requiresReview: false`).
- A delivery is `matched` at score ≥ 0.70, `uncertain` at ≥ 0.40, otherwise
  `unmatched`.
- Any discrepancy with `requiresReview` (quantity mismatch, unmatched item,
  missing quantity or unit, supplier/project mismatch, uncertain OCR field,
  missing DO number or materials, unknown PO reference) sets
  `requiresReview: true`.

## Setup

Requires Python 3.11 or newer.

```sh
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt

# Optional: PostgreSQL. Without DATABASE_URL, a local SQLite file is used.
export DATABASE_URL="postgresql+psycopg://USER:PASSWORD@localhost:5432/delivery_scanner"
export STORAGE_DIR="./storage"   # optional, default is backend/storage

.venv/bin/python -m app.seed
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Open `http://localhost:8000/dashboard/`. The tables are created at startup.
For production PostgreSQL, create the database first, for example:

```sh
createdb delivery_scanner
```

### Phone connection

Start uvicorn with `--host 0.0.0.0`. The phone and the computer must be on the
same Wi-Fi. Open **Server settings** on the review page in the app and enter
the computer's LAN address, for example `http://192.168.1.20:8000`. The
Android emulator uses the default `http://10.0.2.2:8000`.

## Tests

```sh
cd backend
.venv/bin/python -m pytest -q
```

Last local result: **27 passed** (matching and API), stable and independent of
a running PostgreSQL server because the tests use a temporary SQLite database.

A live server check was also run with uvicorn and HTTP calls: health,
dashboard, root redirect, seeded POs, clean verify, clean confirm with an
uploaded image, document download, flagged confirm rejected with 409, flagged
confirm with acknowledgement, reviewer approve, PO quantity updates and the
delivery list. All behaved as expected.

## Seed data

`python -m app.seed` adds:

- Suppliers: ABC Building Materials Pte Ltd, Delta Hardware Pte Ltd, Sin Heng
  Steel Supplies Pte Ltd.
- Projects: Marina Bay Site, Tuas Yard.
- PO-4500123 (ABC · Marina Bay): 20 bags CEMENT OPC 50KG, 5 tonne STEEL REBAR
  10MM, 15 length PVC PIPE 20MM X 4M.
- PO-4500199 (ABC · Marina Bay): 40 m3 READY-MIX CONCRETE GRADE 30, 200 bags
  CEMENT OPC 50KG.
- PO-4500201 (Delta · Tuas): 50 m3 SAND, 100 bags CEMENT OPC 50KG.

## Limits and gaps

- **Dashboard is not React:** the repository had no React web app. The
  dashboard is one static page served by FastAPI. It has no login or role
  check.
- **No login or roles:** the API and dashboard are open on the local network.
  Do not expose this server to the internet without authentication, HTTPS and
  access control.
- **No PO management UI:** POs and suppliers are loaded by the seed script or
  direct database inserts. There is no create/edit PO screen.
- **No file upload from the dashboard:** employees upload the original
  document from the app.
- **SQLite vs PostgreSQL:** automated tests run on SQLite. PostgreSQL uses the
  same SQLAlchemy models, but a real PostgreSQL run was not available in this
  workspace.
- **Matching limits:** descriptions, codes and specifications are compared
  with text similarity and explicit aliases. Unusual abbreviations, other
  languages, handwritten notes or a PO with a very different description may
  be flagged as uncertain. In that case the employee must correct the data or
  acknowledge the flags.
- **Partial deliveries:** a delivered quantity that is less or more than the
  remaining PO quantity is always a review flag, even when a partial delivery
  is valid.
- **Concurrent review actions:** approving the same flagged delivery from two
  dashboards at the same time is not guarded with a row lock.
