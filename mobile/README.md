# Delivery Scanner — Mobile (Phases 1–7)

React Native app for the AR Delivery Order Scanning System. This folder
contains Phase 1 (continuous camera), Phase 2 (OpenCV document detection and
automatic boundary), Phase 3 (continuous tracking), Phase 4 (Skia AR overlay),
Phase 5 (on-device OCR and structured extraction), Phase 6 (backend PO
verification calls) and Phase 7 (review, correction, PO match display and
delivery confirmation). The FastAPI backend and dashboard are in
[`../backend`](../backend/README.md).

## What the app does

- Requests camera permission and keeps one rear-camera preview mounted for the
  whole session.
- Streams YUV frames through a VisionCamera v5 `FrameOutput` on its own
  worklet thread, so the preview and UI thread do not wait for analysis.
- Samples a 32 × 32 grid from the Y plane as a cheap stream-health signal.
- Calls the local Nitro module **`@tiongseng/document-tracker`** at most 14
  times per second with the Y-plane `ArrayBuffer` (no JS copy).
- **Phase 2 — detection:** grayscale Y plane → downscale (1024 px max side) →
  blur and CLAHE → two adaptive Canny passes plus a soft-edge pass for faint
  borders → candidate masks (closed edges, Otsu bright/dark on a 21 × 21 blur,
  adaptive threshold) → contours (top 8 per mask) → multi-epsilon polygon
  approximation → ordered convex quad → scoring on quad fill, area, edge
  support, median inside/outside contrast, corner angles and aspect ratio →
  least-squares line-fit corner refinement. The boundary appears
  automatically; there is no capture button.
- **Phase 3 — tracking:** Lucas-Kanade optical flow with a forward-backward
  check → RANSAC homography on tracked inliers → updated corners; periodic
  re-detection (about every 900 ms) corrects drift; features are refilled or
  reinitialised inside the new quad.
- **JS smoothing and state:** corners are normalized in camera space, aligned
  for cyclic order changes, smoothed with a per-corner constant-velocity
  Kalman filter, and managed by `SEARCHING`, `TRACKING`, `REACQUIRING` and
  `LOST`. A short grace period keeps the overlay visible while confidence
  recovers, so the boundary does not flicker.
- **Phase 4 — AR overlay:** a Skia canvas fills the whole preview. It dims the
  area outside the page (even-odd mask), draws a glow and boundary line,
  corner brackets, a guide frame and an animated scan band. The path is built
  from the smoothed, preview-mapped corners on each UI snapshot, so it stays
  attached to the physical page. Colours and HUD text show searching (blue),
  tracking (green), reacquiring (amber), lost (red) and OCR active (cyan).
  The camera preview and overlay stay mounted while OCR runs.
- **Phase 5 — OCR:** when tracking is `TRACKING`, confidence is at least 0.7
  and the pose is stable for 1.2 s, the app captures one still JPEG from the
  same mounted camera session (`usePhotoOutput`, 16:9 FHD). The photo is
  passed to ML Kit on-device text recognition (Latin script) off the UI
  thread. Manual buttons allow **Read document now**, **Try OCR again** and
  **Scan next document**. The parser reads raw OCR lines/blocks without fixed
  templates and fills a structured JSON record: DO number, supplier, delivery
  date, PO reference, project/location, material rows (description, codes or
  specification, quantity, unit), remarks, receiving acknowledgements and
  other text. Missing values stay empty; text is not invented.
- **Local storage:** for each scan, the app saves the original JPEG,
  `ocr-raw.json`, `extracted.json`, `verification.json` and
  `confirmation.json` under `DocumentDir/delivery-scans/<scanId>/`. Nothing is
  uploaded until the employee confirms the delivery; then the corrected data
  and original image go to the configured backend.
- **Phase 6/7 — review page:** when OCR finishes, the app opens the **Check
  delivery** page. It shows the original photo, the PO verification result
  (matched PO, supplier, project, match score), the discrepancy and missing
  information lists, and editable fields for DO number, supplier, delivery
  date, PO reference, project/location, remarks and receiving
  acknowledgement. Material lines are editable too; the employee can add or
  remove items. After an edit, the page asks for a **Re-check PO match**.
  **Confirm delivery** re-checks the edited data, requires the flag
  acknowledgement when a PO match is uncertain or has discrepancies, sends
  the corrected data and the original photo to the backend, and shows the
  saved record status (`confirmed` or `flagged`). A **Server settings** row
  lets the employee change the backend address; the address is saved in
  `DocumentDir/scanner-settings.json`.
