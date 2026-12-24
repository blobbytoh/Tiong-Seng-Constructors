# Tiong Seng Constructors — AR Delivery Order Scanning System

The mobile application is built phase by phase. Phases 1 to 5 are in
[`mobile/`](mobile/): a continuous camera preview, OpenCV document detection
with an automatic boundary, continuous document tracking, a Skia AR overlay,
and on-device OCR with structured delivery order data.

## Current status

| Area | Status |
| --- | --- |
| Phase 1 — continuous camera stream | Implemented in [`mobile/`](mobile/) |
| Phase 2 — OpenCV document detection and boundary | Implemented; accuracy improved and checked with a synthetic OpenCV harness; phone test not run here |
| Phase 3 — optical-flow tracking, homography, Kalman, re-detection | Implemented; native build and phone test not run here |
| Phase 4 — Skia AR overlay and scanning feedback | Implemented; native build and phone test not run here |
| Phase 5 — on-device OCR, parsing and local storage | Implemented; native build and phone test not run here |
| Phase 6+ — PO matching, backend, dashboard, delivery confirmation | Not started |
| FastAPI backend and PostgreSQL | Not present in this repository |
| React web dashboard | Not present in this repository |

The original brief asked to reuse existing apps, APIs, auth and models, but
none exist in the repository. The mobile app is a bare React Native project.
No backend or web code was invented.

## Run the mobile app

See [`mobile/README.md`](mobile/README.md) for setup, native dependency
steps, checks and an on-device test checklist.

```sh
cd mobile
npm install
npm start
# In a second terminal, with a phone or emulator ready:
npm run android
# or
npm run ios
```

The code stops after Phase 5. PO matching, the backend, delivery confirmation,
offline sync and the web dashboard are not included.
