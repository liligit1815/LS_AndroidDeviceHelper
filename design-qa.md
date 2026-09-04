# Design QA — LS_AndroidDeviceHelper UI Prototype

## Validation scope

- Design source: `/home/lili/.codex/generated_images/01a04717-a5ab-7212-baf3-d56be1b71429/exec-e34d8131-ef02-4a44-8dff-18fd8e679421.png`
- Implementation: `/mnt/e/ls_androiddevicehelper/ui-prototype/src/App.jsx`
- Styles: `/mnt/e/ls_androiddevicehelper/ui-prototype/src/styles.css`
- Final comparison evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/qa-comparison-final.jpg`
- Comparison viewport: 1487 × 1058 for both the reference image and live implementation iframe
- Default state: light theme, NX809J selected, ADB authorized, no active task, one recent result

## Comparison history

### Pass 1

- Finding P1 / layout and surfaces: the initial implementation used multiple rounded information and action cards while the selected direction used a flatter continuous workspace.
- Impact: the extra card boundaries weakened the source design's hierarchy and produced a denser dashboard character.
- Fix: removed the device hero and information card shells, restored the two-column row table, made projection the single solid-blue primary action, and converted 9008 into the source-aligned outlined risk row.

### Pass 2

- Finding P2 / navigation density: settings was positioned in the footer and could visually approach the connection/version status at the 720 px desktop height.
- Fix: moved settings into the main navigation sequence and kept only connection/version state at the bottom.

## Final fidelity review

- Layout: four-column desktop composition, divider positions, flat main workspace, right task rail, action order, and risk section follow the selected direction.
- Typography: system UI font stack, compact Chinese desktop scale, bold device title, muted metadata hierarchy, and truncation rules are present.
- Color: glacier-white surfaces, ice-blue selected and primary states, green connection state, and restrained red risk state are tokenized.
- Assets and icons: generated LS logo asset is used; all functional icons use one Tabler outline family. No placeholder ASCII, custom SVG, or CSS illustration substitutes are used.
- States: selected/offline devices, loading/success task states, disabled high-risk confirmation, modal overlays, toasts, theme states, and focus-visible controls are implemented.
- Accessibility: semantic buttons, headings, dialogs, labels, alt text, keyboard focus indicators, disabled states, and adequate high-level contrast are present.
- Viewport resilience: at 1280 × 720 the shell has no horizontal overflow; the main content uses a dedicated vertical scroll area and the task rail remains visible.

## Interaction verification

- 9008 modal opens from the risk row.
- 9008 execution remains disabled until both the acknowledgement checkbox and the exact risk phrase are completed.
- APK modal exposes five install options and creates a visible progress/success task.
- Projection modal opens, starts a running projection task, and changes the main action to “结束投屏”.
- Primary navigation opens module states and returns to the device overview.
- Browser console warnings/errors: none.

## Browser annotation iteration

- Brand annotation: replaced the two-line “Glacier Device Workspace” lockup with the exact requested `AndroidDrviceHelper` name. At the 1280 px validation viewport, rendered width and scroll width are both 138 px, so the full name is visible without clipping.
- Device annotation: moved the device selector out of the vertical column and into a horizontal tab row beneath the title bar. NX809J and NX709J selection states switch the main content correctly.
- Task annotation: added a right-facing collapse control. The expanded 286 px task panel collapses into a 48 px right rail and can be expanded again; the main workspace grows from 762 px to 1048 px without horizontal page overflow.
- Final annotation screenshot: `/mnt/e/ls_androiddevicehelper/ui-prototype/annotation-update-final.jpg`.
- Collapsed state screenshot: `/mnt/e/ls_androiddevicehelper/ui-prototype/annotation-update-collapsed.jpg`.
- Final browser console warnings/errors: none.

## Module expansion iteration

- Replaced the former navigation placeholders with reviewable workspaces for ADB, Fastboot, 9008,投屏 and 设置.
- ADB exposes APK installation, reboot targets, and the explicit ADB service-conflict recovery entry.
- Fastboot exposes Bootloader/Fastbootd tabs, image selection, partition input, slot selection, and the disabled-until-file-selected flash action.
- 9008 exposes the 35-model supported-device state, Programmer verification copy, backup/partition/package tabs, SHA-256 output copy, and the non-cancellable high-risk warning.
- 投屏 exposes the scrcpy session summary and opens the existing quality/audio/clipboard modal.
- Module evidence screenshot: `/mnt/e/ls_androiddevicehelper/ui-prototype/module-workspace-final.jpg`.
- Default-state source comparison after expansion: `/mnt/e/ls_androiddevicehelper/ui-prototype/qa-comparison-modules.jpg`.

## Latest annotation iteration

- Window controls now live in the right side of the horizontal device bar. Their 286 px desktop width is driven by the same layout variable as the expanded task rail, so the two functional regions stay equal; the compact breakpoint uses the same shared variable at 252 px.
- Removed the standalone 投屏 item from primary navigation and placed the 投屏 card inside the ADB workspace. The device overview shortcut remains available for the high-frequency start action.
- Rechecked the live preview after a clean dev-server restart: navigation contains 设备、ADB、Fastboot、9008、设置; ADB exposes 应用安装、设备重启、设备投屏、ADB 服务; Fastboot and 9008 workspaces expose their mode/tab controls; the task rail still collapses and expands.
- Latest browser-rendered ADB evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-annotation-adb-final-light.png` at 1280 × 720. The top-right region and expanded task rail both measure 286 px and share the same left edge; opening the 投屏 card produces the `开始设备投屏` dialog.
- Clean preview console contains only expected Vite/React development messages; no application warnings or errors were observed.

## Build verification

- `npm run build`: passed.
- `npm run test:sites`: 4 passed, 0 failed.

## 9008 partition scan iteration

- Added the post-Firehose GPT scan state with per-LUN partition groups, exact default-selection summaries, mutable exclusions, non-readable rows, sizes, start sectors, and a disabled non-cancellable backup state.
- Browser evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/9008-partition-scan.png` at 1280 × 720, light theme, NX809J mock EDL device, two LUNs and six visible partitions.
- Verified interaction path: supported model confirmation → EDL association → Programmer handshake → Firehose facts → GPT scan → opt-in `userdata` → four-partition backup → completed session result.

## 9008 dynamic-super and partition-flash iteration

- The backup table now exposes parsed dynamic-super logical partitions beside physical GPT partitions and enforces physical `super` / logical-partition mutual exclusion.
- The partition-flash tab requires the current Firehose verification token and GPT scan and now accepts both physical GPT partitions and dynamic-super logical partitions. Physical targets use QIL `--send-image`; logical targets generate a multi-extent rawprogram from current liblp metadata. Raw images retain sector file offsets, sparse RAW/FILL runs are materialized, and sparse DONT_CARE ranges remain unwritten.
- Non-cancellable execution state is explicit (`正在刷入，禁止取消`); failures invalidate the current 9008 read/write context and instruct the user to long-press power to restart.
- At the 1280 px browser viewport, the top-right controls and expanded task rail both measure exactly 286 px with the same left and right edges. Primary navigation contains only 设备、ADB、Fastboot、9008、设置; the scrcpy entry is verified inside ADB.
- Full automated suite: 36 passed. Production build: passed. Browser console warnings/errors: none.

## Current annotation verification — device bar and ADB projection

- Source visual truth: `/mnt/e/ls_androiddevicehelper/ui-prototype/annotation-devicebar-controls.jpg` (1280 × 720, DPR 1, light theme, device overview, expanded task rail).
- Browser-rendered implementation: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-adjustment-current.png` (1280 × 720, DPR 1, same state).
- ADB workspace evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-adjustment-adb.png` (1280 × 720, DPR 1, light theme).
- Compact-width evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-adjustment-narrow.png` (1100 × 800, DPR 1).
- Combined full-view comparison: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-adjustment-comparison.png`; focused region comparison was unnecessary because the two requested changes are visible at full-view scale and were also measured from their live layout boxes.
- Layout result: at 1280 px the device-bar control region and expanded task rail are both 286 px and share identical left/right edges; at 1100 px both resolve to 252 px. The page has no horizontal overflow, and the two device names retain their full values in tooltips while secondary labels progressively hide only when space is constrained.
- Navigation/content result: primary navigation contains only 设备、ADB、Fastboot、9008、设置. The ADB workspace contains one visible 设备投屏 card with USB / wireless, audio, control, and clipboard descriptions; no standalone 投屏 navigation item remains.
- Interaction result: task rail collapse/expand works; the collapsed rail is 48 px and restores correctly. ADB navigation opens the expected workspace.
- Required fidelity surfaces: Segoe UI/system typography, spacing rhythm, ice-blue/white color tokens, the existing LS raster logo and Tabler icon family, and all app-specific Chinese copy remain consistent with the selected direction.
- Browser console warnings/errors: none.
- Automated suite: 56 passed, 0 failed. Production build: passed.

## 2026-08-31 final annotation pass

- Source visual truth: `/mnt/e/ls_androiddevicehelper/ui-prototype/annotation-devicebar-controls.jpg` (1280 × 720 pixels, light theme, device overview) plus the user's two browser annotations requesting a shared right-rail width and moving 投屏 into ADB.
- Browser-rendered overview: `/mnt/e/ls_androiddevicehelper/ui-prototype/design-qa-overview.png` (1280 × 720 pixels, CSS viewport 1280 × 720, DPR 1, matching overview state).
- Browser-rendered ADB state: `/mnt/e/ls_androiddevicehelper/ui-prototype/design-qa-implementation.png` (1280 × 720 pixels, CSS viewport 1280 × 720, DPR 1).
- Normalized full-view comparison: `/mnt/e/ls_androiddevicehelper/ui-prototype/design-qa-comparison-final.jpg` (2560 × 720, source and implementation placed side by side at native density). No additional focused crop was needed because the shared right edge, navigation contents, device row, and task rail are all legible in the full-view comparison.
- Comparison history: the source showed 投屏 as a standalone navigation item and the earlier implementation could preserve the previous main-content scroll position after navigation. The final implementation removes only that standalone navigation item, exposes the full scrcpy entry inside ADB, keeps the high-frequency overview shortcut, and resets the scrollable workspace on navigation/device changes.
- Fonts and typography: the Segoe UI / Noto Sans SC / Microsoft YaHei stack, compact desktop sizing, weight hierarchy, and truncation behavior remain consistent. Full device names remain available through tooltips while secondary model/wireless labels progressively hide at constrained tab widths.
- Spacing and layout rhythm: the top-right controls and expanded task rail share the same `--task-panel-width` token (286 px; 252 px below 1180 px). The task rail still collapses to 48 px and restores without losing task state.
- Colors and visual tokens: ice-blue selection, white surfaces, green connection status, and restrained red risk styling are unchanged and retain sufficient contrast.
- Image and icon fidelity: the existing LS raster logo and the established Tabler outline icon family are retained; no placeholder or improvised glyph asset was introduced.
- Copy and content: primary navigation is now exactly 设备、ADB、Fastboot、9008、设置. ADB contains 应用安装、无线调试、设备重启、设备投屏 and ADB 服务; the 投屏 card opens the existing scrcpy configuration dialog.
- Primary interactions tested: ADB navigation, 投屏 card → `开始设备投屏` dialog, task-rail collapse/restore, and return to device overview. Browser DOM inspection showed no duplicate 投屏 navigation entry.
- Browser console errors: none observed during the annotation interaction path.
- Automated release suite: 145 passed, 0 failed; Windows and Ubuntu package verification both found the complete main-process relative-module closure, third-party Programmer backend confirmation, latest renderer, read-only tool-root prompt, frameless window controls, session-result history, scrcpy, shutdown, dynamic-super flash, post-write backup verification, and isolated QIL runtime markers.

## 9008 backup completion-verification iteration

- Browser-rendered evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/qa-9008-backup-verification.jpg` at 1280 × 720, light theme, 9008 backup tab before hardware verification.
- The backup summary now states `完成后校验` and `自动复核 · JSON + SHA256SUMS`; the completion task and notification report the exact number of files that passed SHA-256 verification.
- The backend hashes every payload once to build `manifest.json` and `SHA256SUMS`, then reopens every image and GPT file to verify size and SHA-256 before renaming the staging directory to the final backup directory.
- A changed payload returns `BACKUP_VERIFY_FAILED`; an injected verification failure proves the incomplete staging directory is deleted and the partition-scan context is invalidated.
- Browser console warnings/errors: none.

