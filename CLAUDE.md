# RCT (RedChurch Tech): AI Project File

Read this first. It says what the project is, who uses it, what the owner wants, and what the owner does NOT want. Update it as decisions are made. If a request conflicts with this file, ask before building.

Last updated: 2026-12-04 (thirteenth pass: compact countdowns, saved web sites, launcher refresh after update, Show / Take it off push animation, Tech error press-then-hold; twelfth pass: next-slide preview for slideshows; eleventh pass: look settings that lost changes, right-click menu, Web tab layout; tenth pass: Bible translations downloaded from GitHub on demand, with a Settings page to show or hide each; ninth pass: startup error fixed, freeze detection 2 seconds, crash recovery of recordings, audio delay and the expanded audio panel; eighth pass: fixes from the first live test at church; seventh pass: low-disk warning, camera auto-recover, Redcast-gets-the-capture-card-first, viewer count, QR sign-in for the remote page, web page in a corner; sixth pass: shared camera, Redcast keeps the capture card and gives Redcam a live copy; fifth pass: remote page grown into two tabs with a PIN, lower thirds, message, verse, videos and photos; fourth pass: 4.3 remote control page, first version, built on top of the third pass: 4.1 countdown-to-zero; END confirmation already existing; improvement 5 settings-to-file; improvement 3 auto reconnect / resume; 4.2 sermon clip)

---

## 1. The one rule that beats everything

**Less is more.** This runs a small church's Sunday service. Older volunteers often run it. Someone shows up about 5 minutes before the service, boots it up, and it must just work.

- Nothing may need to be prepared in advance. Everything is gathered **during the service**.
- It must be **easy to put up** (show a verse, a name, a video, a photo, a QR code) in a couple of taps.
- Do not add screens, settings, checklists, confirmations or choices the operator has to think about, unless this file says so.
- Prefer behavior that happens **automatically and silently** over a new button.
- Plain, friendly words in the UI. No technical jargon in anything the operator sees.
- If something goes wrong, the app should fix itself or fall back safely before it asks the operator anything.

## 2. What this project is

- **Repo:** `Ethan-html/RCT` on GitHub (public, so the launcher can read releases without login).
- **Red Launcher** (`launcher/`): the only thing installed on a church PC. It installs, updates and opens the apps. Updates are never automatic; the launcher offers them. Startup setting is currently `"ask"`.
- **Redcast** (`apps/redcast/`): Electron app. Camera / capture card, preview and output canvases, lower thirds, Bible verses, videos and photos, queue, web page display, external screens, recording, YouTube streaming via ffmpeg. About 5,000 lines across `app.js`, `looks.js`, `main.js`, `scene.js`, `yt.js`, `qr.js`, etc.
- **Redcam** (`apps/redcam/`): PTZ camera controller. Python / Flask backend (packaged as `backend/ptz-backend.exe`, port 8080) plus a web UI (`index.html`). Has presets, move / zoom / focus, an END-stream hotkey macro, and a tracker (`tracker.py`, `tracker.html`) using VISCA and OpenCV.
- **Other folders:** `shared/` (icons), `tools/` (release scripts), `docs/` (`SETUP.md`, `RELEASING.md`), `.github/workflows/release.yml`.
- **Releasing:** GitHub Actions, then Release, then pick the app and bump. Or `RELEASE.bat`.

### Things that already exist (do not rebuild)

- One-button start and end of the stream, including the YouTube broadcast and title template (`{longdate}`). Owner confirmed these exist. Verify in code before changing.
- Countdown card, "Until service starts" card, Welcome, Thank you, Follow us, Give (QR), custom slide-in name lower thirds.
- Tech error screen (stand-by screen, audio cut), Black, test pattern.
- Video and photo queue, loop, end-of-video behavior.
- Smart mic gain, audio meter, screen capture with crop.
- Crash recovery banner (Redcast), recordings folder, logs in `.local-data/logs/`.

## 3. Decisions the owner has made

### Improvements

| # | Item | Decision |
|---|------|----------|
| 1 | Pre-service "Sunday ready" checklist | **CHANGED.** Do it **in the background only**. Do not show it to the operator. (Older people run this; less is more.) When it finds a problem it **fixes it automatically**. It only **alerts the operator for a bigger issue** it cannot fix itself. |
| 2 | Auto-start Redcast and Redcam together | **NO. Do not change** how startup works. |
| 3 | Auto reconnect / resume the stream after a crash | **YES.** **BUILT 2026-11-27** (see section 9). Owner chose 3 minutes of retrying (5 was too long) and wants backup pieces joined. Not yet tested on a real PC or a real YouTube stream. |
| 5 | Settings out of `localStorage` into a file | **YES.** Save settings to a file, **on close**, and also **quietly in the background** whenever something changes, so a crash does not lose them. No message to the operator. **BUILT 2026-11-27** (see section 9). Not yet tested on a real PC. |
| 6 | "Restore last Sunday's settings" button | **NO.** |
| 7 | Service mode (block sleep / updates / notifications) | **NO.** |
| 9 | Offline Bible text | **NO.** No internet means no stream, so it is not needed. |
| 10 | YouTube auto-refresh and status light | **NO.** Less is more. |
| 11 | One-button GO LIVE | **ALREADY HAVE IT.** |
| 12 | One-button END | **ALREADY HAVE IT.** |
| 13 | "Are you sure?" confirmation | **YES, for END only** (not for START). **ALREADY IN PLACE** (verified in `app.js`, `btnStream.onclick` asks "Stop the stream?" / "Stop recording?"; START does not ask). Nothing to build. |

### New features

| # | Item | Decision |
|---|------|----------|
| 1 | Service Plan file | **NO.** There are no plans, workshops, or prep. |
| 2 | Pre-service video / slideshow loop | **NO.** Not applicable. (See "Countdown reaches zero" below for the replacement.) |
| 16 | Auto-clip the sermon | **YES.** Redesigned. See "Sermon clip" below. |
| 22 | Remote control | **YES.** Redesigned as one combined web page. See "Remote control page" below. **FIRST VERSION BUILT 2026-11-27** (see 4.3 and section 9). |

Anything not listed above has **not been decided**. Do not build it without asking. See section 6.

## 4. Features the owner wants (specs)

### 4.1 Countdown reaches zero (BUILT 2026-11-27)

**Status:** Done in `apps/redcast/app.js` (`checkCountdownZero`, checked twice a second). When a live Countdown or Until service starts card hits zero it runs the same steps as CLEAR ALL (stops any video, clears lower thirds and photos, back to the plain camera) and writes a line to the log. It applies to both the minutes countdown and the service-time one. It only touches the Output; screens sent to external displays are not changed. Not yet tested on a real PC. Needs a quick check with a 1-minute countdown.

When the **Countdown** or **Until service starts** lower third reaches **zero**:

- It clears **everything** from the page.
- Only the **camera** is shown.
- No operator action needed.

### 4.2 Sermon clip (automatic, driven by a Redcam preset) (BUILT 2026-11-27)

