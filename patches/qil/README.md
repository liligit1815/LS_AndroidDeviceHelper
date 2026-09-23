# QIL 1.2.4-lsadh.3 Windows compatibility patch

This locally modified Qualcomm Image Loader is based on upstream commit
`319ded696d0fc934a5eebfcbf40659e4b5ed062d` (QIL 1.2.4). It is not an official Qualcomm
release. `provenance.json` pins the source archive, all patches and every changed
source file by SHA-256.

## Behavior

`--firehose-oem=ZTE` explicitly adds the literal `Oem="ZTE"` attribute to QIL's
automatically generated Firehose `configure` packets. The attribute survives
payload negotiation retries. Omitted or empty values retain the standard packet;
other values are rejected before device access. The setting is carried through
`DownloadBuildOptions`, online/offline image operations, flash-information probing,
and the explicit reset API. Reused loaders clear it between commands. This does
not rewrite user-supplied XML files containing their own `configure` tags.

The third patch handles the observed NX809J storage-response sequence. Only while
an explicit ZTE `getstorageinfo` request is active, four numeric information fields
(`wManufacturerID`, `bNumberLu`, `TotalLogicalBlocks`, `qUnitSizeInBytes`) may precede
the final status. Each is accepted at most once per request. Unknown, duplicate,
invalid or overflowing information fields fail the request. Information alone is
never treated as success: a current-packet, complete `ACK` is required; `NAK`/`NACK`
fail and missing status retains transport failure/timeout behavior. Prefixes such
as `A`, empty values and values left from previous log packets cannot become ACKs.
ZTE storage requests ask for `print_json="1"`, supported by the examined NX809J
programmer, so QIL's existing storage-info parser receives the actual geometry;
the patch does not infer sector size from capacity metadata.

The fourth patch completes the default ZTE flash-information query. The whole-device
query uses upstream's special index 65210, which reports no per-LUN capacity on the
observed device. When no partition index was explicitly supplied, the patch uses
the device's actual `num_physical` value (strictly 1 through 32) to query each LUN.
Every query still requires its own final ACK and obtains geometry from its own
storage JSON. Missing or invalid LUN counts fail without assuming a count or sector
size. `--skip-lun-info`, explicit partition-index lists, and other OEMs retain their
existing query choices. A requested reset is deferred until the final automatic
LUN query. Decimal geometry strings are displayed as decimal values rather than
being incorrectly prefixed with `0x`.

The upstream CLI's existing row numbering for explicitly supplied sparse LUN lists
is unchanged; automatic enumeration produces the consecutive indexes 0 through
`num_physical - 1`.

This addresses the observed programmer rejection `Tool doesn't come from ZTE`.
It does not replace the programmer, change drivers, skip Sahara, disable hardware
verification, change storage matching rules or make any claim that arbitrary ZTE
devices will connect. Model selection and real-device validation remain the
application's responsibility.

## Build

From the application repository in PowerShell:

```powershell
pwsh -File scripts/build-qil-windows.ps1
```

The script uses the existing Visual Studio installation (default generator
Visual Studio 18 2026, MSVC v142), Windows SDK and upstream vendored static
dependencies. It does not install system components. Parameters allow selecting
another compatible Visual Studio path, generator, toolset, cached upstream archive
or isolated output directory. Archive download is only needed if no cached copy
exists. Existing modified source files fail checksum validation instead of being
overwritten. The original review copy is never edited.

Outputs are under `release/qil-oem-build/artifacts/`: `qil.exe`, SHA-256 sidecar,
build record and unchanged upstream license files. The script itself does not
replace the application's bundled tool. Build logs and generated simulation XML
remain under `release/qil-oem-build/`.

The recipe is reproducible from pinned inputs. The upstream program embeds build
date/time and the MSVC toolchain can embed local paths, so a rebuild is not promised
to be byte-for-byte identical. Record each actual binary's SHA-256.

## Offline verification

The optional native test uses the real upstream FirehoseLoader implementation in
its simulation mode with a null transport, plus test-only fake reads/writes for
storage-response packet sequences. It parses the CLI option, checks the
allowlist and default, verifies application command coverage, generates the actual
configure XML, runs the actual payload-negotiation handler to exercise a retry,
compares the standard packet with the ZTE packet after removing only the OEM
attribute, and confirms clearing a reused loader removes the setting. Test-only
private-member access and fake transport injection do not change production
compilation. Storage cases cover final ACK, NAK, stream closure before ACK, unknown
fields, duplicates, numeric overflow and negative values, invalid status values,
another OEM/command, and independent requests as for separate LUNs. No device
enumeration, programmer download, read or write command is executed by this build
script. Additional tests cover LUN counts 1, 6 and 32; missing, malformed, signed,
overflowing and out-of-range counts; explicit, skipped and non-ZTE query choices;
and decimal geometry formatting. `qil --help` is the only executed production CLI
command.

## License

Preserve upstream `LICENSE.txt`, `THIRD_PARTY_NOTICES.md`, and `LICENSES/` when
distributing the patched binary. Existing Qualcomm copyright and SPDX notices in
all changed source files are retained. The source patch is shipped alongside the
application's third-party records; it does not imply Qualcomm endorsement.
