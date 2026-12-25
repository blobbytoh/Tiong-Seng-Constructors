# Tiong Seng Constructors — AR Delivery Order Scanning System

The mobile application is built phase by phase. Phases 1 to 7 are in this
repository:

- [`mobile/`](mobile/): React Native app — continuous camera, OpenCV document
  detection, tracking, Skia AR overlay, on-device OCR, a review page and the
  delivery confirmation flow.
- [`backend/`](backend/): FastAPI service with PostgreSQL (SQLite fallback),
  PO matching, delivery confirmation, document storage and a web dashboard.

## Current status

| Area | Status |
| --- | --- |
| Phase 1 — continuous camera stream | Implemented in [`mobile/`](mobile/) |
| Phase 2 — OpenCV document detection and boundary | Implemented; checked with a synthetic OpenCV harness; phone test not run here |
| Phase 3 — optical-flow tracking, homography, Kalman, re-detection | Implemented; native build and phone test not run here |
| Phase 4 — Skia AR overlay and scanning feedback | Implemented; native build and phone test not run here |
| Phase 5 — on-device OCR, parsing and local storage | Implemented; native build and phone test not run here |
| Phase 6 — FastAPI backend integration and PO matching | Implemented in [`backend/`](backend/); Python tests and a live HTTP check pass |
| Phase 7 — delivery confirmation workflow and dashboard | Implemented in `mobile/` and `backend/`; Python tests pass; phone test not run here |
| Scanner UI revision | Bottom processing drawer, always-visible top FPS and confidence, and a review page after OCR are implemented |

The original brief asked to reuse an existing FastAPI backend, PostgreSQL
database and React web dashboard, but none existed in the repository. The
backend and a lightweight dashboard are new code in this repository. The
dashboard is served by FastAPI as a single static page, not as a React app.
No other backend or web code was invented.

## Phase 6 and 7 objectives

**Phase 6 — Backend integration and PO matching.** Validate the extracted
delivery order against company records: send the OCR result to FastAPI, match
it to the right PO with supplier name variations, abbreviations and unit
conversions, identify the project, compare descriptions, codes,
specifications and expected versus delivered quantities, list missing
information and discrepancies, flag uncertain matches for manual review, and
never auto-approve. See [`backend/README.md`](backend/README.md) for the
review checklist and gaps found during the review pass.

**Phase 7 — Delivery confirmation workflow.** Show the extracted and verified
data in the app, let the employee correct OCR values, show the PO match and
discrepancies, submit the confirmed delivery, store the original document,
extracted data and verification result, update the delivery and PO statuses,
flag discrepancies for further review, and expose the records in the web
dashboard.

## Run the system

See [`mobile/README.md`](mobile/README.md) for the app and
[`backend/README.md`](backend/README.md) for the API, database and dashboard.

```sh
# 1. Backend (FastAPI). Use PostgreSQL with DATABASE_URL, or the local SQLite
#    fallback for a quick start.
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m app.seed
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
# Dashboard: http://localhost:8000/dashboard/

# 2. Mobile app
cd mobile
npm install
npm start
# In a second terminal, with a phone or emulator ready:
npm run android
# or
npm run ios
```

On a physical phone, open **Server settings** on the review page and enter
the computer's Wi-Fi address, for example `http://192.168.1.20:8000`.