**Status:** Built, using my assumed answers for the open questions in section 6 (grace period 15 seconds). Not tested on a real PC or camera. How it works is in section 9. The operator sees nothing; the files just appear in the stream's folder. Note: it needs a saved recording, so it does nothing when the output mode is "stream only" with no backup copy.

Goal: the sermon is cut out automatically, with no one marking anything by hand.

1. In **Redcam settings**, add an option to choose a **Sermon preset**.
2. When the camera **goes to the Sermon preset**, Redcam sends **"sermon started"** to Redcast. Redcast records that moment as the **cut start time**.
3. The sermon **ends when another preset is pressed**. Redcast records the **cut end time**. Moving the camera by hand (joystick, zoom, focus) does **not** end it.
4. If the Sermon preset is used **more than once** in a service, the parts are **joined together** into one sermon file, in order.
5. There is a **grace period** for misclicks: if the operator leaves the Sermon preset and comes back within the grace period, it counts as one continuous sermon (the brief time away is kept, not cut out or split). The grace period length is not decided yet (see section 6).
6. The sermon is saved as **its own video file**, and also as a **plain MP3 audio file**.
7. **One folder per stream**, containing:
   - the **full livestream** recording
   - the **cut sermon** video
   - the **sermon audio** (MP3)

Technical notes (starting ideas, not decisions):

- Redcam (Python, port 8080) and Redcast (Electron) are separate programs, so they need a small local link between them (for example a local HTTP call from Redcam to Redcast).
- Cutting from the finished full recording by timestamps (ffmpeg, stream copy for the video, `-vn` MP3 for the audio) avoids re-encoding. ffmpeg is already bundled with Redcast.
- Recordings currently go to the folder set by `recDir`, and the stream recording is fed by `stream:chunk` in `main.js`.

### 4.3 Remote control page (FIRST VERSION BUILT 2026-11-27)

**Status (2026-11-28, second version):** Built. Redcast serves one phone-first page on the local network at `http://<church PC address>:8766` (address and PIN are in Settings > Troubleshooting). It scales to a tablet or laptop (two columns: picture and big buttons on the left, controls on the right). Not tested on a real PC, phone or network; the server (PIN, cookie, lockout, Camera pass-through) was tested on its own, and every changed file passes a syntax check.
- **PIN:** 4 digits. A random one is made the first time and shown in Settings > Troubleshooting, where it can be changed. The phone remembers it after the first entry (browser storage), so it is not typed again. Changing the PIN logs every phone out. 5 wrong tries lock that device out for a minute, longer if it keeps guessing.
- **Stream tab:** live picture of the Output (every 2 seconds, only while this tab is open), CLEAR ALL, TECH ERROR (lights up when on), Lower thirds (Welcome, Thank you, Follow us, Give if a link is set, Until service starts if a time is set, and a Countdown with a minutes stepper), Your own message (big and small line, full lower third or slide-in), Bible verse (type a reference like John 3:16, pick KJV / WEB / ASV / BBE), Videos and photos (the shelf, tap to put it on the Output) with a Stop the video button. Everything goes straight to the Output (no Preview and SEND from a phone).
- **Camera tab:** the full Redcam page, passed through Redcast so the PIN covers it.
- **Still not on the page:** START / END stream (on purpose), Web page / slideshow, the external screen.

**For now: local network only** (same Wi-Fi / network as the church PC), protected by the 4-digit PIN. Not reachable from the internet. Internet access is a later decision and needs a stronger password and a safe way to connect first.

One **web page** that combines, in a single place:

- the **livestream / camera view**,
- the **camera (PTZ) controls**,
- **whatever other apps are open** (Redcast controls, etc.),

so the owner can **control anything remotely** from one page.

### 4.4 Shared camera: Redcast keeps the capture card, Redcam gets a live copy (BUILT 2026-11-28)

**Why:** The church camera is HDMI to a USB capture card. A capture card can only be opened by ONE program, and the PC crashes if two try. Redcast needs the full picture and sound for the stream, so Redcast is the owner. Redcam only needs a small picture.

**What was built:**
- Redcast listens on `127.0.0.1:8767` (this PC only) with `GET /camera/status`, `GET /camera/stream` (live multipart JPEG, 640x360, about 15 pictures a second) and `GET /camera/frame.jpg`. Code: `apps/redcast/camshare.js`. The screen only makes pictures while someone is connected (`camshare:want`), so it costs nothing when Redcam is not looking. The 1080p stream path is not touched.
- Redcam has a new Picture source value, **-2 = "Redcast's camera (shared)"** (Settings > Video input, and the Tracker page). `-1` is still IP camera snapshots (default); `0, 1, 2...` are cameras on this PC as before.
- The Redcam preview shows smooth live video passed through from Redcast (`/api/redcast/stream`, also works on a phone). The tracker and scene thumbnails read the same share through `RedcastCap` in `tracker.py`, which pretends to be a camera input.
- If Redcast is not open and that source is chosen, the preview shows one picture in Redcam's theme (the Redcast logo and **"Open Redcast for camera"**). If Redcast is open but its camera is off, the same picture says **"Start the camera in Redcast"**. It comes back to video by itself.

**Capture-card crash guard (built in the seventh pass, see 4.5):** Redcast gets the card first and Redcam lets go automatically.

**Not tested on real hardware.** Tested here with fake pictures only: Redcast's server feeding Redcam's tracker input (about 15 pictures a second), the status route (live / camera off / Redcast closed) and the pass-through stream. Not tested: a real capture card, how smooth it looks on the church PC, or Redcam inside its Electron window.

**Idea not built yet (still in the backlog):** a "Stream camera" dropdown on the remote page that tells Redcast which camera to use (Redcast lists cameras without opening them, Redcam does not).

### 4.5 Seventh pass (BUILT 2026-11-28)

All built, none tested on real equipment (syntax checks, plus small tests with a fake Redcast, a fake camera feed and the Redcam routes).

