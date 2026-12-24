# Delivery Scanner — Mobile (Phase 1)

React Native app for the AR Delivery Order Scanning System. This repository
currently contains **Phase 1 only: the continuous camera interface**. Document
detection, tracking, the AR boundary, OCR, PO matching and delivery confirmation
are not implemented yet.

## What Phase 1 does

- Requests camera permission and opens the rear camera.
- Keeps one camera session and preview mounted for the whole scanning session.
- Streams YUV frames through a VisionCamera v5 `FrameOutput`.
- Processes frames on a separate worklet runtime with an `AsyncRunner`, so the
  preview and UI thread never wait for image analysis.
- Samples a small grid from the Y (luma) plane as a real stream-health signal.
  This is the hook for the Phase 2 OpenCV detector, not document detection.
- Shows live diagnostics: stream state, actual frame size, processed frames per
  second, processing time, dropped/skipped frames and a brightness/contrast
  sample.
- Pauses the camera when the app goes to the background or the employee taps
  **Pause stream**, then resumes without remounting the camera.

## Files

| Path | Purpose |
| --- | --- |
| `App.tsx` | Provider and app entry. |
| `src/screens/ScannerScreen.tsx` | Session lifecycle, permissions, app state and pause intent. |
| `src/camera/ContinuousScannerCamera.tsx` | Camera preview component only. Never unmounted per frame. |
| `src/camera/useContinuousFrameStream.ts` | VisionCamera output, AsyncRunner hand-off, frame disposal and throttled telemetry. |
| `src/camera/frameAnalysis.ts` | Worklet-side Y-plane sampling. Phase 2 replaces this with OpenCV detection. |
| `src/camera/streamMetrics.ts` | Pure counters and snapshot logic for diagnostics. |
| `src/camera/scannerStatus.ts` | Pure mapping from camera/stream state to the status message. |
| `src/camera/config.ts` | Target resolution, frame rate, pixel format and sampling settings. |
| `src/components/ScannerHud.tsx` | Status card, live metrics and pause/resume button. |
| `src/components/ScannerGate.tsx` | Permission and missing-camera screens. |
| `__tests__/` | Unit tests for sampling, metrics and status mapping, plus an app smoke test. |

## Run on a phone

Native dependencies are installed, but this workspace has no Android SDK or
Xcode. A native build and on-device camera test were **not** run here.

Prerequisites: Node 22.11 or newer, plus the React Native environment for
Android and/or iOS. Use a physical phone; simulators usually have no usable
rear camera.

```sh
cd mobile
npm install

# Terminal 1: Metro
npm start

# Terminal 2: Android or iOS
npm run android
npm run ios
```

The iOS project uses CocoaPods. On macOS, install the pods once before the
first iOS build, and again after changing native dependencies:

```sh
cd ios
bundle install
bundle exec pod install
cd ..
npm run ios
```

No microphone permission is requested because Phase 1 does not record audio.

## Checks

```sh
cd mobile
npm run typecheck
npm run lint
npm test
```

## What to check on the phone

1. The first launch asks for camera access. Denying it shows an **Open
   settings** button. Granting it opens the rear camera preview.
2. After one or two seconds, the status changes from **Starting camera** to
   **Waiting for frames** and then **Streaming**.
3. The **Live stream** panel shows a frame size near 720 × 1280 (the device may
   negotiate a close match), a processed rate near 30 fps, a processing time of
   a few milliseconds, and a growing **Frames processed** count.
4. **Frame sample** shows a Y value and contrast value. If the device does not
   deliver a readable Y plane, the panel says so while the preview still runs.
5. Point at bright and dark scenes: the Y value changes, which confirms that
   real camera pixels are being processed.
6. Move the phone continuously: the preview stays open and **Dropped / skipped**
   should stay low.
7. Tap **Pause stream**: the preview and counters stop and the status reads
   **Stream paused**. Tap **Resume stream** to continue.
8. Send the app to the background and back: it pauses and resumes without
   restarting the JS app.

## Design decisions and limits

- **VisionCamera 5.2.5** uses Frame Outputs with Nitro Modules and
  `react-native-worklets`. It requires the New Architecture, which is enabled
  in this project.
- **YUV** is requested instead of RGB because it is cheaper to stream and gives
  CPU access to the Y plane for later OpenCV work.
- **Backpressure:** `dropFramesWhileBusy` is `true`, and a frame is dropped
  immediately if the AsyncRunner is still busy. A frame is always disposed in
  `finally`; an undisposed frame would stall the camera pipeline.
- **Throttled UI updates:** frame results arrive on the React Native runtime,
  update refs, and only publish state at most every 250 ms. A timer marks the
  stream **stalled** if no frame arrives for 1.2 seconds.
- **No document logic:** the HUD says that document detection starts in
  Phase 2. There is no boundary, tracking, OCR, backend, database or web
  dashboard code yet.
- **Not implemented:** Google ML Kit, OpenCV native module, Skia overlay,
  optical flow, homography, Kalman filter, PO matching and the React web
  dashboard. They belong to later phases.
- **Not verified:** building for Android/iOS, real frame throughput and thermal
  behaviour. The checks here cover TypeScript, lint, Jest, and the Metro bundle.