- **HUD:** one combined status message at the top, a live strip with stream
  FPS and document confidence that is always visible, and OCR feedback only
  while it is relevant. The frame-processing details (frame size, latency,
  processed/dropped counts, sample, target, tracking method, orientation,
  aspect/skew, tracking FPS, pause/resume) are in a bottom drawer. The drawer
  starts closed; tap its header to open or close it. Pausing or leaving the
  foreground stops frames and clears the overlay without unmounting the
  camera. The review page pauses the stream and restarts it for the next
  scan.

## Native module and dependencies

The tracker module lives in
[`modules/document-tracker`](modules/document-tracker) and uses Nitro Modules
so the synchronous OpenCV call can run inside the VisionCamera worklet.

| Platform | Implementation | OpenCV |
| --- | --- | --- |
| Android | Kotlin `HybridDocumentTracker` | `org.opencv:opencv:4.13.0` (Maven), `OpenCVLoader.initLocal()` |
| iOS | C++ `HybridDocumentTracker` | `OpenCV-Dynamic-Framework ~> 4.10` (CocoaPods) |

The native side does detection, optical flow, homography, periodic
re-detection and feature refill. The JS side does camera-point conversion,
preview mapping, Kalman smoothing, the state machine, the overlay and OCR.
Both native implementations mirror the same constants; the interface is
[`DocumentTracker.nitro.ts`](modules/document-tracker/src/specs/DocumentTracker.nitro.ts).
If the spec changes, regenerate bindings from that folder with
`../../node_modules/.bin/nitrogen`.

Added for Phases 4–5:

- `@shopify/react-native-skia` (overlay) with `react-native-reanimated` and
  `react-native-worklets`.
- `react-native-vision-camera-mlkit` (on-device ML Kit text recognition) and
  `react-native-blob-util` (file storage).
- ML Kit is configured selectively to keep the app smaller:
  - Android: `react-native-vision-camera-mlkit` block in
    [`android/build.gradle`](android/build.gradle) with
    `textRecognition: true`, barcode off, and only the Latin script.
  - iOS: `$VisionCameraMLKit` hash in [`ios/Podfile`](ios/Podfile) with the
    same choices.

These are native dependencies, so a JS reload is not enough: rebuild the app
after `npm install`, and run `pod install` on iOS.

## Files

| Path | Purpose |
| --- | --- |
| `App.tsx` | Provider and app entry. |
| `src/screens/ScannerScreen.tsx` | Session lifecycle, permissions, app state, camera ref, photo output, tracking hook, OCR hook and pause intent. |
| `src/camera/ContinuousScannerCamera.tsx` | Camera preview component with frame and photo outputs. Never unmounted per frame. |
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
| `src/components/DocumentBoundaryOverlay.tsx` | Skia canvas: dim mask, glow, boundary, corner brackets, guide frame and scan band. |
| `src/components/overlayGeometry.ts` | Pure overlay path, corner-bracket and palette helpers. |
| `src/components/OcrPanel.tsx` | OCR phase, status, extracted summary, warnings and manual actions. |
| `src/components/ProcessingDrawer.tsx` | Collapsed-by-default bottom drawer with the frame-processing details. |
| `src/components/ScannerHud.tsx` | Top status and live FPS/confidence strip, OCR feedback and the processing drawer. |
| `src/screens/DeliveryReviewScreen.tsx` | Review and confirmation page with the photo, PO check, flags, editable fields and materials. |
| `src/api/config.ts` | Default backend address, URL normalisation and validation. |
| `src/api/client.ts` | `verifyDelivery` and `confirmDelivery` HTTP calls with clear errors. |
| `src/api/types.ts` | Verification and delivery response types. |
| `src/api/serverSettings.ts` | Loads and saves the backend address on the phone. |
| `src/review/reviewDraft.ts` | Pure helpers: draft creation, validation, corrections, rebuilt extracted document. |
| `src/review/useDeliveryReview.ts` | Review state, PO verification, re-check, confirmation and local result files. |
| `src/components/ScannerGate.tsx` | Permission and missing-camera screens. |
| `src/ocr/types.ts` | Structured delivery order, raw OCR and scan record types. |
| `src/ocr/config.ts` | Auto-capture stability time, confidence, language, JPEG quality and storage folder. |
| `src/ocr/ocrEngine.ts` | Lazy-loaded ML Kit static-image text recognition wrapper. |
| `src/ocr/parseDeliveryOrder.ts` | Layout-independent heuristic parser from OCR lines to structured JSON. |
| `src/ocr/scanStorage.ts` | Saves original image, raw OCR JSON and extracted JSON with blob-util. |
| `src/ocr/ocrStatus.ts` | Pure OCR phase labels and summaries. |
| `src/ocr/useDocumentOcr.ts` | Auto/manual capture, storage, OCR call, parsing, errors and reset. |
| `modules/document-tracker/` | Local Nitro module: spec, generated bindings, Android Kotlin tracker, iOS C++ tracker, podspec and Gradle files. |
| `__tests__/` | Unit tests for geometry, Kalman, state machine, observation conversion, mapping, status, stream metrics, overlay geometry, OCR status, delivery order parsing and an app smoke test. |