## QIL read-only runtime and log-cleanup iteration

- Every QIL invocation now receives a dedicated writable `lsadh-qil-run-*` workspace instead of using the installed `/tool/qil` directory as its current directory.
- `TMPDIR`, `TMP`, and `TEMP` are redirected into the same isolated workspace so QIL-generated logs and intermediate files cannot leak into the read-only application tool directory.
- The workspace is recursively removed after success, command failure, or timeout. Automated tests create synthetic QIL log files in both success and failure paths and prove the directory no longer exists afterward.
- The Windows and Ubuntu package verifiers inspect `app.asar` for the isolation and cleanup implementation; the current complete release suite passes 145/145.

## Concurrent session-result history iteration

- Replaced the single mutable task-result object with an unbounded session result history ordered by completion time, so concurrent completions from different devices cannot overwrite one another.
- Every result retains a stable ID, device, status, task type, completion time and complete detail text. Clicking any historical row opens that exact result; clicking its desktop notification upserts the same ID instead of creating a duplicate.
- `清除全部` closes every corresponding desktop notification before removing the in-memory history. Results continue to survive main-window hide and disappear when the tray process exits.
- Browser interaction generated three independent results (initial APK result, scrcpy connection and scrcpy session end), opened the middle item, and verified its matching details. The result rail remained scrollable and produced no console errors.
- Browser evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/qa-session-result-history.png`.
- The Windows and Ubuntu package verifiers require the multi-result renderer markers; the current complete release suite passes 145/145.

## Frameless desktop-window control iteration

- Replaced the duplicated native title bar with a frameless Windows/Linux BrowserWindow matching the selected custom ice-blue control region.
- The top device bar is draggable while device tabs, refresh, theme, notification and window-control buttons remain explicitly non-draggable.
- Minimize, maximize/restore and close-to-tray use the context-isolated preload bridge and a main-process allowlist. Missing/destroyed windows and unknown actions fail closed.
- The notification bell restores a collapsed task rail and brings the session-result area into view; browser interaction verified collapse → notification → expand and all three window-control accessibility labels.
- Browser evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/qa-window-controls.png`; browser console warnings/errors: none.
- The Windows and Ubuntu package verifiers require the renderer, main-process, preload and window-control module markers; the complete release suite passes 145/145.

## ADB-to-9008 desktop guard iteration

- The renderer submits the explicitly selected supported-model code when requesting `adb reboot edl`.
- The main process independently reloads the current ADB identity and the 35-model catalog before any reboot command is issued.
- Missing preselection, unsupported model codes, or a mismatch in model/product code and configured board/SoC identifiers fail closed before `adb reboot edl`.
- The Windows and Ubuntu `app.asar` verifiers require the policy module, preload bridge and main-process guard markers; the complete release suite passes 145/145.

## Main-process risk-consent gate iteration

- Desktop confirmation requires the acknowledgement checkbox and the exact approved phrase; the main process persists the record with application and text versions.
- A page-local record is not authoritative. Device mutations, mirror startup, Fastboot actions and 9008 operations independently require a currently valid main-process record.
- Clearing the record preserves unrelated settings and immediately restores the consent overlay; an application or risk-text version change invalidates the prior record.
- Both packaged applications require the risk policy, preload bridge and protected-operation markers; the complete release suite passes 145/145.

## Target-user APK launch iteration

- The parsed Launcher Activity is passed into the desktop installation service instead of being discarded after preview.
- Component startup uses the selected Android user ID explicitly; the compatibility fallback also uses the same user ID.
- Invalid component values fail before the APK installation begins, avoiding a partial install followed by an avoidable launch error.
- Both packaged applications require the deterministic and fallback target-user launch markers; the complete release suite passes 145/145.

## Exact Fastboot reboot-target iteration

- Reconnection selects the same physical device by USB topology first, then serial, and only uses a single-candidate fallback when unambiguous.
- Bootloader and Fastbootd are not interchangeable success states: `is-userspace` must resolve to the exact requested mode.
- A device found in the wrong Fastboot mode remains in the waiting state until the 60-second deadline instead of being reported as a successful reboot.
- Both packaged applications require the reconnection policy module and its exact-mode markers; the complete release suite passes 145/145.

## Windows Google USB Driver installation iteration

- The Google driver button now performs installation instead of only opening the bundled ZIP archive.
- The official archive is expanded into an isolated temporary directory and `android_winusb.inf` is passed to an independently elevated `pnputil` process.
- The application process itself remains non-elevated; staging files are removed after success, failure or UAC cancellation.
- Driver installation is supervised for safe tray exit but does not consume one of the five parallel execution slots.
- Both packaged applications require the extraction, elevation, `pnputil` and desktop-bridge markers; the complete release suite passes 145/145.

## Fastboot target-partition preflight iteration

- Every resolved target partition is queried with `getvar partition-size:<name>` before the first write. A dual-slot request validates both `_a` and `_b` first, so a missing second slot cannot leave a half-written task.
- Raw and Android sparse images are compared using expanded size. An oversized image opens a modal that explicitly states the brick risk, focuses Cancel by default, and requires both acknowledgement and a second confirmation click.
- The main process repeats the preflight and refuses an oversized write without `warningsConfirmed`, so renderer-only bypasses are ineffective.
- The release verifier requires the renderer warning, preload/IPC channel and backend failure markers in both packaged applications; the complete release suite passes 145/145.

## Multi-device projection and control iteration

- The standalone 投屏 navigation item remains removed. Starting or managing projection is available from the ADB workspace, and an active device changes the card label to `投屏控制`.
- Projection state is keyed by device serial instead of one global Boolean. Different devices can run independent scrcpy sessions, and stopping one session sends its stored serial/task ID without affecting another device after tab switching.
- The visible control panel exposes 返回、主页、最近任务、音量减、音量加、电源键 and 长按电源键. Click, swipe, and text input continue directly in the scrcpy window; system actions use the embedded ADB executable and exact active-session serial.
- Long-press power is implemented as `input keyevent --longpress KEYCODE_POWER`, with an explicit high-salience row for opening the Android power menu.
- Browser interaction verified the ADB entry, USB defaults, first-frame transition, active `投屏控制` card, and the complete ice-blue control panel without overlap. The shared top-right control region and expanded task rail remain 286 px, or 252 px below the responsive breakpoint.
- Windows and Ubuntu packages now require immutable renderer/IPC/backend markers for this behavior; the complete release suite passes 145/145.

## Fastboot post-reboot selection restoration

- After the 60-second reconnect loop proves the exact requested target mode, device discovery restores the matched physical device instead of clearing the selection and forcing a second manual click.
- The restoration filter first limits candidates to the requested ADB/Fastboot mode, then uses normalized USB topology as absolute priority and serial only as a fallback. Duplicate topology evidence or an unknown target fails closed and leaves the list unselected.
- A normal manual refresh still selects nothing, preserving the confirmed discovery behavior. Automatic selection is restricted to a completed, already-associated reboot flow.
- The task result explicitly reports `已重新连接并保持选中`; if the follow-up discovery cannot recover one unique target, the UI reports a warning and asks for manual refresh instead of claiming success.
- Three unit tests cover target-mode filtering, topology-over-reused-serial priority, and ambiguous/absent evidence. Both packaged renderers include the completion marker; the complete release suite passes 145/145.

## Progressive multi-mode device discovery

- ADB, Fastboot, and QIL scans now start concurrently and emit independently completed device groups instead of waiting for the slowest tool before updating the horizontal device strip.
- An authorized ADB or Fastboot result appears as soon as its own scan completes; the 9008 scan can continue up to its separate 60-second boundary and merges into the existing list afterward.
- The implementation preserves deterministic ADB → Fastboot → 9008 ordering, retains successful results when one tool fails, and reports the failed source in the final error summary.
- Post-Fastboot reboot selection restoration remains compatible with partial discovery: once the requested mode returns a uniquely matched USB topology/serial, the device is restored immediately without waiting for unrelated scan sources.
- Six new tests cover early ADB delivery, failed-source aggregation, renderer partial updates, 30-second ADB/Fastboot/wireless limits, and the 60-second QIL limit. Both packaged renderers require `lsadh:device-discovery-partial`; the complete release suite passes 145/145.

## Read-only tool-root startup prompt

- The desktop system-information check now drives a proactive prompt when the installed `/tool` directory is not writable. It appears only after the first-use guide and independent risk confirmation have completed, avoiding stacked startup dialogs.
- The prompt explains which bundled tools will be copied and offers `选择目录并复制` or a non-blocking `本次稍后处理`. Postponing affects only the current session; a later application start checks writability and prompts again.
- Choosing a directory opens the existing per-file migration review, including overwrite, numbered rename, skip, and cancel-all decisions. Successful migration dismisses the startup prompt without a transient reopen.
- Browser interaction verified the ice-blue prompt layout, postpone path, directory-selection handoff, conflict controls, cancellation without prompt looping, and onboarding precedence without overflow or console errors.
- Windows and Ubuntu package verifiers require the renderer prompt marker; the complete release suite passes 145/145.

## Packaged main-process module-closure iteration

- A real Ubuntu launch exposed that `desktop/core/risk-consent-policy.mjs` still imported `src/lib/first-run.js`, while the Electron package included `desktop`, `dist`, and selected assets but not that source module. The application therefore exited before creating its first window despite passing the former marker-only checks.
- First-run and risk constants now live in `shared/first-run.js`, which is bundled once and consumed by both the React renderer and Electron main process. This prevents duplicate risk text/version definitions from drifting.
- The Windows and Ubuntu ASAR verifier now walks static import/export, dynamic import, and CommonJS require edges from every desktop module, resolves relative files across `desktop` and `shared`, and fails the release when any edge is missing.
- The final `.deb` was extracted into a temporary installation tree and its packaged executable remained alive for the six-second smoke window on Ubuntu 26.04 x64. No JavaScript main-process exception occurred; only non-fatal WSL GPU/Portal warnings were emitted.
- The complete release suite passes 145/145, and both packaged ASAR files contain `/shared/first-run.js` with a verified edge from the risk-consent policy.