1. **Capture-card priority: Redcast always wins.** The owner wants to still be able to set Redcam to a capture card in Settings when Redcast is not used, so that still works. But Redcast has priority: before Redcast opens the camera it asks Redcam to let go (`POST /api/video/release`, Redcam answers whether it was holding a card), waits a moment, and if the camera is still busy it asks once more and retries. After letting go Redcam shows Redcast's picture instead (same as "Redcast's camera"). While Redcast's camera is on, Redcam never opens the card itself and refuses "Scan for camera inputs" with a plain message (HTTP 409). When Redcast closes, Redcam goes back to the input chosen in its Settings. Where: Redcam `tracker.py` (`redcast_priority`, `yield_device`, the follow block in the loop, `/api/video/devices`, `/api/video/release`), Redcast `main.js` (`cam:release`) and `app.js` (`startCamera`). If the same card is on a different Redcam input index than Redcast's camera, the worst case is Redcam shows Redcast's picture, never a crash.
2. **Camera auto-recover.** If the camera is lost, Redcast keeps trying every 4 seconds by itself and also when Windows reports a device change. It shows one calm banner ("Camera lost. Redcast is trying to reconnect by itself...") and clears it when the camera is back. Nothing to press. Where: `camLostNow()`, `startCamera(quiet)` in `app.js`.
3. **Low disk space warning.** Only while something is being saved (record only, test recording, or stream plus backup recording). One banner under 15 GB free and one under 5 GB free, checked at the start and every minute. Thresholds are guesses: the numbers `15` and `5` in `checkDisk()` in `app.js`. Measured where the recordings folder is (`disk:free` in `main.js`).
4. **Viewer count.** YouTube "watching now" is polled every 30 seconds while a YouTube stream is running (`yt.viewers`, `yt:viewers`) and added to the red status line at the top (`Watching 12`) and as a small "12 watching" tag on the remote page's picture. Only for YouTube streams; custom stream addresses have no count. It needs the same YouTube sign-in Redcast already uses.
5. **QR code with the PIN.** Settings > Troubleshooting shows a QR code for `http://<church PC>:8766/#p=<PIN>`. A phone camera opens the remote page, the page reads the PIN from the part after `#` (that part is never sent over the network), signs in, saves the PIN in the browser, and removes it from the address bar. Anyone who can see the QR can use the remote, so Settings says to keep it private.
6. **Web page in a corner.** Under the Web page tab there is a small grid of buttons: top left, top right, bottom left, bottom right, or Full screen (the choice is remembered). A corner shows the page small (38% of the screen, with a thin white border and shadow) with the camera still full screen behind it. Changing the choice moves the page right away when it is already on the Output. Clicking and scrolling in the page on the big Output view still works in a corner (only inside the corner box). External screens still show the page full screen; the corner is for the stream Output only. Where: `webCornerRect`, `drawWebItem`, `#webPlaceGrid` in `app.js`; the web branch in `scene.js` `drawItem`; the grid in `index.html` and `styles.css`. Items on the Output carry `place` (`full`, `tl`, `tr`, `bl`, `br`).

**Decided this pass**
- **Songs / lyrics:** no song lyrics library. The slideshow (Web page tab) already covers it. Do not build item "6 to 9 song lyrics library".
- **Camera online status (backlog 24):** already exists in Redcam (it shows online or offline). Do not rebuild.
- **Volunteer mode (backlog 23):** the owner meant the other window view that shows very little. That already exists as Layout B, "Livestream only" (Settings > Window layout). Not a new feature.

### 4.6 First live test feedback (2026-11-29, eighth pass)

The owner used Redcast live at church for the first time and gave a fix list. Reliability during a service comes first. None of this has been tried on the real PC yet, so the first thing to do after installing is read the session log (see "How to check" at the end of this section).

