# Camera scanner audit

The wider collection, import, backup, voice and cloud-client pass is documented in [APP_AUDIT.md](APP_AUDIT.md), including the shared persistence layer now used by the scanner.

## Sleeved Forest regression

The full-screen version still failed to detect the supplied Forest (HOB #193). This was reproduced from its actual camera screenshot, rather than the two previously passing card photos. The detector merged sleeve reflections, the border and wood grain into a concave contour and rejected it before OCR ran.

Clean quadrilaterals now retain the original path; a convex hull recovers the outside of broken contours. A cleaned title strip supplements the original crop, avoiding border lines that confused OCR. A small region below the outline retains a footer when the detected contour ends at an inner frame. Footer parsing handles the observed EN/IN confusion and avoids parsing a title such as Mountain as a set code.

The fallback also had a priority bug: appending the bad initial footer after a clearer full-card read overwrote the correct set code. Readings now preserve the title first and let the later footer correct the initial one. A failed exact lookup goes to OCR fallback before searching every printing of a basic land. A clear, unique printing can still be saved on the initial reading.

The Forest screenshot was replayed through the real video/OCR/lookup/save workflow and automatically stored with Scryfall ID `c3e84b42-5423-4d4d-b8fc-cfbb2c53a4ca`, HOB #193. Holding it and partial removal did not add duplicates; full removal and re-entry added the foil copy correctly, with Near Mint condition. The earlier low-resolution Mountain screenshot now reaches name recognition, but its tiny collector footer has not been verified automatically. This does not establish recognition on the physical phone or all card layouts.

The original two card photos, finish correction, undo, removal/re-entry and the recovery checks were also replayed. The unit suite now has 21 passing tests. Timing samples elsewhere in this document describe the earlier audit and are not a speed guarantee for this fallback case.

Scope: the continuous camera workflow, printing lookup, duplicate protection, finish controls, scanner saves and Safari/WebKit recovery. Existing CSV, voice entry and optional manual cloud sync are outside this audit. No collection migration or deletion is needed.

The subsequent full-screen update replaces the scrolling modal with a viewport-sized scanner. It removes the condition dropdown and etched option, uses Near Mint for every scan, and shows a small NM chip. Cover scaling fills the preview; detection, OCR and removal tracking use that same visible crop. Compact controls remain on screen in portrait and landscape.

## Issues addressed

| Issue                                                                                         | Resulting behaviour                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wood grain and unrelated edges were classified as a partly visible card.                      | Removal uses the saved card's matched image features and geometric consistency. A wood table can clear the scanner.                                                                                                  |
| The remembered empty background stopped matching after moving the phone.                      | There is no background snapshot requirement. The first card can already be in view at startup.                                                                                                                       |
| Removal required slow serial scan cycles.                                                     | A separate camera loop observes removal while recognition is running. The gate requires multiple empty observations spanning 120 ms, rather than a multi-second cooldown.                                            |
| Two complete OCR and lookup passes were required per card.                                    | Two stable camera observations lead to one verified OCR pass; full-card OCR is a fallback for an unreadable tight crop.                                                                                              |
| Full-resolution detection and repeated processing competed with OCR.                          | Boundary detection uses an 800-pixel frame, cropped OCR uses a 900×380 image, and scene monitoring during OCR uses a tiny colour sample. Full camera resolution is retained for the collector-text perspective crop. |
| Artwork downloading or visual verification could fail the scan.                               | Artwork has no role in recognition. A failed thumbnail becomes an MTG placeholder.                                                                                                                                   |
| A delayed lookup could save a card after it had been removed or replaced.                     | Each result belongs to a camera session and scene, with a fresh visual comparison immediately before saving. Changed scenes abort their lookup.                                                                      |
| Stop, close and restart could leave older work active.                                        | Session guards cancel stale results, stop media tracks, terminate the text worker and release native image-tracking memory. A late worker startup cannot replace the new worker.                                     |
| Worker failure or stalled recognition could leave the camera open indefinitely.               | Loading has a deadline; individual OCR has a 12-second watchdog. Errors stop the camera and show a restart action.                                                                                                   |
| Safari/WebKit could leave the preview's play request pending during repeated camera restarts. | Preview startup has a 10-second deadline. An ended track is handled during startup too; a failed preview releases the camera and exposes Start camera.                                                               |
| Switching apps or losing the camera stream had no clear recovery.                             | A hidden tab or ended stream pauses scanning, preserves saved cards and shows a restart message.                                                                                                                     |
| Network errors lacked retry and cancellation handling.                                        | Metadata lookups have deadlines, bounded caching, request pacing, cancellation and one retry for a transient failure. Misses expire instead of remaining permanently cached.                                         |
| Footer parsing excluded one-digit and some valid four-digit collector numbers.                | Collector #1 and #2020 are supported; copyright and power/toughness lines are excluded. OCR rarity noise and split set/language lines are handled.                                                                   |
| A partly read number could select a different variant.                                        | Printing selection requires an exact, unique match. Ambiguous results offer a printing selector.                                                                                                                     |
| Manual printing selection could leave retry permanently paused after changing cards.          | Selection belongs to its camera scene; removal or replacement clears both the selection and retry pause.                                                                                                             |
| Changing the finish while lookup ran could alter the card currently being saved.              | Finish and condition are captured for each reading. The toggle is labelled **Next card finish**.                                                                                                                     |
| The last saved finish was hard to fix, and undo could refer to the wrong copy.                | **Last card finish** moves exactly one copy between finish variants. Undo then removes that corrected copy. Unsupported finishes require an intentional supported selection.                                         |
| A save failure could leave memory ahead of stored inventory.                                  | Scanner writes persist a new collection value before publishing it to the running app. Storage errors stop scanning without adding a card.                                                                           |
| Another tab's collection changes could be overwritten.                                        | Scanner writes check the stored baseline and in-memory collection. A conflict stops scanning and requests a reload.                                                                                                  |
| Re-rendering the full collection after every card added avoidable work.                       | Scanner controls update locally during the session; the collection view refreshes on close.                                                                                                                          |
| Counts and notifications were easy to lose while scrolling on mobile.                         | The sticky scanner heading contains the bag count, status precedes the preview, and save feedback includes the card name and count.                                                                                  |
| A tracking failure gave no way to continue.                                                   | **Card removed? Resume** appears after a short delay as an explicit override. Use it only after removing the card.                                                                                                   |
| Rapid sorting could overflow a bag.                                                           | The 30th saved card stops the camera; the next session can select a new bag.                                                                                                                                         |

## Validation

The full-screen revision was checked at 390×844, 430×932, 844×390 and 1440×900. Camera area occupied 67–72% of the viewport, controls stayed inside it, the dialog remained closed, and only Nonfoil/Foil plus the NM chip were present. A focused photo replay verified Near Mint persistence, both finishes, partial-removal protection, duplicate re-entry, finish correction, undo and the recovery checks below. Escape also restored the collection view. The 30-card performance sample below comes from the preceding scanner audit.

The unit suite covers CSV/core behaviour, collector parsing, printing ambiguity, title matching, removal timing, exposure tolerance, lookup caching, cancellation and transient errors.

The browser runner replays the two supplied phone photos through a live canvas video stream in WebKit 26.5. Recognition uses the actual OpenCV and Tesseract libraries and public Scryfall metadata. Artwork requests are blocked throughout. Public resources are cached to make repeat tests reproducible.

A full bag replay reached exactly 30 cards. Holding a card still, returning it after partial exits on the right/left/top, fully removing and reintroducing duplicates, moving the background, correcting a finish and undoing that correction were exercised. The stricter partial-removal checks keep a narrow strip visible for 1.5 seconds and then hold the returned card for 2.5 seconds. Features are remembered from the camera frame at its original perspective, using a polygon mask that excludes the table.

In the final configuration, the 28 measured additions ranged from **827 to 2,648 ms**, with a **1,469 ms median**, from first stable detection through persistence and tracking setup. Returning to Ready after removal took a **557 ms median**, with a **929 ms maximum**. These warm-session replay measurements use cached public metadata and exclude initial model loading. Shared-machine timing varies; they are not an iPhone speed guarantee.

The recovery checks passed for delayed responses, stop/close cancellation, stalled OCR, storage failure, concurrent edits, an in-flight finish change, a hidden tab and a stalled preview startup. These are separate fault-injection cases: the recognizer itself remains real except for the deliberately stalled-worker check. All 17 unit tests also passed.

## Practical limits

- Wait for the Added notification before removing a card; leaving before recognition completes cancels that reading.
- Show an upright, readable card with all four corners visible. Glare, blur, occlusion, unusual frames and very small text can need another reading or manual printing verification.
- The loaded OCR model is English. Non-English cards and unusual layouts can require manual entry; this audit does not establish ManaBox-level recognition coverage.
- Fully removing a card must be observable by the camera. A swap with no empty interval intentionally remains blocked; a tiny corner or fully obscured card cannot be guaranteed trackable.
- Nonfoil/Foil is a manual choice. Camera scans assume Near Mint condition; etched is not offered by the scanner. This workflow does not infer finish or condition from appearance.
- This test uses WebKit with photo video, not access to Robert's physical iPhone camera. Sensor autofocus, live lighting and hardware performance remain device-dependent.
