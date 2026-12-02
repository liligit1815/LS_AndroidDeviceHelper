# Project Instructions

## Source repository

- The repository root contains the current Windows application, with production UI in `src/production/` and an isolated mock in `src/prototype/`. The previous outer workspace and `ui-prototype/` nesting were consolidated on 2026-09-23.
- Keep only source, tests, project assets and documentation in Git. Generated tools, binaries, external inputs, raw device logs and build outputs are excluded; see `docs/building.md`. Keep existing third-party license bytes unchanged.
- `README.md` and `package.json` describe the current application. Historical release and QA entries describe their original dates; their archived attachments are not included in the source repository.

## Release version tracking

- 2026-10-04 scope update: the user requests complete VioletToolBox functional parity and further expansion of LS_AndroidDeviceHelper. Earlier exclusions of brand tools and boot patching no longer define this iteration. Track every feature against the source inventory in `docs/violet-feature-inventory.md` and the parity matrix; do not equate a button, mock, or dependency placeholder with completion. Preserve existing device identity, storage verification, task binding, and Windows 11 requirements.
- The updated visual direction is Miuix component behavior adapted to the existing React desktop application with an ice-blue palette, rounded grouped cards, clear state explanations, searchable functions, and progressive disclosure of advanced options. Keep the horizontal device tabs and persistent task rail. Native Compose Miuix is not a React dependency; document the component correspondence honestly.

- Every updated release delivered to the user must increment the application version, including test installers. Never distribute changed contents under a previously delivered version number.
- Windows releases must bundle only the user-provided OPLUS Driver 3.2.1 installer for drivers and automatically run it during app installation. Remove the previous separate Google, Qualcomm userspace/WinUSB, QDLoader and Qualcomm-Driver packages from Windows artifacts. The Windows settings page must offer one OPLUS driver entry. Driver scope includes ADB, Fastboot and traditional 9008 COM; do not bulk uninstall unrelated Windows driver-store packages.
- Use `package.json` as the version source of truth; keep the root versions in `package-lock.json` synchronized. UI version labels and installer filenames must derive from this version, never hardcode a separate display version.
- Starting with 1.0.3, support only Windows 11 x64 (build 22000 or later). Do not restore Ubuntu/Linux runtime, drivers, packaging or support claims. Keep this system requirement in README.md; remove obsolete Ubuntu tools, drivers, vendored builds and installers from the project. Retain changelog/QA text for traceability, Windows-only exclusion tests and upstream licenses required by Windows tools.
- For each release, add its version, date, changes and validation limits to `CHANGELOG.md`; record the final artifact checksum in `design-qa.md`. Default to incrementing the patch version for test iterations and fixes.

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Durable UI decisions from browser annotations:

- Device navigation update (2026-09-22): clicking any top device tab selects that device and opens 设备总览, including an already selected tab. After a successful manual refresh finishes all discovery sources, exactly one discovered device is automatically selected and opens 设备总览. Zero or multiple devices keep the current page/selection; discovery errors must not infer a unique device from incomplete results. Refreshes triggered by wireless/reboot/recovery operations do not navigate. This overrides the R3 device-tab workspace navigation and single-device manual-refresh rules below.

- Release 1.0.6 (2026-09-22) carries the device navigation update and the 9008 reboot discovery-timeout fix. The installed QIL 1.2.4 takes about 5.1 seconds to enumerate even zero devices on the test PC; do not apply ADB/Fastboot's 3-second scan limit to EDL. Pre-reboot enumeration failures must keep the reboot unsent, and post-reboot scans must respect the remaining association window.

- 9008 validation feedback (2026-09-22): show explicit running and failed validation states, retain the result per device across page changes, and keep reads/writes disabled until matching hardware verification succeeds. Release 1.0.7 preserves failed QIL diagnostics and bridge error fields. The NX809J entered EDL on 1.0.6 but its real hardware probe timed out after 120 seconds; do not describe status/diagnostic improvements as proven protocol compatibility or bypass the hardware rules.