**Done**
1. **Camera freezing.** The cause could not be proven from the code (XSplit works with the same camera, so it is most likely how the camera / capture card is opened). What was built: a **freeze watchdog** that reconnects the camera by itself when no new picture has arrived for 4 seconds AND the video clock has stopped too (so a minimised window does not trigger it), at most once every 20 seconds and at most 5 tries in a row; a **log line every time** it happens ("Camera froze for X s (track: ...)") and the camera's real size and frame rate written to the log at every start; and a real bug fixed where every camera restart added another frame-counting chain (which made the frame stats wrong after restarts). If freezing continues, the next things to try are a lower camera resolution (1280x720) or the capture card's own MJPEG setting. `startCamera`, `refreshCamera`, watchdog block in `app.js`.
2. **Camera refresh without a blank screen.** Right-click the Preview or the Output picture and choose **Refresh camera**. Because a capture card can only be opened by one program, the old picture has to be let go first, so Redcast keeps the last picture on screen and on the stream for up to 10 seconds while it reconnects (`holdFrame`, `camHold` in `app.js`, the camera branch in `scene.js`). A small amber "Reconnecting camera..." tag shows in the top bar (operator only, never on the stream). Automatic recovery (lost or frozen) uses the same method. Right-click on a web page on the Output still goes to the page.
3. **Startup speed.** The window is now usable as soon as it is built; the camera, sound, screens and YouTube finish loading behind it ("Starting camera and sound..." tag). START STREAM is locked until the camera step is settled (with a 40 second safety net so it can never stay locked). The launcher progress bar now moves at real steps (opening 5, loading the screen 15, starting 25, then the app's own steps). Every step also writes a timing line to the log ("Startup: camera and sound done at 6420 ms"), so the real slow step can be found. The 34 seconds was not measured; where the time goes is still unknown.
4. **Backup / recording files could not be skipped through.** Cause found and proven: recordings are written as a crash-safe fragmented MP4, which has no seek index. When a stream ends, the file is now copied once (no re-encoding) into a normal indexed MP4, and the original is only replaced after the new file is checked. Tested with ffmpeg here: same frames, index before the data, seeking works. A multi-piece stream was already joined with an index. If the app crashes mid-stream the file stays fragmented (still playable, just not skippable). `reindexRecording` in `main.js`.
5. **Simpler live information.** The red status line now shows only: state, time and how many are watching. The numbers (upload speed, frames, lost frames, computer %, backup) appear on their own only when there is trouble, and always on hover. "Computer busy" shows at 90% or more.
6. **Video or photo at a glance.** Every item in the media list has a badge: a red "VIDEO 1:23" or a blue "PHOTO", plus a coloured top edge.
7. **Saved Bible verses move the finder.** Picking a saved verse also sets the translation, book, chapter and verses to that passage (`goToSaved`).

**Ninth pass (2026-11-30), after the owner tried the eighth-pass build**
- **Startup error fixed.** "Attempting to register a second handler for disk:free" was my mistake: the app already had a `disk:free` handler (it returns free bytes, or null, and is used by the pre-stream checklist). The duplicate is removed and the low-disk watcher now uses the existing one. **Rule: before adding an `ipcMain.handle`, search main.js for the name. Always run `node tools/check-redcast-startup.js` before handing over a build** (new tool: checks for duplicate IPC names, that all screen scripts load together, and that startup runs without a missing name; it cannot test a real camera).
- **Freeze detection is now 2 seconds** (was 4) and a self-refresh no longer asks Redcam to let go first (saves up to a second). Not more often than every 15 seconds, at most 5 tries in a row. Visible freeze should be roughly 2 seconds plus the reconnect time; the last picture stays on screen meanwhile.
- **Crash recovery of recordings.** Redcast now keeps a small list (`recordings-pending.json` in the app's data folder) of recordings it is writing. A normal finish clears it. If Redcast was closed or crashed in the middle of a stream, about 12 seconds after the next start it finds the file(s), repairs them into a normal indexed MP4 (the original is only replaced after the new file is checked to have its index first), and shows a calm banner naming the file. Tested here with a recording cut off mid-write: it came back playable and skippable. Not covered: the sermon clip of a crashed stream is not cut automatically. `mp4Layout`, `repairLeftovers`, `reindexRecording` in `main.js`.
- **Audio delay and the expanded audio panel (confirmed by the owner).** Double-click the audio bars at the top (or the microphone level bar in Settings) and a panel opens in the bottom section (as a sheet in the "Livestream only" layout, where there is no bottom section). It has: a big input volume slider with -1 / +1 buttons, back to 0 dB, Smart set, an **audio delay** slider (0 to 1000 ms in steps of 10, with -10 / +10 buttons), a large microphone level bar with three labelled zones (Quiet, Good for speaking, Loud) and a CLIP light, the stream's left and right output bars, and the speaker monitor switch and volume. Changes apply and are remembered straight away (no Save needed). The delay holds the sound back (a Web Audio `DelayNode` after the input gain), so it applies to the stream and the recording together; it delays the camera / microphone sound only, not the sound of videos played from the media list. The delay is one value (`camPrefs.delay`), not per device. Not tested with real audio (the graph was checked by running the code with stand-ins). `buildAudioPane`, `openAudioPanel`, `applyDelay` in `app.js`.
- **Slow first-start bar stuck at 8% (launcher).** The 8% step is the launcher making the app's own branded copy of Electron (name and icon). It compared the icon's file date, which changes at every update, so every update forced a slow rebuild. It now compares the icon's contents, and the app starts from the normal Electron program if the branded copy takes more than 2.5 seconds (the copy finishes in the background for next time). Timing lines go into the launcher's `brand.log`. **This is in the launcher, so it needs a new launcher build and install; replacing app files alone does not change it.** `launcher/lib/brand.js`, `launcher/lib/runtime.js`.
- **ffmpeg install failing the first two times.** The cause was not proven (the owner did not have the error text). `setup.ps1` now downloads with Windows' own `curl.exe` (follows redirects, retries dropped connections, says why it failed), with the old method only as a fallback, and gives each source 4 tries. It was not run (no Windows here). If it still fails, ask for the lines that say "Attempt 1 failed: ..." from the setup log.
- **EHV (and NIV): SOLVED in the tenth pass (see 4.7: the owner supplied the files and they are imported on the PC).** Earlier note, kept for history: no legitimate online source was found. The owner pasted the EHV licence: up to 1,000 verses may be quoted without written permission (not a whole book, not 50% of the work) and for non-saleable media like slides the initials "EHV" must appear at the end of the quotation; requests beyond that go to wpbrugj@gmail.com. What was found: the EHV is not on bible-api.com (the current source), not in the free feeds checked, and not on API.Bible as far as could be seen. Bible Gateway shows it, but its official API needs a partner access token and its terms limit automated use, so copying its pages with a program was not done. NIV is on API.Bible's free Starter plan, but API.Bible does not license the NIV for commercial use. Best route for EHV: ask the Wartburg Project (the email above) for permission and an electronic copy of the text, then add a "translation from a file" so it works offline during a service (also the most reliable). If built, also: show "EHV" after the reference and count verses shown per service with a warning near 900.

**Still open**
- **"Too much live information"**: only the red status line was simplified. The small status pills at the top were left; ask which other information is clutter.

**How to check after installing (for the next session)**
Look in the session log for lines starting "Startup:" (timings), "Camera started:" (size and fps), "Camera froze for" and "Camera refresh". Also open a finished backup recording and skip around in it.

### 4.7 Bible translations: downloaded from GitHub on demand, offline, with show / hide (BUILT 2026-12-01, tenth pass)

The owner supplied a Bible database (the GitHub "bible-translations" repo, JSON per translation, 28 translations: AKJV, AMP, ASV, BRG, CSB, EHV, ESV, ESVUK, GNV, GW, ISV, JUB, KJ21, KJV, LEB, MEV, NASB, NASB1995, NET, NIV, NIVUK, NLT, NLV, NOG, NRSV, NRSVUE, WEB, YLT). That repo's own README says the text was copied from Bible Gateway and that most translations are copyrighted and may not be redistributed or reused without the publishers' permission (the MIT licence covers only its code). So:
- **The Bible text is NOT in the program, the releases or the zips.** It is downloaded on the church PC, only for the translations the operator picks, into the app's data folder (`<userData>/bibles/<ID>.json.gz`). Never add Bible text to `apps/` or to a release.
- **Download from GitHub (decided by the owner).** Source: the public repository **https://github.com/Zowesoft/bible-database**, branch `main`, one file per translation at `<ID>/<ID>_bible.json` (about 5 MB each), fetched from `raw.githubusercontent.com` by `bibles.download()` in `apps/redcast/bibles.js` (`REPO` constant at the top; only ids from the built-in list are ever requested). Each file is checked (66 books, about 31,000 verses), cleaned, and stored compressed (about 1.3 MB). **The live repository could not be reached while this was built** (no internet in the build session), so the layout was taken from the zip the owner uploaded; the download was tested against a local stand-in server with the same layout (progress, 404, dropped connection, a web page instead of a Bible, server error, GitHub unreachable). First thing to try on the church PC: Settings > Bible translations > Download on one translation.
- **Settings > Bible translations:** a note at the top tells the operator to check they may use each translation before using it (the files come from that repository, not from Redcast; most are copyrighted). One row per translation (29 known, BBE has no file in the repository): tick box = show in the Bible finder; tag ON THIS PC / ONLINE (the old service has KJV, WEB, ASV, BBE) / NOT DOWNLOADED; PUBLIC DOMAIN tag; a **Download** button with live percent. A downloaded translation starts showing at once. Only usable translations (downloaded, or one of the online four) can be shown. "Download all" (about 5 MB each, stops after 3 failures), "Show only the usual ones" = KJV, WEB, ASV, BBE, EHV, NIV (when usable), "Show all downloaded". At least one always stays on. The choice is remembered (`bibleVisible`). A small link at the bottom still adds translations from a folder on the PC for when there is no internet (only the usual ones start showing).
- **Offline lookup** (`bibles.js`, used by `bible:fetch`): an imported translation is used instead of the online service, so verses are instant and work without internet. KJV, WEB, ASV and BBE still work online if not imported. It understands typed forms like "jn 3:16", "Ps 23", "1 Cor 13:4-7", "first john 1:9", "Jude 24", "Romans 8" (whole chapter) and ranges across chapters. Verses a translation leaves out (for example Matthew 17:21 in modern translations) show "(this verse is not in this translation)" and cannot be sent.
- **The remote page's verse box** offers the same visible translations.
- **EHV rules the owner gave:** up to 1,000 verses without written permission (not a whole book, not 50% of the work); "EHV" must follow the quotation. The verse card already reads "John 3:16 (EHV)". Redcast counts the different EHV verses shown in a service and shows a banner at about 900 and again at 1,000 (`noteVerseUse`; counted when a verse goes to Preview, so it errs on the high side; resets when a stream starts). For anything beyond the limits the permission contact is wpbrugj@gmail.com.
- Tested here with the real files: all 28 import, John 3:16 and Psalm 23 come out right in every translation, a lookup takes about 35 ms the first time and well under 1 ms after. Not tested inside the real Redcast window.

### 4.8 Fixes from the owner's next test (2026-12-01, eleventh pass)

1. **Lower-third / slide-in / card settings "most of the time do not change anything" (real bug, fixed).** Every control on the look pages (`ctlEl` in `app.js`) kept a reference to the look object it saw when the page was built, but saving a look (`saveLook` -> `setLook` in `looks.js`) replaces `looks[slot]` with a fresh copy. So the first change worked and every later change went into the old, discarded object and was lost until the page was rebuilt. Now every control reads and writes `looks[slot]` as it is at that moment (`shapeEl` too). **Rule: never keep a reference to `looks[slot]` across an event; always use `looks[slot]` at the time.** Proven with a real-browser test: old code keeps only the first of four changes, fixed code keeps all four and saves them.
2. **Right-click "Refresh camera" menu looked cut off.** The app's global button style forces a fixed height, which clipped the two-line menu entry. The menu button now sizes to its text (`.ctxmenu button` in `styles.css`).
3. **Web page tab layout.** The slideshow column was reserving empty space even when there was no slideshow, while the corner choice was crammed into the first column under the buttons (and the box silently cut off anything that did not fit). Now: the page controls on the left, **"Where on the Output" in its own box** (a mini screen with four corner buttons and Full screen), and the Slideshow box only appears, as a third box, when a slideshow is loaded. The boxes scroll instead of cutting off, and it fits without scrolling at 1366x768 and larger. Layout C (stacked) still stacks.

4. **Corner choices now come in two kinds (owner request).** Each corner of the Web page placement picker is split into two small pictures with no text: **snapped right to the edge** (the small window touches the screen corner; only its inner corner is rounded) and **with a margin** (a little space around it, as before). Eight corner pictures plus a Full screen button, laid out like a mini screen; the chosen one is highlighted red; hover text names each one. Stored values: `tl tr bl br` (margin) and `tle tre ble bre` (edge, the extra "e"); older saved choices still work. The margin is 2.5% of the screen width, the corner window 38% of the screen. `webCornerRect`, `webCornerRadii`, `cornerPath`, `drawWebItem` in `app.js`; the picker is `#webPlaceGrid` in `index.html`.

5. **Changing the corner while the page is on the Output now glides (owner request).** Instead of jumping, the page slides and scales from where it is to the new place over 0.42 seconds (slow, quick, slow). It also blends how round its corners are and how strong its outline and shadow are, so going between "margin" and "snapped to the edge", or between a corner and Full screen, all look smooth; while it glides the camera shows behind it. Changing your mind half way carries on from the current spot (no jump), and pressing the place it is already in does nothing. Only on the Output; the external screens still show the page full screen. `webTarget`, `webStateNow`, `setWebPlaceLive`, `WEB_GLIDE_MS` (change this number to make it faster or slower) in `app.js`; the web branch in `scene.js`. The mouse follows the page while it moves.

6. **Next-slide preview for slideshows (owner request).** The slideshow is a Google Slides page in one hidden window (`webWin`); the Next button just presses the Right arrow in it, so Redcast cannot ask Google what the next slide looks like. How it works: when a Google Slides page finishes loading, a **second hidden window** (`peekWin`, same login session, muted) loads the same page, presses Home, then steps through it with the Right arrow, keeping a fingerprint (the picture shrunk to 64x36 grey squares) and a 480x270 JPEG of every slide, and stops when the Right arrow stops changing anything. Then it is **closed again**, so it costs nothing during the service (while reading, expect roughly one second per slide, so a 40-slide deck takes under a minute). After that, whenever the Output's picture has stopped changing for 0.45 seconds, its fingerprint is matched against the deck to find the current slide, and the **next slide's picture** is sent to the screen. Because the position comes from the picture itself it is right however the slides were moved (Next button, the timer, clicking in the page) and cannot drift. It shows in the **Slideshow box** (Web page tab) as "NEXT SLIDE 4 of 24" with the picture, and on the External tab's slide box. Messages: "Reading the slides... 7", "Finding where you are...", "This is the last slide", "No next-slide picture for this page". The small refresh button beside the title reads the deck again (use it if the slides were edited). Not available in the "Livestream only" layout (no bottom section). Code: `apps/redcast/slidedeck.js` (pure, no Electron), the "Next-slide preview" section in `main.js` (`deckScan`, `deckLocate`, `deckMaybe`), `renderNextSlide` in `app.js`; events `web:deck` / `web:slide`, `web:rescan`.
   **Follow-up after the owner's first try (same pass):** (a) *It re-read the whole deck every time the slide changed.* Cause: Google changes the page address as the slides change, and the deck was recognised by its address. Now a deck is recognised by its **presentation id alone** (`deckKey`), so a changing address, query, #slide or a different kind of link to the same deck never starts a new read; only the refresh button does. (b) *Show what is known sooner.* The list of slides now fills up while the deck is read, and the next-slide picture is shown **as soon as the slide after the current one has been read** (usually within a couple of seconds when starting from slide 1), while the rest is read in the background; the box then says e.g. "slide 3" instead of "3 of 24" until reading finishes, and "Reading the next slide..." if the next one is not read yet. (c) While reading, only an almost exact match is believed (0.2%, `STRICT`), because the slide on the Output might not have been read yet and must not be mistaken for a look-alike lyric slide already read (a slide matches itself at 0.000%; the closest look-alike slides are about 0.6% apart). Normal matching is now 0.5% (`ACCEPT`); a jump to a slide that is not next to the last one is only believed within 0.3% (`FAR_OK`). (d) The preview picture is bigger (about 215 px wide at laptop size, 330 px on a large screen, 300 px on the External tab) and the Previous / Next slide buttons are large again (48 px, 40 px on short screens; they had been squashed to about 23 px by a `flex: 1` rule when stacked).
   **Limits:** it only works for Google Slides pages (`docs.google.com/presentation/`). Slides that look exactly alike count as one picture (so the preview shows the next *different* slide), and four or more identical slides in a row end the reading early. Animation steps inside one slide (Right arrow doing a "build") show up as extra pictures, which is also what Right would show next. A slide with a moving video can look different each time, so the position may stay on the last one it was sure of. A half-faded picture or an unknown picture is ignored (it keeps showing what it had). If the page cannot be read it says so and everything else works as before. **Not tested in the real Electron window or on a real Google Slides page** (no internet and no Electron in the build session): the matching was tested on real rendered pictures from Chromium (a test deck with similar lyric slides, two identical blank slides, a long scripture slide, fades), and main.js's window code against a stand-in window that replays those pictures. First thing to check on the church PC: load a real deck, wait for "NEXT SLIDE", and press Next a few times.

**New tool:** `python3 tools/check-redcast-screen.py` runs the real screen in Chromium (Playwright, no Electron) and checks the three fixes above. It needs `pip install playwright` and `playwright install chromium`. Together with `node tools/check-redcast-startup.js` and `python3 tools/check-slidedeck.py` (next-slide preview: 37 checks on real rendered pictures), run all three before handing over a build. Chromium was available in the build sandbox, so layout can be looked at with screenshots instead of guessed.

### 4.9 Thirteenth pass (2026-12-04): desktop launcher and Redcast screen only (the remote page was NOT touched)

1. **Countdowns are compact.** The Service starting look (both the minutes Countdown and Until service starts) is now 150 px tall instead of 280 (`COUNTDOWN_BOX_H` in `looks.js`). A saved countdown that still had the old 280 becomes 150 once; a height the operator picked is kept. The minutes countdown reads **MM:SS** (`05:00`); it always showed seconds, now the minutes are padded. Until service starts keeps `M:SS` / `H:MM:SS`.
2. **Saved websites (permanent).** Web page tab: **Save site** next to Load, and a **Saved sites** list with **Forget**. Kept in `localStorage.savedSites`, which `store.js` already mirrors to the settings file, so they survive closing and reopening Redcast. The long hint under the buttons is hidden on screens shorter than 820 px (its words are the Show it tooltip) to make room.
3. **Launcher refreshes itself after an update** (`launcher/lib/launcher.js`). After an app update, "Update all" or a rollback, the launcher checks GitHub again by itself (`refreshAfterUpdate`), so other updates, versions that were waiting for a newer launcher and the launcher's own update are current without pressing Check now. A check that was asked for while another was running is queued, not dropped. A card shows a green "Updated to x" note until the app is opened.
4. **Show it / Take it off** (Web page tab): when the page goes on, Show shrinks and Take it off grows and turns red; the pair keeps one total width, so it looks pushed across (`#webPair` in `styles.css`, `syncWebPair` in `app.js`). Reverses when the page comes off (also after CLEAR ALL).
5. **Tech error protection.** Press and release once (button arms, says HOLD 2 SEC, gives up after 5 seconds), then press and hold 2 seconds (amber fill grows, says KEEP HOLDING). Letting go early keeps it armed. Ending it is still one tap. Owner asked for this, so it is the one allowed exception to "no extra confirmations" for a button other than END. Only real mouse / touch / keyboard presses are guarded; the remote page presses the button from code, so it works exactly as before.
- Tests: `python3 tools/check-redcast-ui.py`, `python3 tools/check-redcast-screen.py`, `node tools/check-redcast-startup.js`, `node tools/check-launcher-update.js`. Not tried on a real PC, real GitHub or a real Electron window.

### 4.10 Audio tab and Bible translations page redesign (2026-12-04, desktop only)

- **Audio panel** has no tab button (it opens by double-clicking an audio bar; Close or Esc closes it). Layout: the microphone level bar runs across the top; below it **Input settings** (input volume with -1 / +1, Back to 0 dB, Smart set, audio delay, what the stream hears) on the left and **Also play video** on the right (a large toggle with its own label, plus the speaker volume). The Close button sits at the right end of the level bar's label row (the slide-up sheet used by the Livestream only layout has its own header). All element ids and handlers are unchanged.
- **Toggle switches** (`label.switch` in `styles.css`) replace the plain "Also play video sound" checkboxes in the Audio tab, Videos & Photos and Settings > Camera & sound. Same ids, same setting, they stay in step.
- **Bible translations page**: translations are grouped (Ready to use / Available to download), each a tile with initials, name, tags and a switch (red = showing in the Bible finder), plus a Find box. Behaviour (download, at least one stays on, saved list, usual / all) is unchanged.
- Tests: `python3 tools/check-redcast-ui.py` (sections 5 and 6).

### 4.11 Video controls, Send lighting, media area, External flow (2026-12-05, desktop only; remote.js and the phone page were NOT touched)

- **Playback service** (`apps/redcast/playback.js`, loaded before `app.js`; one instance, `playback`, made in `app.js` next to the players). It is the one place that knows what video is playing and that controls it: `state()`, `on(fn)`, `play / pause / resume / toggle / stop / restart / next / seek / setLoop`, and the same by name through `call('video.state' | 'video.play' | ...)`. Every command answers `{ ok, state }` or `{ ok: false, error, state }`. `pb.started` (set by Play, cleared by Stop / end / CLEAR ALL / loading another clip) is what makes a video "active"; it must also be on the Output or an external screen.
- **Remote bridge (desktop side only):** the `video.*` names are in `OPS` in `app.js` and `OPS.state` now carries `video`. The phone server's whitelist (`const OPS` in `remote.js`) does not list them yet, so the phone page cannot call them until that separate task adds the names.
- **Video controls while a video plays:** the progress (elapsed, bar, remaining; `#vidbar`) sits in the strip under the Output, in line with and to the left of the audio meters (on windows narrower than 1500 px it takes the place of the "On screen" chips); a red **STOP VIDEO** button (`#vbStop`) appears in the middle column under EXTERNAL. Both follow the video that is playing, not the one picked on the shelf, so they stay through photo picking and tab changes. The progress bar is display only (no accidental seeks on air). In the Videos & Photos Play box the big Play button turns into Pause on the left once that video is going, and the + Queue button turns into Stop in the same spot on its right (`.vplay.playing`; + Queue is hidden while it plays, the tiles on the shelf still have their own + Queue); "When it ends" is folded away. The Fade / Cut words do not nudge when pressed (the app-wide 1 px press nudge is switched off for them).
- **SEND lighting:** the Show-page SEND is lit only while Preview differs from the Output (it is no longer lit after a send just because a blank Preview would clear a lower third; the small text still says so). The SEND tooltip (Ctrl+Enter) was removed; the shortcut still works. The External SEND is lit only when something different from what is on that screen is chosen (a different source, a different video or photo; for a screen that is off, anything picked: `screenDiffers`, `s.picked`), otherwise gray.
- **Resize bar is on the External page, not the Show page:** in the External video / photo view (`#tvSplit`) drag the bar between the picture and the media list; the picture scales with the space (`fitTv`, automatic by default, 16:9 kept), double-click or Home resets, the size is kept (`tvPrevW`). The Show page has no drag bar.
- **External flow:** SEND (and Play to External, and Show on screen) open a closed screen by themselves and show the choice when its window is ready (`ensureScreenOpen`); Open / Close on the screen card still work. The page is short: Screens (a dot and ON / OFF for each, monitor names without size or position), Show (six small buttons, no sub-text), SEND with a **Fade / Cut** slider (`#fadeSeg`, a thumb that glides across with no bounce or stretch; kept as `extFade`), and one sound switch. Fade melts the old picture away over 0.7 s, Cut replaces it at once; Fade applies to pictures (video, photo, web, Output, Preview), going to Black or the test pattern is always a cut.
- Tests: `python3 tools/check-redcast-media.py`, `node tools/check-playback-service.js` (plus the earlier ones).

## 5. Things the owner does NOT want

- No service plans, workshops, or anything that needs preparing ahead of time.
- No visible pre-flight checklist, status lights, or technical screens for the operator.
- No changes to how the launcher / apps auto-start (item 2).
- No remote access from the internet for now (local network only).
- No "restore settings", "service mode", offline Bible, or YouTube-refresh features.
- No pre-service video or slideshow loop.
- No extra confirmations except on END.
- No UI that adds decisions for older volunteers.
- No song lyrics library (the slideshow covers songs).

## 6. Open questions (ask the owner before building)

**Sermon clip**
- Grace period: BUILT AS 15 SECONDS (a guess, one constant `GRACE_MS` in `sermon.js`). Owner to confirm or give a number.
- Stream ends while still on the Sermon preset: BUILT to end the sermon at that moment. Confirm.
- Sermon preset never used: BUILT to save nothing extra. Confirm.
- Operator sees nothing when a sermon is cut (files just appear in the stream's folder). Confirm.

**Remote control page**
- Which device is it for (phone, tablet, laptop)? Not answered yet. Built to work on a phone first (big buttons, one column), and it also works on a tablet or laptop.
- A 4-digit PIN is now built in (see 4.3). Is the church Wi-Fi private (staff only)? A PIN on a shared guest Wi-Fi is still only a light lock.
- **Redcam's own address is still open.** Redcam listens on port 8080 for the whole network, as it did before. The remote page's PIN only protects the page and the Camera tab; someone who types `http://<church PC>:8080` can still reach Redcam without a PIN. Should Redcam be locked to the church PC only (the remote page's Camera tab would keep working)? Not changed yet because it could break how you open Redcam from another device today.
- Should START / END stream be added to the page (END would still ask "are you sure?"), and the Web page / slideshow controls?
- Windows may ask once to allow Redcast through the firewall for private networks. That must be allowed for the page to open from another device.
- Later, if it is ever opened to the internet, it will need a password / PIN and a safe way to connect. Not needed now.

**Audio controls (from the first live test): BUILT in the ninth pass, see 4.6.** Earlier proposal kept for reference:
- Proposed, not built: double-clicking an audio bar opens an **expanded audio panel in the bottom section** (the dock) with a big volume slider, every volume control for that source, a level meter with coloured zones (normal, warning, clipping) and an **audio delay** box. The delay would shift the sound LATER by a number of milliseconds (0 to 1000, in steps of 10 or by typing), so the sound can be lined up with a picture that arrives late (for example through a capture card). It would use a delay in the audio path, apply to the stream and the recording together, and be remembered per source. Waiting for the owner to confirm: is delaying the sound the right direction, and is that panel what was meant (and which audio bars exist today: microphone, camera audio, video sound)?

**Bible translations (from the first live test): DONE, see 4.7.** Earlier note:
- EHV and NIV were requested. See the ninth pass in 4.6: no legitimate feed found. Waiting on the owner: ask the Wartburg Project for permission and a text file (EHV), and decide about NIV (API.Bible Starter plan with the church's own key, after checking the NIV terms).

**Background check (item 1)**
- What counts as a "bigger issue" worth alerting the operator about (for example camera missing, audio missing, no internet, disk nearly full)? Needs a short list from the owner. Keep the alert wording simple and calm.

**Other**
- Countdown-to-zero camera-only: built to apply to BOTH the hand-started Countdown and "Until service starts" (the spec says both). Tell me if it should be only "Until service starts".
- Note: if "Until service starts" is put up within 30 minutes after the set start time, it counts as zero and clears right away.

## 7. Not yet decided (backlog)

Raised earlier, still waiting on a yes or no. **Do not build without asking.**

**Update 2026-11-28:** these old backlog items are now done or settled, ignore them below: improvement 8 (low disk warning, built), 24 (camera online status, already exists), feature 18 (viewer count, built), 23 (volunteer mode = existing Layout B), 6 to 9 (song lyrics: covered by the slideshow, decided not to build).

**New top 30 ideas (2026-11-28), in my suggested order. Still not decided, ask before building.** S, M, L = rough size.
Protect the stream: 1 background check (decided, waiting on the owner's list of what counts as a bigger issue) M; 2 keep the PC awake while live (no sleep or screensaver) S; 3 silent-audio alert S; 4 "forgot to go live" gentle reminder at the service start time S; 5 stream health in plain words S; 6 remember last devices S; 7 private test stream M; 8 send-logs button S.
On screen: 9 big ON AIR indicator S; 10 smooth preset speed (slow moves while live) S; 11 SEND cut or fade S; 12 forgiving verse entry S; 13 auto-fit text M; 14 verse queue and history M; 15 church logo in a corner (always on, toggle) S; 16 saved web links, one tap S; 17 announcement slides M; 18 automatic "Live now" lower third S; 19 second translation under a verse S; 20 sermon notes slides M; 21 Stream Deck / hotkeys M.
Remote page: 22 Start / End stream from the phone (hold to end) S; 23 web page and slideshow controls on the remote (load, show / take off, previous / next, corner) M; 24 alerts bar that mirrors Redcast's problems S; 25 mute / unmute the stream audio S; 26 "Stream camera" dropdown M; 27 camera scenes grid with thumbnails M.
After and extras: 28 after-service report M; 29 sermon clip upload M; 30 set the YouTube thumbnail automatically at stream start M.

**Improvements:** 4 remember last devices, 8 low disk space warning, 14 big ON AIR indicator, 15 panic button, 16 SEND cut / fade, 17 forgiving verse entry, 18 auto-fit text, 19 stream health display, 20 private test stream, 21 smooth preset speed, 22 preset thumbnails, 23 lock PTZ while live, 24 camera online status, 25 repo cleanup (`.local-data/`, `.local-data-releases/`, bundled `runtime/`, `__pycache__` should not be in git; check `.gitignore`).

**Features:** 3 (partly covered by 4.1), 4 saved scenes, 5 announcement slides, 6 to 9 song lyrics library, 10 verse queue, 11 multiple translations, 12 sermon notes, 13 verse history, 14 auto "Live now" lower third, 15 chat on screen, 17 post-service upload, 18 viewer count, 19 silent-audio alert, 20 camera auto-switch rules, 21 Stream Deck / hotkeys, 23 volunteer mode, 24 send-logs button, 25 after-service report.

## 8. How to work with the owner

- The owner types fast and informally (typos are common). Read generously, and ask if unsure.
- The owner prefers short, clear answers and decides item by item.
- Before changing existing behavior, check the real code. Do not assume.
- Keep changes small. Match the existing code style.
- When a decision is made, **update sections 3 to 7 of this file**.

## 9. Known facts about the code (verify before relying on them)

- `apps/redcast/main.js`: Electron main process. IPC handlers for capture, displays, media, lower thirds, ffmpeg, streaming (`stream:start`, `stream:chunk`, `stream:stop`), YouTube (`yt:*`), Bible (`bible:fetch`), recordings, logs.
- `apps/redcast/app.js`: the main UI logic (about 2,400 lines). Settings still use `localStorage` in the code (`settings`, `camPrefs`, `layout`, `cards`, `screenPrefs`, `recDir`, look keys), but `apps/redcast/store.js` (loaded first in `index.html`) mirrors ALL of `localStorage` into `redcast-settings.json` in the app's data folder (`%APPDATA%/church-switcher-poc/`). On start the file is loaded first and wins. Changes are saved about 1 second after they happen, and again when the window closes. First run after the update copies the existing browser settings into the file. Main process handlers: `settings:load` / `settings:save` in `main.js`, exposed in `preload.js`. No message is shown to the operator. Any new setting that uses `localStorage` is saved automatically.
- `apps/redcam/app.py`: Flask routes for presets (`/api/presets/<n>/recall`, `/save`), PTZ (`/api/ptz/move`, `zoom`, `focus`, `stopall`), `/api/hotkey/<n>`, and END-stream (`/api/endstream/*`). Preset recall is the natural place to hook the sermon start / end.
- `apps/redcam/tracker.py`: auto-tracking engine (VISCA over network, OpenCV).
- `.local-data/settings.json` is a launcher file (`startup`, `repo`, `screens`). It is not the Redcast settings file.
- Windows is the target (`.bat`, `.ico`, `.exe`).
- **Stream auto reconnect / resume (item 3)**, all in `apps/redcast/app.js` (look for `quietReconnect`, `tryReconnect`, `resumeAfterRestart`, `finalizeEnd`):
  - If the stream drops by itself (YouTube or own stream address only, not record-only or test file), Redcast quietly tries again every 5 seconds with the same address / key, for up to 36 tries (3 minutes, the owner's choice). The YouTube broadcast is kept, not ended. The button stays on STOP and the only text is a small "Connection lost. Reconnecting..." line. Each reconnect makes a new backup recording file, and when the stream finally ends the pieces are joined into one `...-joined.mp4` (pieces deleted only after the join works). With a backup copy running, ffmpeg does not stop when the internet drops, so `main.js` watches for the tee error line and ends ffmpeg itself to trigger the reconnect.
  - If it gives up, or the operator presses STOP, it ends as before (broadcast ended, the old "stopped unexpectedly" banner on give-up).
  - If the app or its screen restarts mid-stream, Redcast saves a small note (`resumeStream`, refreshed every 10 seconds, saved to the settings file) and on the next start, within 3 minutes and with the camera ready, goes live again with the same broadcast and no questions. A normal close removes the note, so closing the app on purpose never resumes. If it cannot resume, the old "press START STREAM" banner shows.
  - Open question: the resume-after-restart window (3 minutes) is still my guess. Owner to confirm.
- **Seventh pass (4.5)**: see section 4.5 for where each piece lives. Redcast `app.js` has `camLostNow`, `startCamera(quiet)` / `startCameraNow`, `checkDisk`, `pollViewers`, `refreshRemoteInfo`, `webCornerRect`; `main.js` has IPC `cam:release`, `disk:free`, `yt:viewers`; `yt.js` has `viewers()`; `remote.js` reads `#p=PIN` from the address and shows the viewer tag. Redcam `tracker.py` has `redcast_priority()`, `yield_device()` and the `/api/video/release` route.
- **Shared camera (4.4)**: Redcast `camshare.js` (started from `main.js` with `camshare.listen()`), port 8767, loopback only. The screen answers `camshare:status` (through the generic `remote:reply`) and, while `camshare:want` is true, sends a 640x360 JPEG from the raw `video` element about every 66 ms with `camShareFrame` (`app.js`). Redcam: `RedcastCap` and `_open_device(-2)` in `tracker.py` (the tracker loop treats `-1` as IP snapshots and anything else as a device), routes `/api/redcast/status` and `/api/redcast/stream` in `app.py`, `redcastTick()` and the `#redcastArt` picture in `index.html`. `videoDevice` is now clamped to `-2..31`.
- **Remote control page (4.3), second version**: the page is built from `apps/redcast/remote.js` (written inline). Routes: `GET /` (public, just the page), `POST /remote/login` (PIN, sets an HttpOnly cookie that is a hash of the PIN and a per-run secret; per-IP lockout), then with the cookie only: `GET /remote/snapshot.jpg`, `GET /remote/state`, `POST /remote/do` {op, args} with ops state, clear, tech, card, message, verse, play, stopvideo (anything else refused). Every other path with a valid cookie is passed through to Redcam on `127.0.0.1:8080` (`/cam/` becomes `/`), because Redcam's page uses root paths like `/api/...`. The screen side is in `app.js` (the `OPS` table next to `remote:call`): it reuses `showCardNow`, `sendItemNow`, `addName`, `addVerse`, `followLiveVerse`, `playTarget`, `selectClip` + `goLive`, `stopPlayback` and clicks the real CLEAR ALL / TECH ERROR buttons. IPC: `remote:reply`, `remote:setPin`, `remote:address`; events `remote:snap`, `remote:call`. The PIN is `localStorage.remotePin`. Older notes follow: `apps/redcast/remote.js` (started from `main.js` with `remote.listen()` in `app.whenReady`). Listens on `0.0.0.0:8766` (all network cards, local network only, no internet, no password). Routes: `GET /` (the page, written inline in `remote.js`), `GET /snapshot.jpg` (asks the screen for a 640x360 JPEG of `liveCanvas` through `remote:snap` / `remote:frame`, 1.5 second time-out), `POST /cmd` with `clear` or `tech` only (anything else is refused). The screen handles `remote:cmd` in `app.js` by clicking the real CLEAR ALL / TECH ERROR buttons, so the behavior is identical to pressing them. The camera part is an iframe to `http://<same host>:8080/`; Redcam already listens on `0.0.0.0` (`app.run(host="0.0.0.0")`), so Redcam itself needed no change. If port 8766 is busy the page simply does not start (one line in the log). IPC added: `remote:frame`, `remote:address`; events `remote:snap`, `remote:cmd` in `preload.js`.
- **Sermon clip (4.2)**:
  - Redcam (`apps/redcam/app.py`): new setting `sermonPreset` (0 = none), chosen in Redcam Settings under Camera as "Sermon scene". `notify_preset()` is called when a scene is recalled (UI) or the tracker switches scenes. It tells Redcast "start" when the sermon scene becomes current and "end" when any other scene does, by POST to `http://127.0.0.1:8765/sermon`. Joystick, zoom and focus never call it. `GET /api/sermon/state` lets Redcast check at stream start if the camera is already on the sermon scene.
  - Redcast (`apps/redcast/sermon.js`, hooked from `main.js`): listens on 127.0.0.1:8765 only. Notes the sermon times against the recording clock, keeps them in `.sermon-session.json` in the stream's folder (survives reconnects and restarts), and when the stream ends cuts the parts out of the full recording with ffmpeg stream copy, joins them in order, and makes the MP3 (needs `libmp3lame` in the bundled ffmpeg; if missing, only the video is made).
  - **One folder per stream** now: each stream makes `<recordings folder>/Redcast <date-time>/` holding the full recording, `Sermon.mp4` and `Sermon audio.mp3`. This changes where all recordings go (they used to sit loose in the recordings folder).
  - Cut start may be up to about 2 seconds early (cut snaps to the video's keyframes, which come every 2 seconds). Timing is from the moment video starts flowing, so expect a second or so of error.