## Run on a phone

This workspace has no Android SDK/NDK, Java, Xcode, Clang or OpenCV headers,
so the native Android/iOS builds, Skia rendering, ML Kit calls and camera
tests were **not** run here. Prerequisites: Node 22.11 or newer, plus the
React Native environment for Android and/or iOS. Use a physical phone;
simulators usually have no usable rear camera.

Start the backend first (see [`../backend/README.md`](../backend/README.md))
so the review page can check POs and confirm deliveries. The default address
is `http://10.0.2.2:8000` (Android emulator). On a physical phone, open
**Server settings** on the review page and enter the computer's Wi-Fi address,
for example `http://192.168.1.20:8000`. The phone and computer must be on the
same network.

```sh
cd mobile
npm install

# Terminal 1: Metro
npm start

# Terminal 2: Android or iOS (first build after native changes)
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

The first native build downloads OpenCV and ML Kit for the selected platform.
No microphone permission is requested. Android may need a clean rebuild
(`cd android && ./gradlew clean`) after the new native dependencies.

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

Last local result: typecheck, lint, 15 Jest suites (89 tests) and the Android
and iOS Metro bundles all passed. The backend pytest suite passed 27 tests.

## What to check on the phone

1. **Phase 1:** permission gate works; the status reaches **Streaming**; frame
   size is near 720 × 1280; **Frames processed** grows; **Frame sample** shows
   Y and contrast values; pausing, resuming and background/foreground do not
   remount the camera.
2. **Phase 2:** point at a delivery order on a contrasting surface, filling
   most of the frame. A boundary appears automatically, close to the paper
   edges, without pressing a button. Rotating the phone updates the
   orientation value. Also try a white sheet on a light desk and a dark page
   on a light desk.
3. **Tracking:** move the phone gently. The boundary follows the page; the HUD
   **Method** should show **Optical flow** most of the time and **Detection**
   on the periodic re-check. **Confidence**, **Orientation** and
   **Aspect / skew** update about ten times per second. The preview remains
   smooth.
4. **Phase 4 and HUD:** the outside of the page is dimmed; the boundary has a
   glow and corner brackets; a scan band moves inside the page while the
   document is being read. Colours and text change for searching, tracking,
   reacquiring, lost and OCR active. The top strip shows stream FPS and
   confidence at all times. The bottom **Frame processing** drawer starts
   closed; tap the header to open and close it. The overlay stays aligned
   while the phone moves and does not flicker when confidence dips briefly.
5. **Phase 5:** hold a delivery order steady under good light. After about
   1.2 s of stable tracking the HUD shows **Capturing** then **Reading text**,
   then the app opens **Check delivery** with the extracted data. On a debug
   build inspect `DocumentDir/delivery-scans/<scanId>/` for `original.jpg`,
   `ocr-raw.json`, `extracted.json`, `verification.json` and
   `confirmation.json`. Tap **Read document now** to force a scan and **Try
   OCR again** after a failure. Try more than one supplier layout and some
   blur or glare.
6. **Review page and PO check (Phases 6–7):** with the backend running and
   the server address set, the review page shows **Purchase order check**
   with the matched PO, score and flags. Check that the photo, fields and
   material rows show the document data. Correct a field, confirm that **Re-
   check PO match** appears and that **Confirm delivery** is disabled until
   the check runs again. Change a quantity to a wrong value and confirm that
   the check shows a quantity discrepancy. If the server address is wrong,
   the page shows **Could not check the purchase order**; open **Server
   settings**, save the right address and tap **Try again**.
7. **Confirmation:** for a clean match, tap **Confirm delivery**. The page
   shows **Delivery confirmed**, a record number and the PO status. Check the
   dashboard for the new record and updated PO quantities. For a delivery
   with flags, the acknowledgement box appears and **Confirm delivery** stays
   disabled until it is ticked; after confirming, the page shows **Delivery
   saved for review**, and the dashboard can approve or reject it.
8. **Recovery:** blur or partly cover the page. The status enters
   **Reacquiring document** and the orange boundary remains briefly; after the
   grace period it enters **Document lost** and the boundary disappears, then
   returns to **Searching for document**. Uncover the page to lock again.
9. **Pause/background:** the boundary, status and pending OCR reset; returning
   starts a fresh search.
10. **Missing native module:** a JS-only reload without a native rebuild shows
    **Document tracker unavailable** in the HUD instead of crashing. If OCR
    native code is missing, the OCR panel shows a read error, not a crash.

## Design decisions and limits

- **VisionCamera 5.2.5 Worklets + Nitro:** the Y-plane buffer goes straight to
  the synchronous native call in the frame output worklet; the JS runtime
  does not block the preview or UI. The worklet does not use a nested
  `AsyncRunner`, because React callbacks passed with `scheduleOnRN` are not
  callable across a second worklet runtime.
- **Normalized camera coordinates:** VisionCamera camera points are opaque.
  Corners are normalized using camera-space frame bounds, smoothed in 0..1
  space, then converted back for `convertCameraPointToViewPoint`.
- **Phase 2 accuracy:** the detector uses 1024 px analysis, CLAHE, three
  Canny passes (including a soft-edge pass), bright/dark Otsu on a heavily
  blurred image, local adaptive threshold, multiple polygon epsilons and a
  median brightness contrast. A synthetic OpenCV harness (not shipped in the
  app) checked 18 positive scenes and 4 negative scenes: all regular scenes
  were found with under 0.2% mean corner error, the extreme low-contrast case
  was found approximately (about 3% error) and no negative scene produced a
  false detection. Real phone lighting still needs a device check.
- **Thresholds are a starting point:** detection area 6–98.5%, quad fill
  ≥ 0.58, edge support ≥ 0.10, minimum corner angle 35°, max aspect ratio 6,
  minimum contrast 6, native minimum confidence 0.45; JS lock 0.55, stay
  ≥ 0.35, recover ≥ 0.45, grace 700 ms. These may need tuning on real phones.
- **OCR limits:** ML Kit is set to Latin script only and on-device. The
  parser handles common English delivery order layouts (labelled fields,
  tables and free-form material lines), but unusual layouts, handwriting,
  stamps or other languages may be incomplete or wrong. Uncertain or missing
  fields are left blank or listed as warnings; always check the extracted
  data against the original image. OCR output depends on image clarity.
- **Backend connection:** verification and confirmation need the FastAPI
  backend on the same network. The review page shows a clear error with
  **Try again** and **Server settings** when it cannot connect. The server
  address is stored on the phone; there is no login or authentication token.
  Debug Android builds allow local `http://` traffic. A release Android build
  blocks cleartext HTTP, so use an HTTPS address for release builds. iOS
  allows local networking (`NSAllowsLocalNetworking`).
