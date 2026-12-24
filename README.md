# Tiong Seng Constructors — AR Delivery Order Scanning System

The mobile application is being built phase by phase. Phases 1 to 3 are in
[`mobile/`](mobile/): a continuous camera preview, OpenCV document detection
with an automatic boundary, and continuous document tracking.

## Current status

| Area | Status |
| --- | --- |
| Phase 1 — continuous camera stream | Implemented in [`mobile/`](mobile/) |
| Phase 2 — OpenCV document detection and boundary | Implemented; native build and phone test not run here |
| Phase 3 — optical-flow tracking, homography, Kalman, re-detection | Implemented; native build and phone test not run here |
| Phase 4 — Skia AR overlay, OCR and later work | Not started |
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

The code stops after Phase 3. Skia/AR overlay polish, OCR, backend, PO
matching, delivery confirmation and the web dashboard are not included.
