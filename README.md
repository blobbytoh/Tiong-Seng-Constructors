# Tiong Seng Constructors — AR Delivery Order Scanning System

The repository started empty. The first deliverable is Phase 1 of the mobile
application: a continuous camera interface that keeps the preview live and
streams frames to background image analysis.

## Current status

| Area | Status |
| --- | --- |
| React Native mobile app — Phase 1 camera stream | Implemented in [`mobile/`](mobile/) |
| React Native mobile app — Phases 2 to 7 | Not started |
| FastAPI backend and PostgreSQL | Not present in this repository |
| React web dashboard | Not present in this repository |

The original brief asked to reuse existing apps, APIs, auth and models, but
none exist in the repository. The mobile app is therefore a new bare React
Native project, and no backend or web code was invented for Phase 1.

## Run the Phase 1 app

See [`mobile/README.md`](mobile/README.md) for setup, checks and an on-device
test checklist.

```sh
cd mobile
npm install
npm start
# In a second terminal, with a phone or emulator ready:
npm run android
# or
npm run ios
```

Phase 1 stops at camera streaming. Document detection, tracking, AR overlay,
OCR, PO matching and delivery confirmation are intentionally not included until
the camera phase is tested on real phones.