- **Confirmation rules:** the app re-checks the edited data before saving.
  When the PO match is uncertain or has discrepancies, the employee must tick
  the acknowledgement. The server still decides the final state
  (`confirmed` or `flagged`), and a flagged delivery changes no PO
  quantities until a reviewer approves it on the dashboard. Repeating a
  submission for the same scan returns the same record.
- **Review page limits:** there is no offline queue; confirmation requires a
  reachable backend. The review page edits the extracted values and material
  lines, but it does not crop or rotate the original photo. For safety the
  form is locked while a confirmation is being saved.
- **Storage limits:** local files stay in the app's document folder and are
  not deleted by the app. There is no delete-all screen or sync queue.
- **Not compiled or device-tested here:** Android/iOS native builds, OpenCV
  loading, Skia overlay appearance, ML Kit runtime, storage writes, review
  page layout and keyboard behaviour, actual detection/tracking quality,
  preview alignment and thermal behaviour remain unverified. The checks here
  cover TypeScript, lint, Jest unit tests, the Metro bundles and a synthetic
  Python/OpenCV check of the detector logic. The backend was tested with
  pytest and a live local HTTP check on SQLite.
- **Dashboard:** no React web dashboard existed in the repository, so the
  backend serves a small static dashboard at `/dashboard/` instead. It shows
  delivery records, PO matches, discrepancies and PO progress, and lets a
  reviewer approve or reject flagged deliveries.
- **Not implemented:** invoice parsing, offline sync, authentication and a
  PO management screen.