## Third-party Programmer confirmation and IPC-contract iteration

- The third-party Programmer dialog previously validated the checkbox and exact phrase in React but collapsed both facts into `confirmed: true` before invoking the desktop bridge. The QIL service therefore could not distinguish a real double confirmation from a direct bridge call carrying that Boolean.
- The renderer now forwards the original `acknowledged` value and exact phrase. Before reading the `.mbn/.elf` file or launching Sahara, the QIL backend independently requires the checkbox to be true and the phrase to equal the shared risk text; otherwise it returns `EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED`.
- Browser interaction verified five states: initial, file only, file plus checkbox, and incorrect text all keep the action disabled; only file plus checkbox plus an exact phrase enables `开始握手与硬件复核`.
- A full IPC contract test proves all 52 exposed invoke channels have exactly one matching main-process handler, with no missing, unexposed, or duplicate channels. Notification result delivery also proves the exact listener is removed during React cleanup.
- Windows and Ubuntu package verifiers require the new backend confirmation marker; the complete release suite passes 145/145.

## 2026-09-01 device-bar alignment and ADB navigation verification

- Source visual truth: `/mnt/e/ls_androiddevicehelper/ui-prototype/annotation-devicebar-controls.jpg`, together with the browser annotations requiring the top-right function region to align with the expanded task rail and removing the standalone 投屏 navigation item.
- Browser-rendered overview evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-annotation-devicebar-1292.png` at a 1292 × 918 CSS viewport, DPR 1, light theme, selected NX809J and expanded task rail.
- Browser-rendered ADB evidence: `/mnt/e/ls_androiddevicehelper/ui-prototype/ui-annotation-adb-1292.png` at the same viewport and state.
- Full-view comparison evidence: the overview capture shows the top-right function region and task rail sharing the same left edge (`x = 1006`) and exact width (`286 px`). At the compact 1040 × 820 verification viewport, both regions resolve to `252 px`.
- Focused-region evidence was not required because the complete aligned regions, device tabs and primary navigation are legible in the native-size captures; live box measurements were used to confirm the boundary equality.
- Navigation result: primary navigation is exactly 设备、ADB、Fastboot、9008、设置. The ADB workspace contains the sole full 设备投屏 module entry, while the device overview retains its high-frequency start/stop shortcut.
- Responsive naming result: device tabs preserve the user-facing display name first, hide the secondary model or wireless suffix only at constrained component widths, and retain the complete combined name in the tooltip.
- Interaction result: device switching, ADB navigation, task-rail collapse/restore and the embedded projection entry remain operational. Browser console warnings/errors: none.
- Automated verification: 145 tests passed; the production renderer build completed successfully.

## 9008 package product-gate session termination

- The package-directory inspection now submits the selected 9008 device ID and current Firehose verification token to the desktop backend instead of performing a detached model/path-only check.
- A missing trusted product code returns `EDL_PACKAGE_PRODUCT_UNKNOWN`; a mismatched code returns `EDL_PRODUCT_MISMATCH`. Both paths immediately delete the verification token and every partition scan bound to it before returning control to the interface.
- The interface clears all partition/package write context, exits the 9008 workspace, records a warning result and explicitly instructs the user to manually long-press power to restart. Malformed XML and other ordinary directory errors remain blocking validation failures without falsely claiming that the hardware session ended.
- Both regenerated Windows and Ubuntu packages contain the renderer and backend termination markers.

## ADB mode-switch authorization gate

- The ADB workspace remains useful for inspecting commands while a device is unavailable, but Fastboot and 9008 confirmation dialogs now display an explicit blocking error unless the selected device is an authorized, online ADB `device`.
- Both confirm buttons are disabled in that state, and each final action rechecks the same condition before creating a cross-mode association or sending a reboot command. This closes the refresh-time state-change path as well as the direct ADB workspace path.
- Both Windows and Ubuntu deliverables were regenerated after this change.

## Multi-device ADB operation target binding

- APK selection now freezes the initiating ADB device serial and display name. APK inspection, installed-version lookup, Android-user changes and final installation all reuse that frozen target even when another device becomes selected.
- Download collision inspection stores the same immutable target snapshot in the push plan. Overwrite and auto-rename decisions send to that serial instead of reading the current device tab at confirmation time.
- Both workflows re-resolve the frozen serial against the latest device list immediately before execution. Disconnect, authorization loss or a mode change blocks the task and records the original device instead of silently targeting another phone.
- Browser verification on the latest Vite process confirmed the APK dialog visibly shows `固定目标设备 / 红魔11 Pro · 9125258103D6`. At a 1280 × 720 viewport the 560px dialog had no horizontal overflow; its longer body remained vertically scrollable as designed.
- Browser verification also exposed and closed a preview-only contract gap: mock device entries now carry real-format serial values, matching desktop discovery data requirements. No new console error occurred after the corrected preview process was restarted.
- The complete automated suite passes 150/150. Both Windows and Ubuntu packages require the new fixed-target and invalid-target markers inside their packaged renderer.

## 9008 cross-device context isolation iteration

- Firehose verification responses now retain the exact QIL device ID. GPT/liblp scans additionally retain their verification token, and partition/package inspections retain the authorization-chain metadata needed to prove their origin.
- The 9008 workspace derives a selected-device view of each high-risk context. Switching from EDL device A to device B immediately hides A's verified state, scan results, selected partition/image, package inspection, loading indicators and write controls; switching back to A restores only still-valid A context.
- Every scan, backup, single-partition write and full-package write uses the selected-device-scoped contexts. A missing or mismatched device/model/token chain fails closed with `当前选择的 9008 设备未绑定此 Firehose 授权，请重新复核`; the backend continues to repeat its device/token checks independently.
- Two focused unit tests cover device/mode/model/token/scan-token mismatches, and a renderer/service contract test verifies all four contexts are scoped before rendering or execution. The complete automated suite passes 153/153.
- Both regenerated packages require the new renderer isolation marker. Windows SHA-256 is `76cb8e73a19362c4fb1b677b9bd40f2c77cf3ce5254e495e12181daad592bd57`; Ubuntu SHA-256 is `375fdffe8bec1b4e0459c74edcc1f2ff3ebba23a320d24a92572ff044bd07c78`.

## Initiating-device task attribution iteration

- Every local task state and completed result now receives a device name captured at operation start. APK installation, Download push decisions, scrcpy startup, ADB mode changes, Fastboot operations and all 9008 operations no longer infer attribution from the device tab selected at completion time.
- Session normalization, notification delivery, result copying and the result modal fall back only to `未记录`; they never substitute the current tab. The result facts label is now `任务发起设备`, making this immutable meaning explicit to the user.
- Browser verification on the latest production preview opened the existing APK result and confirmed `任务发起设备 / 红魔11 Pro · NX809J`. At 1040 × 720 the dialog measured 560 × 395 px, body and dialog scroll widths matched their client widths, and no console warning or error occurred.
- The complete suite passes 155/155. Both packages require the `任务发起设备` renderer marker. Windows SHA-256 is `59fa722a5ea8278d590e3f5dcf0efbf96ebfaa8cb137a19734e63c6bea22ef8d`; Ubuntu SHA-256 is `4f8553453975029fe17545a1366d6e1bc00cd877b15440ee03b751c95e2d0683`.

## Supervised Windows driver installation iteration

- Built-in Qualcomm/QDLoader installers and user-selected `.exe/.msi` packages now run through an independently elevated PowerShell process that remains supervised until the real installer exits. MSI packages use `msiexec`; successful reboot-required codes 1641 and 3010 return an explicit manual-restart notice instead of restarting the computer.
- A selected `.zip` remains an archive, not an install task: the application opens it and tells the user to extract it before selecting an `.exe` or `.msi`. This prevents an opened Explorer/archive window from being reported as a completed driver installation.
- Driver installation is tracked without consuming one of the five device-operation slots. While an elevated installer is active, tray exit is blocked with `驱动安装仍在进行，无法退出，请等待任务结束`; other active tasks retain the confirmed high-risk force-exit flow.
- The complete suite passes 160/160. Both packages require the independent installer, MSI, reboot-code, archive boundary, task tracking and exit-protection markers. Windows SHA-256 is `0caadf1125ab147628e3b26f54b523418ba72105129e8c59e708fe7362de020a`; Ubuntu SHA-256 is `8b36178b8812aecd89cefc186c859ec92ec38e2ee760ddd1caa91664b1aebc8d`.

## Ubuntu 22.04 QIL ABI compatibility iteration

- Runtime inspection found that Qualcomm's prebuilt QIL 1.2.4 Linux archive requires GLIBC 2.38, which contradicts the product's Ubuntu 22.04 minimum. The prebuilt executable is no longer used for Linux releases.
- QIL is now built without source changes from Qualcomm's pinned `v1.2.4` commit `319ded696d0fc934a5eebfcbf40659e4b5ed062d` inside Ubuntu 22.04 with GNU C++ 11.4.0. The pinned artifact SHA-256 is `6c634884680a282c40963fc17dec36e0c3bd722dbfc8ff7605fc0f0e4fa007db`; it requires at most GLIBC 2.34, GLIBCXX 3.4.30 and CXXABI 1.3.9.
- Tool preparation validates that hash before replacing the incompatible upstream prebuilt file. Linux packaging scans every host ELF before building and again after extracting the final `.deb`; non-x86_64 files and requirements newer than Ubuntu 22.04 fail the release.
- The final `.deb` installed successfully in a clean Ubuntu 22.04 container. Installed ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL 1.2.4 all executed successfully. Docker's restricted Chromium namespace blocked the GUI sandbox, so desktop-process acceptance was performed in the user-approved WSL2 Ubuntu 26.04.1 environment, where the packaged process remained alive for the 8-second smoke window with no JavaScript or module error.
- The complete suite passes 164/164. Final `.deb` inspection covers 38 host ELF files with maxima GLIBC 2.35, GLIBCXX 3.4.30 and CXXABI 1.3.9. Ubuntu SHA-256 is `3a9e2adaf2889f90ab885f7307b4abe6d5c896267cbdfc70e283cce6392e5bc3`; the Windows package is unchanged.

## In-session scrcpy display control iteration

- The ADB mirror control panel now exposes `横竖屏切换` and `进入/退出全屏` while a session is active, in addition to the existing Android system keys and long-press power action.
- A display change performs a controlled restart of only the matching device's scrcpy window and waits for the replacement first frame. The original task ID, device attribution, power blocker and concurrency slot stay active; a planned restart does not produce a false “session ended” result.
- If the replacement window fails, the renderer immediately reconciles with the service's real session list instead of leaving a stale active state. Packaged-app verification now requires both renderer controls and service-side reconfiguration markers, including after extracting the final Ubuntu package.
- The complete suite passes 165/165. Rebuilt Ubuntu SHA-256 is `6ab60861032c99fd42477a92fe2bedab5ef8a32dd408e7b4f5be7f4680972fcf`; rebuilt Windows SHA-256 is `be55925d38327ef59e8069d18428a198e5a6743b334fe6eee530e24a1a5f0289`.
- Real-device acceptance was completed on the authorized NX809J over Windows USB: the initial 16 Mbps/120 FPS/audio/clipboard session rendered its first frame in 1,201 ms, the 90-degree display restart in 1,148 ms, and the fullscreen restart in 1,029 ms. All three remained below the 1.5-second USB requirement. The final session list was empty, no `scrcpy.exe` process remained, and scrcpy's temporary device server was removed.

## Windows USB-driver diagnostics and Ubuntu 26.04 WSL2 iteration

- Settings now runs a non-elevated, read-only Windows CIM query for connected Android/ADB/Fastboot/Qualcomm USB devices. It reports actual PnP state and distinguishes a working vendor driver from Google r13-compatible missing drivers, vendor-driver requirements, and Qualcomm 9008-driver requirements; a manual refresh action is available.
- Real Windows evidence detected the authorized NX809J at `USB\\VID_19D2&PID_1352\\9125258103D6` with PnP status `OK`. Google USB Driver r13 does not list this hardware ID, so the UI correctly reports that the existing vendor driver is active instead of recommending Google installation. The read-only query completed in about 13.2 seconds without elevation.
- The user-approved WSL2 child distribution `Ubuntu-26.04` was confirmed as Ubuntu 26.04.1 LTS x86_64. The final `.deb` installation tree launched ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL 1.2.4; linkage checks found no missing library for any actual host executable. The packaged desktop process remained alive for the full 15-second smoke window with no module or JavaScript error. WSLg emitted only non-fatal Portal/GPU capability warnings.
- `npm run verify:ubuntu-wsl` now repeats the final `.deb` extraction, actual host-executable linkage checks, four tool probes and the 15-second desktop-process acceptance on the approved Ubuntu environment; it excludes device-side Programmer binaries from host `ldd` checks to avoid false failures.
- The complete suite passes 172/172, including the Ubuntu smoke-plan tests, 53-channel IPC contract and packaged driver-diagnostics markers. Rebuilt Ubuntu SHA-256 is `99cc2adb94882bfb58ce3cf1872c3b0967d174f8f3b26e04f5171c5258ee2d5b`; rebuilt Windows SHA-256 is `adfd09091a26ea0ed8825573e7d61eec796657fd16e443e135810e9843b545f7`.

## APK adaptive/vector icon preview iteration

- Real-file inspection found that Magisk 29.0 exposes its launcher artwork through Android binary-XML `layer-list`, `adaptive-icon` and `vector` resources rather than a direct bitmap. The former parser returned `null`, so the required install-preview icon was absent even though the other APK fields were valid.
- The backend now resolves nested resource IDs and accepts verified PNG/WebP/JPEG payloads or renders a strict subset of Android shape, layer-list, adaptive-icon, vector path and group attributes into a base64 SVG data URL. APK content is escaped, resource traversal is depth-limited, payload size is capped, and script/foreign-object content is never copied.
- The real Magisk fixture now returns `Magisk`, `com.topjohnwu.magisk`, version `29.0 (29000)`, min/target SDK `23/36`, launcher `com.topjohnwu.magisk.ui.MainActivity`, V1/V2 signing fingerprints and a visible SVG icon. A read-only query against the connected NX809J confirmed the package is not installed; no device write occurred.
- The complete suite passes 174/174. Both package verifiers require the adaptive/vector icon and signature-comparison modules. Rebuilt Ubuntu SHA-256 is `33a923481f819fefc11877c2f6a4cf309a83bc2050c85fa12ca43c7c62ff80eb`; rebuilt Windows SHA-256 is `8fa974f24d105f2a009e8508a8cc5a6042954863d1c6087caa198d092bf1b95a`.

## Windows cross-mode physical-port enrichment iteration

- Real Windows ADB output for the authorized NX809J omitted the optional `usb:` topology token, so the existing cross-mode matcher could not apply its highest-priority physical-port evidence even though the separate Settings diagnostics knew the PnP device.
- Device discovery now performs a non-elevated, read-only lookup for the already-known serial or VID/PID and reads `DEVPKEY_Device_LocationPaths`. Only one exact PnP result is accepted; absent or ambiguous evidence remains unset and therefore cannot create an inferred match.
- The expensive full driver inventory stays separate. Each targeted topology lookup has a 10-second fail-safe and independent failures preserve successful device discovery. Real NX809J ADB discovery plus topology enrichment completed in 2,668 ms and returned `PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)`, below the 30-second acceptance limit.
- Package verification now requires the topology resolver/integration markers and both `app-info-parser` binary-XML entries. The complete suite passes 177/177; the final Ubuntu 26.04.1 WSL2 smoke kept the packaged desktop process alive for 15 seconds and launched ADB, Fastboot, scrcpy and QIL without missing host libraries.
- Rebuilt Windows SHA-256 is `d1b89910ec761a07ad636910c65230817ec4b6289f7a4b44e46a809e9c834f4f`; rebuilt Ubuntu SHA-256 is `26fbc7ce6219cd426ca9d111d2fed6f80ef3d799f88de93dfa744f774a6779cd`.

## Fastboot parsing and latest-request isolation iteration

- Fastboot `getvar` parsing now accepts the standard `(bootloader) name: value` stream without losing the captured value. Device information resolves product, current slot, lock state and Bootloader/Fastbootd mode, and all four confirmed restart targets retain their exact command mapping.
- Fastboot flashing keeps the user-entered `_a`/`_b` partition name authoritative and disables slot selection for it. Unsuffixed names support `_a`, `_b` or both slots; both real targets must pass the partition-capacity preflight before either write starts.
- Device details, APK previews and Android-user lists now carry monotonically increasing request identities. A late response for a previously selected device or APK cannot overwrite the currently selected target, its loading state or its error state.
- Installed-package comparison now prefers `base.apk` for split packages and falls back to the first reported APK path for system packages whose path is not named `base.apk`.
- The complete suite passes 183/183. The final Ubuntu 26.04.1 WSL2 smoke kept the packaged desktop process alive for 15 seconds and launched ADB, Fastboot, scrcpy and QIL without a missing host library. Rebuilt Windows SHA-256 is `5dab01930b153cf856d172f3ee3161e73d48d4c4d260e594a1d9b98faedb53be`; rebuilt Ubuntu SHA-256 is `4171e4d3818dd9c8fca59366f469a0d54ae146cfa1989970c98198de625b480f`.
- The authorized NX809J was rechecked read-only after packaging. Discovery returned the stable physical path `PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)`, Android 16/API 36, SM8850, UFS, slot A, locked Bootloader and users 0/999; no reboot, mode switch or write was executed.

## Wireless semantics, bounded discovery and shutdown-cleanup iteration

- Wireless ADB pairing, connection and disconnection now require the corresponding textual success response in addition to a zero process exit code. A favorite-device reconnect failure remains in the dialog, displays the real error and prevents duplicate submissions.
- APK reselection keeps the chosen Android user, so the installed-version comparison and final install cannot silently fall back from a work profile or secondary user to user 0.
- ADB, Fastboot and QIL discovery now carry one end-to-end remaining-time budget through version probes, device enumeration, Fastboot getvars and Windows PnP topology enrichment. Sub-steps cannot restart the 30/60-second acceptance clock.
- Tray exit pauses new task creation, terminates supervised tool processes and waits up to 30 seconds for high-level cleanup such as incomplete-backup deletion and Firehose-token invalidation. Any remaining process or cleanup blocks exit; every 9008 probe failure also exposes the confirmed manual long-press-power recovery instruction.
- The complete suite passes 193/193. The final Ubuntu 26.04.1 WSL2 smoke kept the packaged desktop process alive for 15 seconds and ran ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL without a missing host library. Windows SHA-256 is `fe1ac346ffb2a52affce9a229dcb6bd5276e2c315fa7a968997a422e189d3480`; Ubuntu SHA-256 is `97d28730f94f8c64d047ea800d8d8fc7b2b6316e111c4dab1a73825db9cba219`.
- The authorized NX809J was rechecked read-only after packaging: Android 16/API 36, SM8850, UFS, slot A, locked Bootloader, users 0/999 and stable Windows topology `PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)`. No reboot, mode switch or write was executed.

## APK outcome integrity iteration

- APK installation now requires the exact standalone ADB `Success` result as well as a successful process exit. A zero exit with `Failure [...]` or without an explicit success line is rejected before any auto-launch command runs.
- Component launch now uses `am start -W` and requires `Status: ok`; the monkey fallback requires at least one injected event. A launch failure after installation is preserved as the distinct user-facing result `APK 已安装，自动启动失败` rather than being misreported as either an install failure or a complete success.
- The complete suite passes 196/196, including both final packaged `app.asar` files. Ubuntu 26.04.1 WSL2 again kept the final desktop process alive for 15 seconds and ran all four bundled tools. Windows SHA-256 is `4d420991f893a37dfcb0475afd788f53281a37973ea7079f13f5a50846ea3168`; Ubuntu SHA-256 is `6f01536624732083779c1196e98d19cd7dc65b4c977c85709497f0badb59134c`.

## 9008 backup filename-integrity iteration

- Before QIL reads any selected partition, the backup planner now resolves every required `lunN_partition.img` filename using the actual cross-platform safety rules and proves the resulting names are unique case-insensitively.
- Two GPT or logical-partition labels that collapse to the same safe filename now fail with `BACKUP_FILENAME_CONFLICT` before device I/O, preventing one partition image from silently overwriting another. Identical partition names on different LUNs remain valid because the required `lunN_` prefix keeps them distinct; temporary logical-extent names now include the LUN as well.
- The complete suite passes 197/197, including both rebuilt packaged applications. Ubuntu 26.04.1 WSL2 again kept the final desktop process alive for 15 seconds and ran ADB, Fastboot, scrcpy and QIL. Windows SHA-256 is `7ea2d9580772d506981fc73cd23b1d9603c6e47721d4e3023896cb69ade693b7`; Ubuntu SHA-256 is `839a9e2c02d4b2ac3190a2724759e2d494128a56e65ef88c249f055aee20830e`.

## 9008 interrupted-backup recovery iteration

- Every real 9008 backup now creates a persistent transaction containing the temporary directory, intended final directory and a random ownership token. The same token is written inside the temporary directory before any device read begins.
- On normal failure, the temporary directory is removed as before. After an application crash or host power loss, the next startup deletes only a journaled `incomplete` directory whose ownership token and intended final directory both match exactly. A token mismatch, target mismatch, permission error or corrupted journal fails closed, keeps all files and surfaces a warning instead of guessing ownership.
- A backup that completed independent size/SHA-256 verification but was interrupted before the final rename is recovered as a completed backup. The interface reports counts for cleaned incomplete directories and recovered completed directories during 9008 initialization.
- Recovery ownership problems now remain visible as a persistent 9008-page warning. A damaged recovery journal displays a blocking alert and disables every Sahara/Firehose entry instead of relying only on a transient toast.
- The complete Node + Sites suite passes 203/203. Both final package verifiers require the recovery journal, ownership marker, exact final-directory validation, persistent warning and blocking UI. Ubuntu 26.04.1 WSL2 again kept the packaged desktop process alive for 15 seconds and ran ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL without missing host libraries.
- Rebuilt Windows SHA-256 is `f913ec53a391bdb8d059d1cf550b930ed4eca6a49b27c94ec4eed1df67799e37`; rebuilt Ubuntu SHA-256 is `8c07309adb36d939f69ef0a144f4cb7cf5ffbd52b51eddbcd8f969daf399394f`.

## ADB Download collision-race iteration

- A failed `/sdcard/Download` listing is no longer converted into an empty directory. The push is blocked before any device write because the application cannot prove that the destination is free.
- The backend repeats the same-name check immediately before every push. A file that appears after the drag preview can no longer inherit the implicit no-conflict path and be overwritten; the renderer refreshes the plan and returns the user to the required overwrite, auto-rename, skip or cancel decision.
- The complete Node + Sites suite passes 205/205, including both rebuilt package archives. Ubuntu 26.04.1 WSL2 again kept the final desktop process alive for 15 seconds and ran all four bundled tools.
- Rebuilt Windows SHA-256 is `051546777fa2b4e467667c53b61c33f1b3db39d15e65524d4d2c834a38a715ff`; rebuilt Ubuntu SHA-256 is `03f39a988de22350c9a41810a37ea9e232e89d317d7dc9a1527dde7a8ef0e890`.

## Fastboot outcome-integrity and QIL exit-contract iteration

- Fastboot partition flashing and all four reboot targets now reject standard `FAILED (...)` and `fastboot: error:` output even if a wrapper unexpectedly reports process exit code 0. The full output is retained on the structured error for task results and copying.
- The pinned Qualcomm QIL 1.2.4 source at commit `319ded696d0fc934a5eebfcbf40659e4b5ed062d` was audited for download/read, erase, flash-info, reset and top-level return paths. Each failed operation becomes a non-zero process exit; only the complete success path returns 0, matching the application's existing runner contract.
- The complete Node + Sites suite passes 207/207. Windows package verification and the Ubuntu package/extracted-runtime checks pass. Ubuntu 26.04.1 WSL2 again ran the final desktop process for 15 seconds and launched ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL without a missing host library.
- Rebuilt Windows SHA-256 is `bd7cc193fb428a7cfa4b7270b5f2c21736724a87f77c576b1d6a5dc41f71d67b`; rebuilt Ubuntu SHA-256 is `e507683a284a00b4e0dc9a3e40d0273e76ee4ceb7caa199fc07782a8e257ca01`.

## QIL split-output device discovery iteration

- QIL device discovery now parses the combined stdout and stderr streams. A zero-device banner on one stream can no longer hide a real Linux or Windows EDL record emitted on the other stream.
- The plain-text parser no longer returns early merely because it sees `Found 0 device` or `No devices found`; it still returns an empty list when no valid record exists, while continuing to scan for later documented protocol/device records.
- The package verifier requires the exact combined-stream implementation in both final `app.asar` files. The complete Node + Sites suite passes 208/208, and the final Ubuntu package again passed the 15-second Ubuntu 26.04.1 WSL2 runtime smoke.
- Rebuilt Windows SHA-256 is `015030b623c778619765a4399dbfddaa47b9826f00437fa4d4e9707860cc788b`; rebuilt Ubuntu SHA-256 is `cd0791cde2014628e5b6cf0b3123052b9b2e31611c12006e237b35ed768edc1c`.

## Tool-directory migration safety iteration

- Migration now rejects source symbolic links and special entries instead of silently omitting them, and rejects symbolic links or non-regular entries anywhere along a destination path before writing.
- Source and destination roots are resolved to canonical paths after access checks; an alias of the same tool directory and canonical nesting are rejected. Ordinary no-conflict copies use exclusive creation, so a same-name file appearing after planning is never overwritten. Explicit `覆盖` remains the only overwrite path; `保留两者` atomically chooses `文件名 (1).ext`, `文件名 (2).ext`, and so on.
- Three focused tests cover source-link blocking, target-link redirection blocking without an outside write, and canonical-alias blocking. Both final package verifiers require the migration safety implementation inside `app.asar`.
- The complete Node + Sites suite passes 211/211. Ubuntu 26.04.1 WSL2 kept the final desktop process alive for 15 seconds and launched ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL without missing host libraries.
- Rebuilt Windows SHA-256 is `c1a6d407e4d198a8a8f26d9eaaec10879e1b03a09ddfad41728bcfcbe1b34b05`; rebuilt Ubuntu SHA-256 is `937ba88cc6d771b5a46261453a46a2dfc5049085ceff1094251d19af2bc4653a`. Windows Authenticode remains `NotSigned`.

## 9008 super-backup and complete-error iteration

- The backup service now repeats the renderer's dynamic-super selection rule before any QIL read: selecting a physical `super` partition together with one of its logical children fails closed with `BACKUP_SUPER_DUPLICATE_SELECTION`. This prevents a forged or stale renderer payload from creating duplicate, oversized backup work.
- Partition groups no longer assume UFS in their labels. The interface derives `UFS LUN N`, `eMMC 物理区域 N`, or a neutral storage-region label from the verified Firehose scan while preserving the existing per-LUN hierarchy.
- Task failure transport now preserves semantic command output, stdout, stderr, exit code, and timeout state across IPC. The result formatter deduplicates repeated streams before presenting and copying them, closing the case where a tool writes its only actionable diagnosis to stdout.
- Both final package verifiers require the new service guard, storage label, and complete-error markers inside `app.asar`. The complete Node + Sites suite passes 214/214; Ubuntu 26.04.1 WSL2 again kept the packaged desktop process alive for 15 seconds and launched ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL without missing host libraries.
- Rebuilt Windows SHA-256 is `576399bd09e8ea56def290061d0c60fb78ebec3226e2428bd2e24e2f2391b09c`; rebuilt Ubuntu SHA-256 is `c14fbdc175b65df8d1175915c2402a8bc0107c5724e3a7449920c02c5aef4358`. Windows Authenticode remains `NotSigned`.

## 9008 package-geometry and embedded-asset integrity iteration

- QIL/QFIL package inspection now fails before QIL execution when an effective program step has an empty partition label, invalid LUN, unsupported sector size, invalid or overflowing start/length geometry, negative file offset, or an image/XML link escaping the selected directory. Standard absolute and `NUM_DISK_SECTORS-N` start-sector forms remain accepted.
- Built-in Programmer status is no longer based on path existence alone. Immediately before Sahara, the service verifies the selected model against the read-only 35-model candidate matrix and rehashes the primary Programmer plus every Sahara XML referenced file. A missing, redirected, or modified file fails with `BUILTIN_PROGRAMMER_INTEGRITY_FAILED` before the device is touched.
- The fixed `zh-CN` `misc_wipedata.img` is similarly constrained to the recovery tool directory and verified as 8,192 bytes with SHA-256 `b49bfca712684e14b0543456b4f6b324c2093f1071f425eb3d38c4ad91359ccb` before any `misc` write.
- Release validation repeats these checks against all 35 models and 51 Programmer files in both unpacked applications and after extracting the final `.deb`. The complete Node + Sites suite passes 220/220; Ubuntu 26.04.1 WSL2 again kept the final desktop process alive for 15 seconds and ran all four bundled tools without a missing host library.
- Rebuilt Windows SHA-256 is `eba2d1a402d0396cee124b487fbca3fe1d19f24dfc1d4d4c28f95cb9bf8e1e0d`; rebuilt Ubuntu SHA-256 is `18412a74bc2b9e95925c067d1cf67188805bd6bed003ddfaf0da691c0c6535fa`. Windows Authenticode remains `NotSigned`.

## QFIL patch-list and QIL memory-type iteration

- QIL/QFIL package inspection now discovers every `patchN.xml`, constrains it to the selected package directory, and requires valid XML before a device command can begin. Flash execution passes the inspected rawprogram and patch lists explicitly, so QIL cannot auto-detect an uninspected XML file added after preflight.
- Every QIL operation normalizes the catalog's user-facing storage label to the uppercase CLI enumeration. In particular, P636A01 remains displayed as `eMMC` but is invoked as `--memory-type=EMMC`; an unknown storage type fails closed.
- The complete Node + Sites suite passes 223/223. The final Ubuntu package passed the full Ubuntu 26.04.1 WSL2 smoke again: all four bundled tools ran without a missing host library and the desktop process remained alive for 15 seconds.
- Rebuilt Windows SHA-256 is `c6028d8d476423686e9c159c0fa3b3373113bc57de9bcb68c0606286c6f96973`; rebuilt Ubuntu SHA-256 is `db8c7009d432702492d7050f7872bc092670d0794b9a3607240b1d62c8f68b7b`. Both checksum files verify successfully. Windows Authenticode remains `NotSigned`.
- A final read-only WSL2 device enumeration used the bundled ADB, Fastboot, and QIL binaries. All three reported zero devices because USB is not passed into this WSL distribution; the temporary ADB server created for the check was stopped immediately. Device-side Linux acceptance therefore remains distinct from the completed host/runtime smoke.

## WSL2 host compatibility, Fastboot slot, and tool-log cleanup iteration

- Fastboot no longer assumes slot A when `current-slot` is missing or unrecognized. A complete `_a`/`_b` partition name still bypasses the slot picker; otherwise the user must explicitly choose A, B, or both before the flash action becomes available.
- The 9008 partition-group heading is now normalized case-insensitively, so backend values `eMMC` and `EMMC` both render as `eMMC 物理区域 N`, while UFS remains `UFS LUN N`.
- QIL operations running inside WSL2 automatically append the vendor-documented `--zlp-aware-host=false` host-compatibility switch to device commands, without changing native Linux or device enumeration behavior.
- QIL cleanup snapshots its fixed log directory and removes only a new `qil_*_PID_<spawned pid>_*.log` attributable to the exact command. Existing and unrelated process logs are preserved. ADB runs with a private temporary log directory and stops a Server on shutdown only after proving that the application created it; a compatible external ADB Server is left untouched.
- The desktop now owns a single-instance lock before creating device services. A repeated launch exits and routes focus to the existing window, preventing a second process from bypassing the application-wide one-device 9008 execution rule. The complete Node + Sites suite passes 234/234, including both rebuilt package archives.
- The final Ubuntu package passed the user-approved `Ubuntu-26.04` WSL2 smoke on Ubuntu 26.04.1 LTS x64: the primary desktop process remained alive for 15 seconds, a second launch exited successfully while the primary remained alive, and ADB, Fastboot, scrcpy, and QIL all executed without a missing host library. Current-test QIL and ADB logs were removed; older QIL logs without current-session ownership evidence were preserved.
- Rebuilt Windows SHA-256 is `503d9f859733830e39c11876327d50566ec320d47d2f988382b3f7b4bb18f7f0`; rebuilt Ubuntu SHA-256 is `8f6687bbadd5e63372a139310769f159b0fb064e3b4605659e9a7585678d98e6`. Windows Authenticode remains `NotSigned`.

## EDL/Firehose identity-boundary and Ubuntu 26.04 WSL2 release iteration

- Removed the unsafe assumption that Android `ro.soc.id` and QIL's EDL Chip ID share one namespace. NX809J's ADB value `660` remains valid only for the pre-entry ADB model check and can no longer promote a model to runtime-verified status or issue a Firehose read/write token.
- The generated 35-model matrix now reports every directory as `Programmer 旧版实测可用；运行时硬件值待采集`. Only explicit per-model `firehoseMatch` board IDs, HWIDs or chip IDs may authorize a runtime session; synthetic tests prove an explicit rule still produces the expected exact-match path.
- Both release verifiers require the explicit Firehose-only implementation marker inside the final packaged application. The complete Node + Sites suite passes 235/235.
- The rebuilt Ubuntu package passed the approved WSL2 child distribution `Ubuntu-26.04` on Ubuntu 26.04.1 LTS x64: the desktop process remained alive for 15 seconds, a second launch reused the primary instance, and ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL 1.2.4 executed without a missing host library. USB is not passed through, so device-side Linux acceptance remains pending.
- Rebuilt Windows SHA-256 is `93b71e1fdfa141461085444ba3f70400fa8ea48fda28b06ff3ac0dda863e002a`; rebuilt Ubuntu SHA-256 is `7d33cf3dda93d3d08bdb0f341aa9b02b80055944bb11423bb3185cf77e89a983`. Windows Authenticode remains `NotSigned`.

## 9008 hardware-fact collection feedback iteration

- QIL discovery's USB-derived EDL Chip ID is now retained as a separately named observation when the subsequent Sahara/Firehose verification fails. It is never merged into a Firehose Chip/MSM ID and cannot implicitly authorize a read or write.
- Structured task errors now preserve EDL Chip ID, HWID, Chip/MSM ID, Board ID, storage type, sector size and physical-region count. The result page labels these values as collection-only evidence with no current read/write authorization, and the existing copy action exports them for controlled matrix updates.
- A model with no explicit hardware rule now fails with `FIREHOSE_HARDWARE_RULE_MISSING`; a configured rule that does not match remains `FIREHOSE_HARDWARE_MISMATCH`. The 9008 workspace also shows a discovered EDL Chip ID beside the preselected model before probing.
- The complete Node + Sites and packaged-release suite passes 236/236. The final Ubuntu package again passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke.
- Rebuilt Windows SHA-256 is `6275f8f23a3ff9d05dd6e93f06f9aafb01e4905c9c9267bd1079eb3b510115f2`; rebuilt Ubuntu SHA-256 is `af9370184f8548b88bec8046ea262f570a2a884c435a68cf1c6d1f0adfbeec67`. Windows Authenticode remains `NotSigned`.

## EDL identity namespace and guarded fallback release iteration

- QIL's USB-derived EDL Chip ID and Sahara/Firehose Chip/MSM ID now have separate catalog namespaces: `firehoseMatch.edlChipIds` and `firehoseMatch.chipIds`. Android `ro.soc.id` remains limited to the pre-entry ADB model check.
- A matched EDL Chip ID can serve only as the last hardware fallback after the same probe successfully enters Firehose and Firehose returns the exact configured storage type. A returned HWID/Board ID mismatch takes precedence and blocks access; lower-tier EDL evidence cannot override it.
- The new security tests explicitly cover both precedence rules, and the two final package verifiers require the namespace and guarded-fallback markers inside each packaged `app.asar`. The complete Node + Sites suite passes 238/238.
- The rebuilt Ubuntu package passed the approved `Ubuntu-26.04` WSL2 smoke on Ubuntu 26.04.1 LTS x64: the desktop process remained alive for 15 seconds, a second launch reused the primary instance, and ADB, Fastboot, scrcpy and QIL executed without missing host libraries. USB is not passed through, so Linux device-side acceptance remains pending.
- Rebuilt Windows SHA-256 is `c94423af52d649b89541b8daa9637d12c449f2e4ab57272e1bea6b063142d9b6`; rebuilt Ubuntu SHA-256 is `751a0285d289ec0404934c00bccdb5e7c2f12f809124c2bb30583b6409799790`. Both checksum files verify successfully. Windows Authenticode remains `NotSigned`.

## NX809J confirmed-name alignment iteration

- The supported-model catalog, generated Programmer matrix, legacy audit matrix and device overview now consistently identify NX809J as `红魔11 Pro` while retaining the device-derived SM8850, CANOE and NX809J identity values.
- The overview resolves its marketing label from the supported-model catalog instead of a one-off NX809J string, so future confirmed catalog corrections propagate to both the 9008 selector and device heading. The live browser preview visibly renders `红魔 11 Pro · NX809J` without disturbing the horizontal device tabs or task rail.
- The currently connected device was unavailable during this iteration; the temporary ADB Server started by the read-only check was stopped immediately. No reboot, 9008 transition or device write was performed.
- Both final applications were rebuilt after the catalog/UI change. The complete Node + Sites and packaged-release suite passes 238/238, and the final Ubuntu package again passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke.
- Rebuilt Windows SHA-256 is `09d34dc8f6119fcc4f93ea04d462c5d70046e9a6e43ac55fe1c52b028b94a09f`; rebuilt Ubuntu SHA-256 is `c50d51b6c89f1ec6e36f7a7ce2c966c72bbc1ee3e201b3d8e82eefd49f7c6d8b`. Both checksum files verify successfully. Windows Authenticode remains `NotSigned`.

## 9008 hardware-candidate export iteration

- Fixed the early EDL mismatch error path so a USB-derived EDL Chip ID is transported as `edlChipId`, never as a Sahara/Firehose Chip/MSM ID.
- A failed guarded probe that observed at least one hardware identifier now exposes a structured JSON candidate in the task result. The JSON separates EDL discovery evidence from Firehose observations and always declares `verificationStatus: candidate-only` plus `readWriteAuthorized: false`.
- The result UI states that the candidate is for manual matrix review only, shows the complete JSON, and provides a dedicated copy action. It does not write the supported-model catalog, retry the task, or create a Firehose authorization token. No candidate is generated when only storage geometry is present without a hardware identifier.
- Both release verifiers require the field-separation, candidate-only and no-authorization markers inside the final packages. The complete Node + Sites and packaged-release suite passes 240/240.
- The rebuilt Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke. Rebuilt Windows SHA-256 is `088c8c6d39436db404be916e7fce937a89e88a86599ec60e0f7695c81c7f6381`; rebuilt Ubuntu SHA-256 is `5738f069858836cbf3a2601e4e406aca73a011921c1f570aa8e9a6973bd0691c`. Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Dependency-security and final packaging iteration

- Production parsing dependencies are pinned to `adm-zip 0.6.0` and `fast-xml-parser 5.7.0`. Vite and the React build plugin are development-only, and both packaged `app.asar` files reject their presence while verifying the two runtime versions from the embedded package manifests.
- Electron Builder is upgraded to 26.15.3. The Windows package verifier now declares `7zip-bin 5.2.0` directly instead of relying on a transitive build dependency.
- Tool preparation no longer uses the vulnerable `extract-zip` package. The replacement rejects absolute or traversing paths, backslash-based Windows escapes, links and special files, duplicate/case-insensitive collisions, exclusive-create races, excessive entry counts, and more than 4 GiB total uncompressed data. It successfully rebuilt the Linux and Windows tool trees from the actual reference archives.
- Full `npm audit`, including development dependencies, reports zero vulnerabilities. The real Magisk 29.0 APK metadata/signature/adaptive-icon test and QIL XML/flash/backup tests remain green. scrcpy now drains both process pipes after its startup listeners are removed, preventing a verbose long-lived session from blocking on a full OS pipe. The complete Node + Sites and packaged-release suite passes 243/243.
- The final Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, ELF compatibility and ADB/Fastboot/scrcpy/QIL smoke. USB remains unavailable in this WSL distribution, so device-side Linux acceptance is still pending.
- Final Windows SHA-256 is `514108815f0f0303bef1314a4009a4dc5ad6176f5bfdf442d6118ed9c46db108` (171,537,545 bytes). Final Ubuntu SHA-256 is `5c73ef12f133dd4d67db0d3913a4525e5cb5f07940b95a4731e1f847e0885691` (173,690,702 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## scrcpy stop ownership and release-boundary iteration

- The renderer no longer returns a task ID when stopping projection. It sends only the validated device serial; the desktop process owns the serial-to-task mapping and resolves the exact task internally, preventing a stale or forged renderer task ID from releasing another session.
- A second projection request for the same serial is rejected before a new task or power blocker is registered. A power-blocker initialization failure is covered by the same cleanup boundary and cannot leave a ghost task.
- Manual stop waits for the real scrcpy process exit before releasing its task slot. An unresponsive window receives a forced termination after the graceful timeout; if the process still cannot be proven stopped, the task and concurrency slot remain active and the user receives an explicit error.
- Full `npm audit`, including development dependencies, remains at zero vulnerabilities. The complete Node + Sites and packaged-release suite passes 244/244. The final Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, ELF compatibility and four-tool smoke; USB remains unavailable in WSL.
- Final Windows SHA-256 is `401e367aeb6daa937c89afcf930da3a4f3f4c6115b5e7d8590ad5a79178b9453` (171,537,813 bytes). Final Ubuntu SHA-256 is `e767ac47fd9c91c7ccfb502b29836a8780fb4bc9acf02eb775a78f71e5328993` (173,696,886 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Backup-cleanup truthfulness and maintenance-isolation iteration

- A failed 9008 backup now reports the cleanup outcome returned by the desktop process. Immediate deletion is shown only after the owned incomplete directory is actually removed; a cleanup failure is labeled for retry on the next application start instead of being misreported as deleted.
- Tool-directory migration is rejected while any task is running, is itself tracked as a maintenance task, and blocks new work until the copy, settings persistence and registry switch have completed. A failed registry switch rolls the saved tool path back to its previous value.
- Task admission now uses a nested pause counter, so tool migration and tray shutdown can overlap without either path prematurely re-enabling new tasks.
- The complete Node + Sites and packaged-release suite passes 246/246, and full `npm audit` including development dependencies reports zero vulnerabilities.
- The rebuilt Ubuntu package passed the approved WSL2 `Ubuntu-26.04` environment on Ubuntu 26.04.1 LTS x64: all 34 host ELF files remain inside the Ubuntu 22.04 compatibility baseline; the desktop process remained alive for 15 seconds; second launch reused the primary instance; ADB, Fastboot, scrcpy and QIL executed without missing libraries. USB is still not passed through, so Linux device-side acceptance remains pending.
- Final Windows SHA-256 is `a04e309a7c267849b9dd6cf4f327ced03bbdc6a35d12d3ba77da9f7531eec977` (171,538,087 bytes). Final Ubuntu SHA-256 is `5e113fb3c7bb75dd06787fcddcaacf1d31b354ca303e546fb1ac5de4d0d8a5d6` (173,698,472 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Atomic tool-migration overwrite iteration

- Tool migration no longer writes directly into an existing conflict target. Every source is opened as a stable regular file without following a final symlink, copied through an exclusively created file, and checked again for identity and metadata changes before acceptance.
- The overwrite choice now stages the complete payload in a uniquely named sibling file and atomically replaces the destination. This prevents a target link or hard-linked external file from redirecting or sharing the write, while copy and auto-rename retain exclusive-create collision handling.
- A cross-platform regression test creates a real external hard link and proves that overwrite replaces only the selected target entry. The external file remains byte-for-byte unchanged and no migration staging file is left behind. The test passes under both Linux/WSL and Windows-native Node.
- Both packaged `app.asar` files are required to contain the no-follow, exclusive-create, file-identity and atomic-rename gates. The complete Node + Sites and packaged-release suite passes 247/247; full `npm audit` including development dependencies remains at zero vulnerabilities.
- The final Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, Ubuntu 22.04 ELF-baseline and ADB/Fastboot/scrcpy/QIL smoke. USB remains unavailable in WSL, so Linux device-side acceptance is still pending.
- Final Windows SHA-256 is `925014863d7df73a2a9927684be2d68ee9e70829f7d12bc95e3105f7231e9bd1` (171,538,256 bytes). Final Ubuntu SHA-256 is `f4c786ba4179391019ceffeef4d6b40db69df69fb8226534bca12def0606baf4` (173,695,360 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## ADB file-push semantic-result release iteration

- ADB file transfer no longer treats process exit code 0 as sufficient proof of success. The service requires a positive non-zero `file(s) pushed` summary and rejects `failed to copy`, `0 files pushed`, or ambiguous output with `ADB_PUSH_FAILED` while preserving the full tool output for the result page.
- Completed, failed, blocked, skipped, and cancelled push outcomes now retain one stable task type, `ADB 文件传输`, so the session result page does not substitute a result title for the requested task category.
- Both packaged `app.asar` files must contain the semantic push gate. The complete Node + Sites and packaged-release suite passes 249/249; full `npm audit`, including development dependencies, remains at zero vulnerabilities.
- The Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, Ubuntu 22.04 ELF-baseline, and ADB/Fastboot/scrcpy/QIL smoke. USB remains unavailable in WSL, so Linux device-side acceptance remains pending.
- Final Windows SHA-256 is `d7557ba3c53830b45af130c2c8b2486d5c9211565122f80bd27155dc43fbaac4` (171,538,479 bytes). Final Ubuntu SHA-256 is `eaabaf68406aea5d44aaccce32ab573e7be7c1298d8364abec96e3a87cb0f5e2` (173,695,242 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Session-result semantics and visible-brand alignment iteration

- Every direct session-result branch now records an explicit task type. Wireless ADB, APK install, projection, mode switching, Fastboot reboot, Firehose verification, partition scanning and 9008 package preflight no longer rely on the result title as an implicit category.
- Fastboot post-reboot `unauthorized`, timeout and ambiguous-reselection outcomes now carry warning tone and failed status. A normally ended projection uses the neutral completed state. Notification clicks normalize the same result before opening it, so the modal and retained session history cannot diverge.
- Malformed or legacy notification data without a task type displays `任务类型未记录`; it never presents the result title as if it were the requested task category. Both packaged `app.asar` files require this marker.
- The remaining visible module-header brand and logo alternative text now use the confirmed `AndroidDrviceHelper` name. Compatibility-sensitive backup directory and manifest identifiers were intentionally preserved.
- The complete Node + Sites and packaged-release suite passes 252/252; full `npm audit`, including development dependencies, remains at zero vulnerabilities. The rebuilt Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, Ubuntu 22.04 ELF-baseline and four-tool smoke.
- Final Windows SHA-256 is `ced6ade99740bbb7c75fbfc368a51a9c6e9625b39695d7c92ecef308285e4685` (171,538,893 bytes). Final Ubuntu SHA-256 is `55f22ed247d513cac198b068e60115a0af9e60dfae43e1c2b75e1d9010bc56b2` (173,701,748 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## API-level audio boundary and Ubuntu 26.04 WSL2 revalidation

- The projection setup now treats API Level 33 as the authoritative Android 13 audio boundary. This avoids disabling audio when an OEM reports a non-numeric Android release name, while retaining Android-major fallback only when API Level is unavailable.
- The bundled scrcpy 4.1 help confirms that audio capture failure falls back to video-only mirroring unless `--require-audio` is supplied; the application deliberately does not add that flag. Devices below API 33 receive `--no-audio` from the confirmed UI path and remain eligible for video projection.
- The latest Ubuntu package was rechecked in the user-approved WSL2 `Ubuntu-26.04` environment (Ubuntu 26.04.1 LTS x64): the desktop process remained alive for 15 seconds, the second launch reused the primary instance, and ADB, Fastboot, scrcpy and QIL all started without missing host libraries. USB remains unavailable in this WSL distribution, so Linux device-side acceptance is still tracked separately.
- The complete Node + Sites and packaged-release suite passes 254/254; full `npm audit`, including development dependencies, reports zero vulnerabilities.
- Final Windows SHA-256 is `7e9808c66488c517235248561fbe9a49eb3fb201ef6d3c8c702165b53180a3ee` (171,538,810 bytes). Final Ubuntu SHA-256 is `26c0b455ce8cee3e84172e13670918d47b2b70aa4e62b60410868b48b6a83db6` (173,702,382 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Manual ADB-offline recovery and truthful Ubuntu terminal launch

- Selecting an ADB device whose list state is `offline` now exposes a visible `处理 ADB 离线` action on the device overview. It opens the same guarded recovery dialog used for server conflicts, including copyable commands and a separate explicit-confirmation restart action; no external ADB server is terminated silently.
- The application deliberately does not invent an automatic “persistent offline” timer or refresh count. That automatic prompt remains pending until the product threshold is confirmed, while the new manual route is immediately usable for a single observed offline state.
- Ubuntu driver installation still copies the exact `apt install <bundled .deb>` command and leaves `sudo` to the user. The terminal bridge now resolves only after `x-terminal-emulator` emits a real spawn event and returns `TERMINAL_LAUNCH_FAILED` when the launcher cannot start instead of falsely reporting success.
- The release verifier now checks the terminal helper and its IPC caller as a separate dependency boundary instead of incorrectly searching for terminal markers inside the scrcpy service. Both final packages contain the helper and complete main-process dependency closure.
- The complete Node + Sites and packaged-release suite passes 257/257; full `npm audit`, including development dependencies, reports zero vulnerabilities. The Ubuntu package again passes the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke.
- Final Windows SHA-256 is `172c1109881b6f000eacebc0b1e312f5c85cd5f03c900d679f2a53f4c81f0304` (171,538,140 bytes). Final Ubuntu SHA-256 is `68e3cd9bc74a06eb5dc60ea5a870a77e68672a1a760dd1abba26b4fc0626a76e` (173,698,692 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## ADB-offline wording boundary and locked-release rebuild

- Browser QA selected the real offline wireless device tab, opened the manual recovery action and confirmed that copyable commands, the no-silent-termination warning and the explicit ADB restart action remain present without disturbing the horizontal device strip or task rail.
- A single observed `offline` state no longer opens a dialog titled `ADB 设备持续离线`. The manual dialog now uses the factual title `ADB 设备离线`; the UI test explicitly rejects the former title until a persistent-offline duration or refresh-count threshold is confirmed.
- Both desktop releases were rebuilt with the dependency-lock Electron 44.0.0 after the renderer change. The complete Node + Sites and packaged-release suite remains at 257/257, and full `npm audit` remains at zero vulnerabilities.
- The final Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and ADB/Fastboot/scrcpy/QIL smoke. USB is still not passed through, so Linux device-side acceptance remains pending.
- Final Windows SHA-256 is `b3fd6c10f2db6bfc1c2e21ce50376eb568860c838d167a468d1ea5e1beb8c6f1` (171,537,955 bytes). Final Ubuntu SHA-256 is `81da17255768d2a3a6097cafc8117b92cd3d163af5bf10a0819b35535f6f1174` (173,698,850 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Confirmation re-entry protection and Ubuntu 26.04 WSL2 iteration

- APK install, downgrade confirmation, projection startup, ADB service recovery, ADB-to-Fastboot, ADB-to-9008, and every Fastboot/9008 risk-warning dialog now use synchronous re-entry guards. A rapid repeated click can submit only the first confirmation; the active dialog disables closing and shows a truthful `正在提交…` or `正在重启…` state.
- Fastboot direct flash, 9008 partition flash, and 9008 full-package flash also have operation-level guards before the first asynchronous boundary. This closes the no-warning execution path without changing the approved concurrency policy: later intentional APK tasks remain possible, different devices may still run in parallel, and 9008 remains globally single-device.
- The complete Node + Sites and packaged-release suite passes 261/261; full `npm audit`, including development dependencies, reports zero vulnerabilities.
- The rebuilt Ubuntu package passed the approved WSL2 `Ubuntu-26.04` environment on Ubuntu 26.04.1 LTS x64: the desktop process remained alive for 15 seconds, a second launch reused the primary instance, and ADB, Fastboot, scrcpy and QIL all started without missing host libraries. The product baseline remains Ubuntu 22.04+ x64; USB is not passed through in WSL2, so Linux device-side acceptance remains pending.
- Final Windows SHA-256 is `9dde0784c5ad7e868b87e950ea14806f8a304b40eff07cfe58fa826fdcd6a3a3` (171,538,786 bytes). Final Ubuntu SHA-256 is `3d377ee3a698d92afe2428858bdfc5126b999b27d0103567091f85535b8bcea1` (173,695,782 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Device-level operation mutual-exclusion iteration

- Fastboot flash and reboot now share one synchronous renderer operation guard. While either action is active, image selection, partition editing, slot controls, flash submission and all four reboot targets are disabled together, matching the existing main-process same-device mutex instead of letting the user submit a request that can only be rejected later.
- Sahara/Firehose probe, GPT scan, full backup, partition flash and full-package flash now share one renderer-side 9008 execution boundary. Every 9008 subpage derives one `edlBusy` state, prevents tab switching and disables all competing device-I/O controls while an operation runs; the process-level global single-9008 coordinator remains the authoritative fallback.
- Wireless pairing/connection, favorite reconnect, file-push collision decisions, projection controls, Programmer probe, tool migration, first-run persistence, risk persistence and Ubuntu terminal launch also reject repeated confirmation events before the first asynchronous boundary.
- The complete Node + Sites and packaged-release suite passes 264/264; full `npm audit`, including development dependencies, reports zero vulnerabilities. The rebuilt Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke.
- Final Windows SHA-256 is `3151a96895dd86cfae0bec49265476b7b550fbc708a1f366160805b77b5c337f` (171,538,530 bytes). Final Ubuntu SHA-256 is `a1d12b2176bf7d1ada0f02fb75e59f92d29a0a414bf962f57afab3e6cc63191d` (173,699,392 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Automated WSL2 read-only device discovery

- The Ubuntu release smoke now runs read-only ADB, Fastboot and QIL device enumeration against the final extracted package, in addition to the existing linkage, tool-version, 15-second desktop and single-instance checks.
- ADB discovery uses a temporary loopback port after removing inherited external-server overrides, then always stops that isolated server. QIL discovery snapshots the vendor log directory and removes only files attributed to the spawned process on both success and failure; pre-existing logs remain untouched.
- Ubuntu 26.04.1 WSL2 returned zero ADB, Fastboot and QIL devices. The script reports `detected: 0` explicitly, no test-owned ADB/QIL process or extraction directory remained, and no device-side acceptance is inferred until USB passthrough is available.
- The complete Node + Sites and packaged-release suite passes 268/268, including a real failing child-process check that preserves the PID required for scoped QIL cleanup. The existing final package files are unchanged: Windows SHA-256 remains `3151a96895dd86cfae0bec49265476b7b550fbc708a1f366160805b77b5c337f`; Ubuntu SHA-256 remains `a1d12b2176bf7d1ada0f02fb75e59f92d29a0a414bf962f57afab3e6cc63191d`.

## Final result

## Target-rejected Programmer classification and final Ubuntu 26.04 WSL2 release

- Qualcomm QIL 1.2.4 source defines `Specified device programmer file ... is invalid` together with a target-originated Sahara reset as a fatal end-of-image-transfer failure. The service now recognizes only that exact rejection family and assigns `EDL_PROGRAMMER_REJECTED_BY_TARGET`; generic timeouts and missing files are not misclassified.
- A rejected Programmer cannot produce a Firehose authorization token. The task result states that the target rejected the Programmer, ends the 9008 session, disables all read/write paths and instructs the user to long-press power to restart. No risk-confirmation override is exposed because the protocol has already been reset by the target.
- Both final packaged applications are required to contain the backend status marker and the dedicated user-facing result. The complete Node + Sites and packaged-release suite passes 270/270; full `npm audit`, including development dependencies, reports zero vulnerabilities.
- The final Ubuntu package passed the user-approved WSL2 `Ubuntu-26.04` environment on Ubuntu 26.04.1 LTS x64: the desktop process remained alive for 15 seconds, a second launch reused the primary instance, and ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL all ran without missing libraries. Isolated read-only ADB/Fastboot/QIL discovery returned zero devices because USB is not passed through; no test-owned server, QIL process or temporary extraction directory remained.
- Final Windows SHA-256 is `89c146212c18d00100fcc4b09dcdd01887dbd4e5fb319f89e8ebde9c482f5046` (171,539,413 bytes). Final Ubuntu SHA-256 is `b35df065a086887ed088b996dff521a0ee19bc123147928a2a4cf591708657f2` (173,692,406 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Installed Ubuntu package acceptance

- The final `.deb` was installed through Ubuntu APT in the user-approved WSL2 `Ubuntu-26.04` distribution. APT resolved the package's declared `libxss1` dependency, registered `androiddrvicehelper 1.0.0`, installed the desktop entry, and preserved mode `4755` on `chrome-sandbox`.
- The release smoke now accepts an explicit installed application root as well as a `.deb` artifact. Running it against `/opt/AndroidDrviceHelper` verified all host linkages, ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1, QIL with its bundled compatibility libraries, read-only three-mode discovery, a 15-second desktop process and single-instance behavior.
- USB was not passed through, so installed-path discovery truthfully returned zero ADB, Fastboot and QIL devices. After acceptance, a simulated removal proved that only AndroidDrviceHelper and the newly installed `libxss1` would be removed; both were then removed and the installation directory and test processes were confirmed absent.
- The complete Node + Sites and packaged-release suite passes 271/271. Release artifacts are unchanged: Windows SHA-256 remains `89c146212c18d00100fcc4b09dcdd01887dbd4e5fb319f89e8ebde9c482f5046`; Ubuntu SHA-256 remains `b35df065a086887ed088b996dff521a0ee19bc123147928a2a4cf591708657f2`.

## Notification invalidation and shutdown cleanup

- Clearing retained session results now removes each matching desktop notification from the application registry, detaches its click handler, and only then closes the operating-system notification. A stale notification can no longer reopen a result that the user deleted.
- A successful tray-exit shutdown closes and invalidates every remaining notification after all supervised processes and task cleanup have finished. If process or task cleanup cannot complete, the application stays running and notifications remain available with the retained results.
- Both final packaged applications must contain the shared notification-lifecycle module, its IPC caller, and the tray-shutdown cleanup call. The complete Node + Sites and packaged-release suite passes 273/273; full `npm audit`, including development dependencies, reports zero vulnerabilities.
- The rebuilt Ubuntu package passed the approved WSL2 `Ubuntu-26.04` smoke on Ubuntu 26.04.1 LTS x64: the desktop process remained alive for 15 seconds, the second launch reused the primary instance, and ADB 37.0.1, Fastboot 37.0.1, scrcpy 4.1 and QIL ran without missing host libraries. Read-only discovery returned zero devices because USB is not passed through.
- Final Windows SHA-256 is `b5113a8a82d5db6059651f521064353a2e33f2f73a818ff2c1f1c59776ccc8c9` (171,540,304 bytes). Final Ubuntu SHA-256 is `fce779f0fa3ce9edac768560af8fff77b74ee94c52e12839dfe06e2fa12c4ccb` (173,704,620 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Concurrent result clearing and notification attribution

- A delayed `close` event from a replaced operating-system notification can no longer remove the newer notification that reused the same result ID. Registry cleanup verifies the exact notification object before deleting it.
- Every task notification body now carries the frozen initiating-device name and explicit task type before the operation detail. This makes failure notifications self-contained even when the title or tool output omits one of those fields.
- `清除全部` captures the visible result IDs before awaiting desktop-notification cleanup, then removes only that snapshot. A task that completes while notification cleanup is in flight remains in the session result list and keeps its notification.
- The complete Node + Sites and packaged-release suite passes 276/276; full `npm audit`, including development dependencies, reports zero vulnerabilities. The rebuilt Ubuntu package again passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance and four-tool smoke; USB remains unavailable to the WSL distribution.
- Final Windows SHA-256 is `0e415b2f5cd98e7aab09c0f6d0a4c8b8d5b8ff8f5648b2ee39ea8c9f88edd25f` (171,540,105 bytes). Final Ubuntu SHA-256 is `2a4acf0b65261f5b8bef002e2e51a11bb38e02b2b4d23f0acf83c89155dd018f` (173,705,172 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Atomic notification display rollback

- Desktop notifications are now registered before display and rolled back atomically if the operating system rejects `show()`. The failed instance loses its click handler, is closed, and is removed from the registry before the error returns to the renderer.
- This prevents an unavailable notification service from leaving an invisible retained entry that would distort later replacement, result clearing, or tray-exit cleanup.
- The complete Node + Sites and packaged-release suite passes 277/277; full `npm audit`, including development dependencies, reports zero vulnerabilities. The final Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 desktop, single-instance and four-tool smoke; USB remains unavailable to the WSL distribution.
- Final Windows SHA-256 is `9ffdbe2afa9a1bba3fe2f22971eea0abe4615b7e815166bd7d6241c833eefa6a` (171,540,138 bytes). Final Ubuntu SHA-256 is `08c6f997c529f9a2cc6df1a6df2f15b300938d4a38a30c03f311ed9b64a0b08b` (173,711,610 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

## Complete 9008 backup package verification

- Backup completion verification now reopens and hashes the final `manifest.json` and every generated `rawprogramN.xml` in addition to all partition images and GPT payloads. A backup is not committed unless every executable package-metadata and data file passes the same size and SHA-256 check.
- The standard `SHA256SUMS` file covers the exact verified package set and excludes only itself, so later changes to a restore sector mapping or trusted product manifest are independently detectable.
- A verifier that omits a file, returns another algorithm, or reports an incomplete count fails with `BACKUP_VERIFY_FAILED`; the existing owned-staging cleanup path then removes the incomplete backup.
- The complete Node + Sites and packaged-release suite passes 277/277; full `npm audit`, including development dependencies, reports zero vulnerabilities. The rebuilt Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 desktop, single-instance and four-tool smoke; USB remains unavailable to the WSL distribution.
- Final Windows SHA-256 is `ae619a8b938f51cc9911b39c587ccce10c90ccab803a5b16cb726401f9f6f821` (171,540,423 bytes). Final Ubuntu SHA-256 is `65e89cb94d75f0a419fb3b8eae9af1af7b478bf48b5b14cd0d1f17537fb1ab06` (173,708,912 bytes). Both checksum files verify successfully; Windows Authenticode remains `NotSigned`.

passed

## 9008 backup restore checksum preflight

- Selecting a QIL/QFIL directory package now parses the standard `SHA256SUMS` file and independently rehashes every listed file before any full-package write. The required coverage includes every image referenced by `rawprogramN.xml`, all detected `rawprogramN.xml` and `patchN.xml` files, and the trusted `manifest.json` produced by this application. No unconfirmed package-size or checksum-file-size product limit is imposed.
- A checksum mismatch, malformed or duplicate checksum line, unreadable listed file, or missing required entry is surfaced as a high-risk package warning. Backups created by this application also warn when `SHA256SUMS` itself is missing. These remain confirmable warnings according to the approved preflight policy: the modal states the brick risk, defaults to cancel, and requires both the acknowledgement checkbox and explicit continue action.
- This iteration changes only validation and warning copy; the approved horizontal device strip, ADB-contained projection entry, shared control/task-rail width and collapsible task rail are unchanged. Browser visual QA was not repeated because no layout or interaction structure changed.
- The complete Node + Sites and packaged-release suite passes 278/278; full `npm audit`, including development dependencies, reports zero vulnerabilities. The rebuilt Ubuntu package passed the approved Ubuntu 26.04.1 WSL2 15-second desktop, single-instance, four-tool and read-only ADB/Fastboot/QIL discovery smoke; USB is not passed through, so device discovery truthfully returned zero devices.
- Final Windows SHA-256 is `09a33e2ef4a9ad7b58db7ce3efdf22775d8224610e1888a308d8cedc6f01b206` (171,541,448 bytes). Final Ubuntu SHA-256 is `9aef5966cd51a79be1abe6192a80eedb8c3440e51c1aafcd1bf4154f6e95cab8` (173,705,064 bytes). Windows Authenticode remains `NotSigned`.

## Final Ubuntu 26.04 WSL2 installed-package acceptance

- The exact final `.deb` with SHA-256 `9aef5966cd51a79be1abe6192a80eedb8c3440e51c1aafcd1bf4154f6e95cab8` was installed through APT in `Ubuntu-26.04`. APT registered `androiddrvicehelper 1.0.0`, resolved the declared `libxss1` dependency, installed the desktop entry and command link, and preserved root-owned mode `4755` on `chrome-sandbox`.
- The smoke suite ran from `/opt/AndroidDrviceHelper`, not an extracted staging directory. The desktop stayed alive for 15 seconds, a second launch reused the primary instance, and the packaged ADB, Fastboot, scrcpy and QIL executables started without missing host libraries.
- Read-only ADB, Fastboot and QIL discovery returned zero devices because USB is not passed through to this WSL2 distribution. This evidence covers installation and host compatibility only; it does not claim Linux device-side acceptance.
- A simulated removal first proved that only the application and the dependency added by this test would be removed. Both packages were then removed, and the installation root, command link, desktop entry, test process and owned smoke directory were confirmed absent.
