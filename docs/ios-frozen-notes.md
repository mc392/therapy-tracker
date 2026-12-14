# iOS wrapper - the rules as they stood when it was frozen (Dec 2026)

Moved here verbatim from `CLAUDE.md` when development went web-first. **None of this constrains a
change to the web app while `package.json` `"groundwork.iosFrozen"` is `true`.** Read all of it
before reviving the iOS build: set the flag to `false`, run `npm run check`, and fix every
warning it printed while frozen. Full mechanics are in `docs/ios-native.md`.

**Also removed since the freeze (Dec 2026): the paywall.** The JS half of StoreKit (`window.GWPlusNative`)
was deleted from `index.html` with the rest of GroundWork Pro. The Swift methods (`plusStatus`,
`plusPurchase`, `taxPurchase`, ...) are still in `GroundWorkNativePlugin.swift` with nothing calling
them. Remove them, or rebuild the JS side, before any future iOS release.

## Native iOS wrapper (Capacitor, added Aug 2026)

> **Pushing to GitHub updates the website, not the iPhone app.** The web app deploys to
> Pages on every push; the iOS app bundles a *copy* of it (`ios/App/App/public`, gitignored,
> rebuilt by `npm run sync`) that only changes when someone cuts a build. `npm run release`
> bumps the build number, syncs and tags; pushing that tag runs `.github/workflows/testflight.yml`.
> Full detail - including the App Store Connect secrets it needs - in **`docs/releasing.md`**.
> Capacitor 8 uses SwiftPM, so there is **no `.xcworkspace`**: build `ios/App/App.xcodeproj`,
> whose `App` scheme is checked in under `xcshareddata` precisely so CI can find it.

The iOS app is **this same `index.html`**, not a fork - `webDir` points at `TherapyTracker-web/`
itself and `ios/App/App/public/` is a gitignored copy rebuilt on every sync. Full detail in
**`docs/ios-native.md`**; the parts that constrain editing this file:

- **One guarded block at the end of `index.html` holds everything iOS-specific.** It returns
  immediately unless `Capacitor.isNativePlatform()`, so the PWA is byte-for-byte unaffected.
  It **wraps** `download()`, `printReceipt()` and `VIEWS.settings` rather than reimplementing
  them, which is what keeps the two builds in step - but it also means **renaming any of those
  silently breaks a native feature while the web app carries on working perfectly.**
  `npm run check` asserts every name it reaches for; run it before pushing a rename.
- **`receiptHTML()` was split out of `printReceipt()`** so the native side can render the same
  markup to a real PDF. Keep it returning `{html,num}` - the native layer names both.
