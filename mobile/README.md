# Delivery Scanner — Mobile (Phases 1–3)

React Native app for the AR Delivery Order Scanning System. This repository
contains Phase 1 (continuous camera), Phase 2 (OpenCV document detection and
automatic boundary) and Phase 3 (continuous tracking). Skia/AR polish, OCR,
PO matching, the backend and the web dashboard are not started.

## What the app does

- Requests camera permission and keeps one rear-camera preview mounted for the
  whole session.
- Streams YUV frames through a VisionCamera v5 `FrameOutput` on its own
  worklet thread, so the preview and UI thread do not wait for analysis.
- Samples a 32 × 32 grid from the Y plane as a cheap stream-health signal.
- Calls the local Nitro module **`@tiongseng/document-tracker`** at most 14
  times per second with the Y-plane `ArrayBuffer` (no JS copy).
- **Phase 2 — detection:** grayscale Y plane → Gaussian blur → brightness-
  adaptive Canny → morphology close → contours → polygon approximation →
  convex quad → clockwise corners, confidence, rotation, aspect ratio and
  perspective skew. The boundary appears automatically; there is no capture
  button.
- **Phase 3 — tracking:** Lucas-Kanade optical flow with a forward-backward
  check → RANSAC homography on tracked inliers → updated corners; periodic
  re-detection (about every 900 ms) corrects drift; features are refilled or
  reinitialised inside the new quad.
- **JS smoothing and state:** corners are normalized in camera space, aligned
  for cyclic order changes, smoothed with a per-corner constant-velocity
  Kalman filter, and managed by `SEARCHING`, `TRACKING`, `REACQUIRING` and
  `LOST`. A short grace period keeps the overlay visible while confidence
  recovers, so the boundary does not flicker.
- **HUD:** stream status, tracking status, tracking FPS, confidence, method,
  orientation, aspect/skew and a pause/resume control. Pausing or leaving the
  foreground stops frames and clears the overlay without unmounting the camera.

## Native module

The module lives in [`modules/document-tracker`](modules/document-tracker) and
uses Nitro Modules so the synchronous OpenCV call can run inside the
VisionCamera worklet.

| Platform | Implementation | OpenCV |
| --- | --- | --- |
| Android | Kotlin `HybridDocumentTracker` | `org.opencv:opencv:4.13.0` (Maven), `OpenCVLoader.initLocal()` |
| iOS | C++ `HybridDocumentTracker` | `OpenCV-Dynamic-Framework ~> 4.10` (CocoaPods) |

The native side does detection, optical flow, homography, periodic
re-detection and feature refill. The JS side does camera-point conversion,
preview mapping, Kalman smoothing, the state machine and the HUD/overlay.
Both native implementations mirror the same constants; the interface is
[`DocumentTracker.nitro.ts`](modules/document-tracker/src/specs/DocumentTracker.nitro.ts).
If the spec changes, regenerate bindings from that folder with
`../../node_modules/.bin/nitrogen`.

## Files

| Path | Purpose |
| --- | --- |
| `App.tsx` | Provider and app entry. |
| `src/screens/ScannerScreen.tsx` | Session lifecycle, permissions, app state, camera ref, tracking hook and pause intent. |
| `src/camera/ContinuousScannerCamera.tsx` | Camera preview component only. Never unmounted per frame. |
| `src/camera/useContinuousFrameStream.ts` | VisionCamera output, throttled native tracker call, frame disposal and telemetry. |
| `src/camera/frameAnalysis.ts` | Cheap Y-plane health sampling; OpenCV runs in the native module. |
| `src/camera/streamMetrics.ts` | Pure counters and snapshot logic for stream diagnostics. |
| `src/camera/scannerStatus.ts` | Pure mapping from camera/stream state to a status message. |
| `src/camera/config.ts` | Target resolution, frame rate, pixel format and sampling settings. |
| `src/document/config.ts` | Tracking FPS, confidence thresholds, grace period, timeout and Kalman settings. |
| `src/document/nativeTracker.ts` | Creates the Nitro `DocumentTracker`; reports a clear error if native linking is missing. |
| `src/document/frameObservation.ts` | Worklet helpers: Y-plane view and normalized camera-space corner conversion. |
| `src/document/trackingStateMachine.ts` | Pure `SEARCHING` / `TRACKING` / `REACQUIRING` / `LOST` transitions. |
| `src/document/kalman.ts` | Per-corner constant-velocity Kalman filter. |
| `src/document/quadGeometry.ts` | Quad validation, cyclic alignment and corner-shift checks. |
| `src/document/previewMapping.ts` | Normalized camera corners → preview view pixels through `CameraRef`. |
| `src/document/trackingStatus.ts` | Pure mapping from tracking state to HUD text and tone. |
| `src/document/useDocumentTracking.ts` | State machine, smoothing, grace-period timer and UI snapshot. |
| `src/components/DocumentBoundaryOverlay.tsx` | Four line views and four corner markers for the boundary (no Skia yet). |
| `src/components/ScannerHud.tsx` | Stream/tracking status cards, metrics, and pause/resume button. |
| `src/components/ScannerGate.tsx` | Permission and missing-camera screens. |
| `modules/document-tracker/` | Local Nitro module: spec, generated bindings, Android Kotlin tracker, iOS C++ tracker, podspec and Gradle files. |
| `__tests__/` | Unit tests for geometry, Kalman, state machine, observation conversion, mapping, status, stream metrics and an app smoke test. |