- 1.0.8 investigation (2026-09-22): the retained NX809J log contains the device-side Firehose error `Tool doesn't come from ZTE`. The user's successful 中兴家族工具箱 1.2.8-beta2 uses the identical Programmer but sends `Oem="ZTE"` in configure. Keep this explicit protocol setting limited to the five `edlconfigureplan=zte` catalog entries; it is not hardware authorization. The local QIL patch must cover generated configure retries and all operation paths, preserve original licenses and carry a verifiable source/build record. Real QIL flash-info tables, rather than requested-option echoes, supply storage facts.

- NX809J hardware evidence (2026-09-22): after controlled identity-checked ADB→EDL transitions from an empty EDL baseline, this sample consistently returned EDL CID `046A`. QIL `1.2.4-lsadh.3` completed the real Firehose queries and returned UFS with all six LUNs at 4096-byte blocks. The explicit NX809J `edlChipIds` rule is traced in `docs/edl-nx809j-validation-1.0.8.md`; it is not an Android SoC ID mapping or a claim that this CID uniquely identifies the model. Preserve storage matching and complete-geometry gates. Other models must not inherit this identity rule.

- Keep the standalone mock preview separate from the R5 production interface. Support Magisk, KernelSU and APatch, open module WebUI through the phone manager, and support full OTA Payload extraction. The 1.0.5 validation scope is recorded in `docs/r5-release-validation.md`.

- R5 annotations (2026-09-10): replace File Transfer with File Management inside ADB, using a device-directory explorer with path navigation, file list, selection, import and export. Add Software Management for installed-device apps; move APK installation inside that area and remove the top-level APK tab. These flows are implemented in the accepted R5 production UI; the independent prototype remains simulated.

- R4 annotations (2026-09-10): remove the breadcrumb, page title, description and target summary from ADB/Fastboot/9008 workspaces; also remove the flash workflow step strip. Start directly with functional tabs or the existing 9008 hardware-check panel. Remove ADB's Device Reboot tab and its duplicate logic; keep the overview reboot dropdown. Preserve target-bound confirmations and unavailable-operation guards; explain blocked controls near the operation instead of restoring the deleted header.

- UI redesign approved on 2026-09-09: design original ice-blue layouts; competitor screenshots are functional references only and must not be copied. Preserve the LS/AndroidDrviceHelper brand and horizontal device tabs; current navigation is 设备总览, ADB 工作台, Fastboot 工作台, 9008 工作台, 模块管理, 固件工具, 设置与诊断. Keep mirroring within ADB.
- The user selected displayed visual option 1 (冰川工作台) on 2026-09-09 and later accepted R5 production implementation. The accepted layout is preserved in src/production/ and the isolated mock in prototype.html and src/prototype/. Original exploration images were archived outside the source repository.
- R3 browser annotations override the original concept: remove the separate connection-information panel and show device details in two columns within one panel. Put manual device refresh at the far right of the top bar; it must not auto-select a device. Replace overview refresh with a reboot-target dropdown and remove the overview connection-diagnosis button. Remove the Application Settings tab. Split the former flash-mode tabs into Fastboot 工作台 and 9008 工作台 sidebar entries; device tabs select the device and navigate to its matching workspace (ADB, Fastboot/Fastbootd, or 9008). Existing tasks retain their original target when navigation changes.
- The redesign and acceptance sequence is complete for R5. Keep the mock isolated from live device/driver IPC. The production entry uses the accepted real-service implementation.
- Redesign scope retains existing capabilities and expands selected-device details plus live resource information; include module-management and Payload-extraction prototype flows. Reference-only menu entries such as brand-specific tools and Boot patching are outside this iteration.

- Keep connected devices in a horizontal tab strip. Device labels may adapt to available width and device count, but the selected device and connection state must remain legible.
- Keep the top-right control region aligned to the task rail and drive both expanded widths from the same layout token.
- The task rail collapses toward the right and restores from the compact rail without losing the current task state.
- Do not expose 投屏 as a standalone primary-navigation item. Keep the full scrcpy entry inside the ADB workspace; the device overview may retain a high-frequency start/stop shortcut.
- Report OPLUS driver installation cancellation, failure and required reboots explicitly. Do not represent a missing-driver USB interface as an online Fastboot device, including hardware ID USB\VID_18D1&PID_D00D.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.