- **`.webonly`** hides copy that only makes sense in a browser tab (currently the "Add to your
  Home Screen" line). Mark, don't delete.
- **Device-only settings are `tt_lock`, `tt_lock_grace`, `tt_notify` in localStorage, never in
  `S`** - `S` travels in backups, and restoring onto another phone must not change that phone's
  lock.
- **`sw.js` is skipped on native** (service workers do not register on Capacitor's scheme and the
  bundle is already local) and pruned from the copied app, along with `icon-ideas/`.
- **Two Swift files are wired by `scripts/add-native-plugin.mjs`**, not one:
  `GroundWorkNativePlugin.swift` (the `@objc` surface, including `haptic`) and `GroundWorkRecordsFolder.swift` (the
  records folder's bookmark and file IO). Adding a third means adding it to that script's `FILES`
  list, and `npm run check` asserts both are in the Xcode target.
- **Each target carries a `PrivacyInfo.xcprivacy`** (Sep 2026) - the app's for `UserDefaults` and
  file dates in `GroundWorkRecordsFolder.swift`, the Watch's for `UserDefaults` in
  `SessionTimer.swift`. Both declare no tracking and **no collected data**, which must stay in step
  with the store's "Data Not Collected" label. **Using another required-reason API means adding
  it to the manifest first**, or the upload is flagged ITMS-91053. `scripts/add-privacy-manifest.mjs`
  wires them into each target's Resources phase on every sync; `npm run check` asserts it, and
  that `Info.plist` keeps `ITSAppUsesNonExemptEncryption = NO` (WebCrypto is the OS's own
  cryptography, so builds skip the export-compliance question).
- **iPhone AND iPad: `TARGETED_DEVICE_FAMILY = "1,2"`, chosen 26 Sep 2026** - `package.json`
  `"groundwork": {"ipad": true}` is the switch and `npm run check` fails if the Xcode project
  disagrees with it. **Apple never lets a shipped app drop iPad support**, so once a version with it
  is released the flag cannot go back to `false`. What makes it work: the iPad gets the
  `min-width:900px` sidebar layout; `sharePDF` and the records-folder picker already set a popover
  `sourceView`/`sourceRect` (without one, an iPad crashes on present - any NEW sheet or picker
  presented from Swift must set one too); and the native block says **"iPad" on an iPad** - one
  MutationObserver swaps "iPhone" for "iPad" in on-screen text (never `iPhone/iPad`), because the
  copy names the phone ~50 times. iPadOS's WKWebView reports a Mac user agent, so an iPad is
  detected as `iPad` in the UA **or** a Mac UA with `maxTouchPoints > 1` (`data-device="ipad"`).
  **`npm run test:ipad`** (11 checks) - verified to fail (5 of 11) with the rule off. Screenshots:
  `--size ipad` on both render scripts (2064x2752, the 13" size App Store Connect requires).
- **The launch runbook is `docs/app-store-launch-guide.md`** - status, the store copy to paste
  (character-limit checked) and reviewer notes. App Store screenshots come from
  `scripts/render-store-screenshots.mjs` (real app, synthetic practice, fake phone), and the
  captioned promotional set from `scripts/render-store-promo.mjs` (headline + the untouched screen
  in a phone frame; a paid screen carries a Pro / tax-year tag; Nunito vendored in
  `scripts/assets/` under the OFL); the website
  carries `support.html` and a demo backup at `demo/` for App Review, which `prune-public.mjs`
  keeps out of the iOS bundle. **Terms no longer describe the app as beta** - Guideline 2.2.

### The records folder (Sep 2026) - where the data actually lives on iOS
**The counsellor picks a folder, normally in iCloud Drive, and every save is rewritten into it.**
The same idea as GroundWork Notes, which has always kept records in a folder the counsellor owns;
the point is that there is nothing to remember. Settings › This iPhone › *Where your records are
saved*. Native half is `ios/App/App/GroundWorkRecordsFolder.swift` (document picker +
security-scoped bookmark + coordinated IO); full detail in **`docs/ios-native.md` § The records
folder**.

- **It is NOT a rewrite of the store and NOT sync.** `S` is still one object read synchronously
  from IndexedDB on every render; the folder holds the durable copy. Export/Restore are untouched
  and are still how records move between devices - "Multi-tab / multi-device writes" below is
  unchanged.
- **The folder is never overwritten blind, and WHO wrote it is recorded, never inferred.**
  `checkFolder()` reads `.GroundWork-writer.json` - a hidden marker beside the records naming the
  device that last wrote them (`tt_folder_device`). Its own id is never a conflict however the
  dates have drifted; a different id always is. A marker is written **after** the records, never
  before: one claiming this device over somebody else's records is what would let the next save
  overwrite them. A conflict pauses folder writes (`_folderHeld`) and asks which copy wins;
  IndexedDB saving carries on regardless, so "Decide later" loses nothing.
  - **This replaced a modification-date comparison, which was wrong twice over** and asked "two
    copies of your records?" on every launch of a phone that was the only writer (Sep 2026).
    **iCloud restamps** a file when it uploads, so the date read back is not the date written; and
    **the WebView is suspended on backgrounding** - `flushAutoBackup()` fires, the native write
    lands on its own queue, and iOS suspends JS before the continuation that records the write can
    run. Both leave a date this device cannot account for. Don't reintroduce an mtime test; the
    marker is the answer and the mtime is only ever wording for the sheet.
  - **No marker + this device has written here before = adopt it and stamp one.** That is the
    one-time migration for folders written before markers existed, and it is why the fix does not
    ask everybody once more. A folder this device has *never* written to still asks - that is the
    new-phone case, which is the whole point.
- **A failed folder write falls back to the Documents copy.** `retireDeviceCopy()` runs only after
  a folder write has landed, and `tt_autobk_retired` is cleared the moment one fails. A save that
  cannot reach the folder must never be a save with no copy at all.
- **`markBackedUp()` is called only when the folder is in iCloud Drive** (`RecordsFolder.isInICloud`,
  which answers no whenever it cannot tell). That is the one change to the manual-backup nag, and
  the whole point of the feature. A folder under "On My iPhone" is not off this phone, so the
  reminder stays on and the card says why.
- **Reading back goes through `importFromText()`** - `importJSON()` minus the file input, split out
  for exactly this. Same passphrase prompt, same `validateImport`, same two tiers of
  `restoreConfirm`. Never add a shortcut past it.
- The offer to pick a folder is made **once** (`tt_folder_asked`), 5s after launch, to somebody
  with 3+ sessions - deliberately not a setup-wizard step.
- **`npm run test:folder`** (`scripts/check-records-folder.mjs`) drives all of it in a real browser
  with a fake Capacitor, 36 assertions including the conflict → restore → resume path, all
  three marker cases, and (Sep 2026) the calendar-file routing that shares its fake phone. Needs
  `npm i --no-save playwright`. **The Swift has never been compiled** - same caveat as the watch
  app; `npm run check` asserts the two halves still name the same methods.

### Automatic backups on the phone (Aug 2026) - the fallback since Sep 2026
What an iPhone with **no records folder chosen** gets, and what comes back if the chosen folder
stops answering. Desktop Chrome/Edge auto-saves an encrypted backup silently through the File
System Access API; that API does not exist on iOS, so behind the native guard **every `commit()`
also writes a copy into the app's Documents folder**, 2s debounced:
- `backupPayload()` (near `exportJSON`) is now the **single** backup envelope - `exportJSON`,
  `encPayload` and the native auto-backup all build their file from it. Adding a field in one
  place is the whole point; don't reintroduce a second literal.
- **`encReady()` decides per write.** Passphrase set → `encPayload()` → `GroundWork
  auto-backup.enc.json`; otherwise the plain payload → `GroundWork auto-backup.json`. A change of
  mode deletes the superseded *live* file, or yesterday's readable copy would sit in Files
  forever. The dated copies are deliberately left - they are restore points that cannot be
  re-encrypted, and they age out within a week anyway.
- **Rotation**: at most once a day (`tt_autobk_day`) a dated copy goes to
  `auto-backups/GroundWork YYYY-MM-DD.json`, pruned to the newest 7. Daily, not per-save - seven
  copies from one afternoon are seven copies of the same afternoon.
- **It never toasts and never blocks.** `nativeAutoBackup()` returns a boolean and logs; only the
  Settings › This iPhone › "Back up now" button speaks. The `commit` wrap passes the original's
  `true`/`false` straight back, so a failed IndexedDB write still raises `#saveBanner` and a
  failed backup can neither block nor mask it. Last outcome is in `tt_autobk_status`.
- **`flushAutoBackup()` runs on backgrounding.** iOS suspends the WebView, and a pending 2s timer
  suspends with it - logging a session then putting the phone straight down is exactly the case
  this exists for.
- **`markBackedUp()` is deliberately untouched by this path.** A copy on the same phone is no
  protection for someone with iCloud Backup off, so the manual-export nag is unchanged; the banner
  detail line only appends "(an automatic copy is kept on this iPhone)". A *records folder in
  iCloud Drive* is the only thing that answers that nag.
- `UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace` in `Info.plist` are what make that
  folder visible in the Files app. Without them the files exist but nobody can reach them.

### The watchOS app (Sep 2026) - a timer, and nothing else
> **HELD BACK FROM 1.0 (26 Sep 2026).** `package.json` `"groundwork": {"watchApp": false}` is the one
> switch: off, `add-watch-target.mjs` adds nothing, `add-privacy-manifest.mjs` skips the watch
> manifest, and `npm run check` **fails if the target is in the Xcode project** - so it cannot ship
> by accident. The target was taken out by reversing `f270a2a`'s project changes (verified: the
> project file equals its pre-watch state plus the records-folder file, the app's privacy manifest
> and the build number). Reasons: never tried on a real watch, and a build carrying it makes App
> Store Connect demand Apple Watch screenshots. Everything below still describes the code, which is
> kept. To bring it back: set the flag `true`, `npm run sync`, and add Watch screenshots.

`ios/App/GroundWorkWatch/` is a SwiftUI watch app embedded in the iPhone app. It times a
session and taps the wrist at ten minutes left and at time. **It is the first code here that
is not the web app**, which is only tolerable because it owns no logic and no data - no
`derive()`, no `S`, no client anything. Two integers and a date. Nothing syncs in either
direction; stage 2 is sketched in `docs/watchos-companion-ideas.md`, mechanics in
`docs/ios-native.md` § The watch app.
- **The end date is the state; nothing counts down.** watchOS suspends the app the moment the
  wrist drops, so every figure derives from `Date()` against `endsAt`, and the digits are drawn
  by `Text(timerInterval:)` / `ProgressView(timerInterval:)`, which keep counting unaided. A
  decrementing counter would stop with the app and look fine doing it.
- **The taps are local notifications, scheduled at Start.** A `Timer` in a suspended app does
  not fire and the tap *is* the feature. The `Timer`s that do exist only flip the screen from
  counting down to counting up, and are allowed to be late - `refresh()` recomputes from the
  dates on wake.
- **`AppDelegate` exists only to present a notification while the app is frontmost**, which
  watchOS otherwise suppresses - without it the one person who gets no tap is the one looking
  at the timer. It plays the haptic itself and returns `[.banner]`, never `[.sound]`, so there
  is no second tap to collide with.
- **The session length lives in the watch's own `UserDefaults`, not in `S`.** A
  `settings.sessionMins` on the phone was considered and dropped: with no sync it would be a
  setting that changes nothing. It becomes the phone's to own when the phone can push.
- **`scripts/add-watch-target.mjs` wires the target**, idempotently, from `npm run sync` - same
  reason as `add-native-plugin.mjs`. `npm run check` asserts the target, all four Swift files
  being compiled, the embed phase, the build dependency, and that the watch's
  `WKCompanionAppBundleIdentifier` still matches `capacitor.config.json`'s `appId`.
- **`CURRENT_PROJECT_VERSION` / `MARKETING_VERSION` are literal in the watch target's build
  settings**, because `release-ios.mjs` bumps them by regex and a watch build number that has
  drifted from its host is rejected at upload.
- Accent is `#5C7A6D` - the header's darker sage, not the icon's `#6A8B7C`, because the Start
  button is white text on it. Same contrast rule as the header gradient.
- **None of it has been compiled** - written without Xcode. See the checklist at the end of
  `docs/ios-native.md` § The watch app.