## Run on a phone

This workspace has no Android SDK/NDK, Java, Xcode or Clang, so the native
Android/iOS builds and camera tests were **not** run here. Prerequisites:
Node 22.11 or newer, plus the React Native environment for Android and/or iOS.
Use a physical phone; simulators usually have no usable rear camera.

```sh
cd mobile
npm install

# Terminal 1: Metro
npm start

# Terminal 2: Android or iOS
npm run android
npm run ios
```

`npm install` links the local module as a symlink and
`npx react-native config` detects it for both platforms. For iOS on macOS, run
CocoaPods once before the first build and after native dependency changes:

```sh
cd ios
bundle install
bundle exec pod install
cd ..
npm run ios
```

The first native build downloads OpenCV for the selected platform. No
microphone permission is requested.

## Checks

```sh
cd mobile
npm run typecheck
npm run lint
npm test
# Optional JS bundle check
npx react-native bundle --platform android --dev false \
  --entry-file index.js --bundle-output /tmp/tiong-bundle.js \
  --assets-dest /tmp/tiong-assets
```

## What to check on the phone

1. **Phase 1:** permission gate works; the status reaches **Streaming**; frame
   size is near 720 × 1280; **Frames processed** grows; **Frame sample** shows
   Y and contrast values; pausing, resuming and background/foreground do not
   remount the camera.
2. **Phase 2:** point at a delivery order on a contrasting surface, filling
   most of the frame. A green boundary appears automatically, close to the
   paper edges, without pressing a button. Rotating the phone updates the
   orientation value. There is no separate capture button.
3. **Tracking:** move the phone gently. The boundary follows the page; the HUD
   **Method** should show **Optical flow** most of the time and **Detection**
   on the periodic re-check. **Confidence**, **Orientation** and
   **Aspect / skew** update about ten times per second. The preview remains
   smooth.
4. **Recovery:** blur or partly cover the page. The status enters
   **Reacquiring document** and the orange boundary remains briefly; after the
   grace period it enters **Document lost** and the boundary disappears, then
   returns to **Searching for document**. Uncover the page to lock again.
5. **Pause/background:** the boundary and status reset; returning starts a
   fresh search.
6. **Missing native module:** a JS-only reload without a native rebuild shows
   **Document tracker unavailable** in the HUD instead of crashing.

## Design decisions and limits

- **VisionCamera 5.2.5 Worklets + Nitro:** the Y-plane buffer goes straight to
  the synchronous native call in the frame output worklet; the JS runtime
  does not block the preview or UI. The worklet does not use a nested
  `AsyncRunner`, because React callbacks passed with `scheduleOnRN` are not
  callable across a second worklet runtime.
- **Normalized camera coordinates:** VisionCamera camera points are opaque.
  Corners are normalized using camera-space frame bounds, smoothed in 0..1
  space, then converted back for `convertCameraPointToViewPoint`.
- **Phase 2/3 boundary is plain React Native views:** four rotated line views
  and corner dots. Skia and AR styling are left for Phase 4.
- **Thresholds are a starting point:** detection area 10–96%, quad fill ≥ 0.70,
  native minimum confidence 0.45; JS lock 0.55, stay ≥ 0.35, recover ≥ 0.45,
  grace 700 ms. These may need tuning on real phones and lighting.
- **Not compiled or device-tested here:** Android/iOS native builds, OpenCV
  loading, actual detection/tracking quality, preview alignment and thermal
  behaviour remain unverified. The checks here cover TypeScript, lint, Jest
  unit tests and the Metro bundle.
- **Not implemented:** Skia/AR overlay polish, OCR, invoice parsing, backend,
  PostgreSQL, PO matching, delivery confirmation, offline sync and the React
  web dashboard. They belong to later phases.
