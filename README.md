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
| OCR accuracy pass | Manual scan button, burst capture, native page straightening, layout and table reconstruction, two-photo fusion, server AI check (Claude or Gemini) and an evaluation set; native build and phone test not run here |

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

## OCR pipeline and accuracy

Capture starts only when the employee taps the scan button, which is enabled
while the document boundary is locked. A scan has two stages, so the
employee only holds the phone still for about a second.

**Quick check** (the phone is held on the page):

1. takes one photo and straightens it natively (crop, de-skew, contrast).
   Only if it is blurry or no page was found is a second photo taken; if
   both are blurry the app says "Image is blurry";
2. runs ML Kit on the straightened page;
3. rebuilds rows, label/value pairs and table columns from the line
   positions, then parses the delivery order fields;
4. looks the DO number up on the backend
   (`GET /api/deliveries/lookup?doNumber=...&supplier=...`). DO numbers are
   compared without case, spaces or punctuation; the supplier separates two
   suppliers that reuse a number.

The result is drawn as an AR label on the page's top edge, which follows the
page as it moves: **PROCESSED** (green), **NEEDS REVIEW** (amber, saved but
flagged for the office), **REJECTED** (red), **UNPROCESSED** (orange), **DO
NUMBER UNCLEAR** or **CAN'T CHECK - OFFLINE** (grey). The label clears when
the page leaves the view. For unprocessed, unclear and offline results a
small card (not a blocking dialog) asks **Process** or **Not now**.

**Processing** (only after Process; the phone can be lowered):

5. sends the photo already taken to the backend (`POST /api/ocr/extract`),
   where an AI model checks and fills the result. `OCR_LLM_PROVIDER` in
   `backend/.env` picks Claude (`claude`, Claude Opus 5.5) or Gemini
   (`gemini`, the default when the setting is missing). Values the AI reads that are not in the OCR
   text, and values where the phone and the AI disagree, are flagged for
   review. If the server is offline, the phone's result is used and the
   review page says so;
6. opens the review page. Confirming a DO that another scan already saved is
   refused (`409`, code `duplicate_do`), so "Process anyway" on an unclear DO
   number cannot create a duplicate.

**Privacy:** step 5 sends the delivery order image and its text to the
chosen AI provider: Anthropic's Claude API (`OCR_LLM_PROVIDER=claude`) or
Google's Gemini API (`gemini`). Set `OCR_LLM_ENABLED=false` in
`backend/.env` to keep everything on the phone and your server.

The evaluation set is in [`tools/ocr-eval/`](tools/ocr-eval/):
`python tools/ocr-eval/generate_samples.py` renders 12 fictional sample DOs
(PNG for printing and scanning, plus truth and line-layout JSON).

- `cd mobile && npx jest ocrAccuracy` scores the on-device layout and parser
  steps. It uses the rendered text and positions, so camera and ML Kit
  errors are not included.
- `cd backend && pytest -m llm tests/test_ocr_extract_eval.py -s` scores the
  AI step and calls the real API.
- To score real phone scans, use **Export scan** on the review page (dev
  builds only), `adb pull` the folder into
  `mobile/__tests__/fixtures/ocr/device/<name>/`, and add a `truth.json`.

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
