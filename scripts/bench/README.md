# Windows native benchmark

## Exchange between clean machines

Use the manual **Frame board exchange** workflow on the intended commit. It builds instrumented copies with release optimizations disabled. The Windows sender serves one synthetic image on loopback and uploads only the detached board. The default `linux` editor under Xvfb runs in its own network namespace with only loopback and no default routes. Rust dependencies are fetched beforehand, and Cargo builds offline inside the namespace. Choose `macos` to run the same editor with native WKWebView on a macOS 15 runner using its normal network configuration. The editor moves an image, exercises Undo and Redo, adds a crop and grouped notes, then saves and reopens a copy. A separate Windows runner checks the original share even if the editor fails, and also checks the edited copy if available. The Windows recipient points external browser traffic at an unused loopback port.

To reproduce locally, build the UI first. Run `python -B scripts/bench/exchange.py send` on Windows. Transfer only `out/bench/export.frame` into the same relative directory on the test machine. Set `FRAME_EXCHANGE_SHA` to the sender's printed SHA-256 and use the `recipient` role on Windows or `edit` on Linux or macOS. Transfer `edited.frame` back and set the variable to its new digest before running `return` on Windows. Outputs use exclusive creation. Keep unrelated boards out of this directory. The GitHub artifacts expire after one day.

Both editors run additional checks for local H.264 playback, pause, seek and loop, textured OBJ pixels and zoom, and PDF attachment preservation. Linux also checks the signed loopback source with HEAD, byte ranges, and rejection of an invalid signature. Use `edit --verify-media` to repeat these checks locally. To repeat an editor in GitHub Actions, select its platform and supply the completed run's `source_run` and the Windows board's exact `source_sha` while its synthetic artifact is still available.

## Local tests

### Public website and SMB checks on Windows

Build the UI, then run `python -B scripts/bench/website_session.py`. It opens a board with the public [WCAG 2.2 specification](https://www.w3.org/TR/WCAG22/) inside a separate Frame profile. The probe verifies the real WebView2 snapshot, keyboard and wheel input, Escape, shortcut focus, and session cleanup. It needs Internet access. If the page changes and starts producing screenshots larger than Frame's limits, use a stable public page with scrolling and update the fixture.

The SMB regression uses an existing writable share that aliases a local QA folder. Set `FRAME_TEST_SMB_LOCAL` to the absolute local folder and `FRAME_TEST_SMB_UNC` to its UNC path. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml shared_file_rejects_a_stale_edit_through_smb -- --ignored --nocapture`. Two processes with separate profiles edit a disposable archive in a newly created subfolder. It tests a change already visible over SMB before the stale client saves. It does not require creating a share or changing permissions, and it does not test cloud sync or simultaneous replacement from two hosts.

### Cloud conflict check across Windows clients

On each machine, build the UI and use the same Frame commit. Choose the local path to one shared folder registered with the Windows sync provider. Set `FRAME_TEST_CLOUD_ROOT` to that path and `FRAME_TEST_CLOUD_SESSION` to the same fresh UUID on both machines. Set `FRAME_TEST_CLOUD_ROLE` to `host` on the first and `peer` on the second. Start both within three minutes.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml cloud_pair_rejects_stale_save -- --ignored --nocapture
```

The host exclusively creates `Frame-Cloud-QA-<UUID>` under the chosen folder. Both clients use separate local profiles and wait for an exact SHA-256 before opening a synchronized board. The host saves first. The peer verifies that update arrived, tries to save against its original revision, and saves a separate copy after the conflict. The host checks both archives, original media and the previous version. The peer waits for confirmation that its copy arrived at the host. Each phase polls for up to three minutes. Keep the printed hashes, then remove the named test folder after both clients exit.

Setting `FRAME_TEST_CLOUD_REHEARSAL=1` on both clients permits a local rehearsal. Without it, the test checks for a registered Windows sync folder and two distinct machine identities. It uses the SMBIOS UUID when available, with the Windows computer name and installation ID as a fallback. The handshake records only a hash salted with the QA session UUID. Both modes exercise an update that arrived before the stale save.

Dispatch **Frame sync between two Windows clients** to run the same strict checks without a personal cloud account. The workflow builds one test executable and runs it on separate Windows runners. Each registers a temporary Cloud Files folder for the revision checks. For the on-demand case, the host prepares an archive outside the sync folder and advertises its size and SHA-256. The peer starts with an online-only placeholder and publishes a request from the Windows hydration callback. The host then makes the archive available through Syncthing. The peer verifies the SHA-256 before transferring bytes to the placeholder, then opens the board in Frame's package reader. Syncthing carries data over an authenticated connection through the same public relay candidates. GitHub artifacts exchange only the test executable, public device IDs and pass reports.

The workflow also runs independent online-only tests in disposable NTFS Cloud Files sync roots. To run them locally on Windows, use `cargo test --locked --manifest-path src-tauri/Cargo.toml online_only_cloud_revision_ -- --ignored --nocapture --test-threads 1`. Each test uses a unique sync root identity. The serial runner avoids overlapping Windows provider registrations. The tests use the actual Windows hydration callback to supply synthetic boards, dehydrate them, simulate provider unavailability before or during transfer, and deliver a replacement with different media bytes. They check opening revisions, saving a copy from the open canvas lease, rejecting stale saves, retry after hydration, and Versions. Each test unregisters its fixture sync root. No account or network is required.

### Additional Windows QA

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml disconnected_drive_preserves_board_and_recovers_edits -- --ignored --nocapture` on Windows to exercise path loss during a save. It temporarily maps an unused drive letter to two test directories, checks interrupted staging, Recovery, Save, Versions and Library, then removes only its own mapping. This simulates losing a drive path without unplugging a physical device.

Dispatch **Frame Windows volume recovery QA** to exercise a separate NTFS volume. Two hosted runners use disposable VHDX images and disconnect them while writing the archive or after staging. The tests check that the original survives, Recovery can open and save a local copy while the volume is unavailable, and the next save after reconnecting removes the abandoned temporary archive. The logs record whether the image detached or the runner had to take it offline. Only each runner's own temporary image is attached, formatted and dismounted.

For the physical check, use PowerShell 7.4 or newer and a spare empty NTFS USB drive with one data partition. Run the commands from the repository root with the normal Windows Rust toolchain. Replace `E` with the drive letter of the test device.

```powershell
npm run build:ui
pwsh -File scripts/bench/windows_removable.ps1 -DriveLetter E -Phase writing
pwsh -File scripts/bench/windows_removable.ps1 -DriveLetter E -Phase staged
```

Wait for the unplug prompt in each run. Leave the drive disconnected while Frame writes the Recovery copy to the local test profile. Reconnect the same drive to the same port and drive letter when prompted. The script checks that the disk disappeared, then verifies the original disk ID, volume ID and fixture marker after reconnection. It uses the same board, Recovery, Library and Versions assertions as the VHD workflow. It creates only a uniquely named test directory on the USB drive and removes it after a successful run. Local logs and the Recovery copy are saved in the printed temporary folder. If the test fails, keep the printed folder and the synthetic USB fixture for inspection.

Run `python -B scripts/bench/windows_interactions.py --monitors` on a desktop with two active displays. The test moves a pinned synthetic board to each display and back, checks that Tauri's scale agrees with WebView2, and verifies selection and camera. The output reports whether each display used a distinct scale. It never changes the display settings. The same command also reruns the existing window capture and pinned dialog checks.

Dispatch **Frame playback on a hosted Windows runner** for a second Windows environment. It runs four cycles each of 16 × 1080p and 4 × 4K with WebView2 defaults and again with hardware video decode disabled. Only the synthetic measurements and session logs are uploaded. The workflow reports the actual CPU and video adapter. A virtual display adapter can already be using software decode in the default run.

#### GPU engine attribution during playback

Use a Windows desktop with a visible benchmark window and psutil. Run the default case first from a fresh PowerShell session, then run the same controls with accelerated video decoding disabled for that process.

```powershell
python -B scripts/bench/run.py --cases 1080p 4k --lifetime-cycles 4 --gpu-engines --timeout 240
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--disable-accelerated-video-decode'
python -B scripts/bench/run.py --cases 1080p 4k --lifetime-cycles 4 --gpu-engines --timeout 240
```

`gpu.jsonl` keeps Windows GPU Engine intervals for the benchmark process tree only. The summary matches adapter LUIDs to DXGI descriptions and reports D3D12 UMA for node zero when available. Each row preserves the physical GPU index and engine number. `busyPercent` sums the benchmark processes on that one engine. It is not a total across engines or across GPUs. [Windows GPU engine counters](https://learn.microsoft.com/en-us/windows/win32/api/pdh/nf-pdh-pdhgetformattedcounterarrayw) · [D3D12 UMA](https://learn.microsoft.com/en-us/windows/win32/api/d3d12/ns-d3d12-d3d12_feature_data_architecture)

`coveredWindows` counts the steady playback windows containing at least one complete interval with a valid benchmark-owned counter. Use `steadyEngines` to check whether `videodecode` was active on a named adapter during those windows. An adapter listed by DXGI may be unused by Frame. A missing counter, an uncovered window or a silent decoder counter on a virtual adapter leaves decode attribution unverified. The hosted playback workflow also uploads these samples.

### Offline retrieval measurements

Use Python 3.11 with the dependencies listed in [the evaluation notes](../../docs/visual-evaluation.md). The following probes use the hash-pinned MobileNetV2-12 model and public data. They run separately from Frame.

```powershell
python -B scripts/bench/vector_index.py --download --model out/visual-eval/net.onnx
python -B scripts/bench/artist_review.py prepare --credits out/bench/met-credits-2.jsonl --model out/visual-eval/net.onnx --out out/bench/artist-v1
python -B scripts/bench/artist_review.py score --key out/bench/artist-v1/key.json --choices choices.json
```

The first command also accepts `--archive flower_photos.tgz` instead of downloading. It measures 500 sources × 100 crops, with a temporary binary index. Use `--grid 1` for a short smoke test. It deletes both the index and the temporary download on exit.

The second command needs the credits file from `art_search.py` and a new output directory. It checks the held-out records against The Met API. By default, any change to an image digest fails. Use `--refresh` to create a new review when a public-domain image changed but its artist, title and object ID match. Never merge results from different pools. Retain the generated `credits.jsonl` and `key.json` with the experiment.

Only `review.json` belongs in the blind review. It contains the query and candidate IDs and local WebP previews. Do not reveal the method or rank while collecting selections. Ask which images the artist would save as references alongside each query. The scorer expects a JSON object with one entry per query ID and a list of distinct selected candidate IDs as strings. An explicit empty list means none. Missing answers fail validation. Keep personal selections local.

To measure retrieval against published human motif annotations, save ArtMiner's Brueghel archive from its [dataset section](https://github.com/XiSHEN0220/ArtMiner/tree/043e25e7f2883c80661ab42a1ea1b5bcdeda5dff#dataset-and-model) and the pinned [brueghelTest.json](https://raw.githubusercontent.com/XiSHEN0220/ArtMiner/043e25e7f2883c80661ab42a1ea1b5bcdeda5dff/data/brueghelTest.json) to an isolated location. Run `python -B scripts/bench/motif_search.py --archive Brueghel.zip --labels brueghelTest.json --mobilenet out/visual-eval/net.onnx --download-tinyclip`. It verifies both inputs, only reads the archive and downloads TinyCLIP into memory. It uses disjoint calibration and evaluation galleries. See [results and data scope](../../docs/visual-evaluation.md#tìm-motif-trên-tranh-brueghel).

#### PE-Core T16

Use a separate Python 3.11 environment with CPU PyTorch 2.9.1, torchvision 0.24.1, timm 1.0.32, ONNX 1.19.1, ONNX Runtime 1.23.2, NumPy, Pillow and psutil. Create a fresh `out/bench/pe-check` directory and save the pinned vision weights as `model.safetensors`, the CC0 Met catalog as `openaccess.csv.gz` and the Flowers archive as `flower_photos.tgz` there. The quality step expects the two 90-work galleries in the credits file emitted by `tinyclip_search.py`. Use the exact image digests from that run. [Vision weights](https://huggingface.co/timm/vit_pe_core_tiny_patch16_384.fb/tree/29e4ebb6cc0502b84ba432add45499f4ffa44238) · [Met catalog](https://huggingface.co/datasets/metmuseum/openaccess/tree/c65f8d6041aea7b3bc767a54d93772c3c6a365f6) · [Flowers archive](https://storage.googleapis.com/download.tensorflow.org/example_images/flower_photos.tgz)

```powershell
python -B scripts/bench/perception_search.py screen out/bench/pe-check/model.safetensors out/bench/pe-check
python -B scripts/bench/perception_search.py quality out/bench/pe-check/pe-192-int8.onnx --met out/bench/met-tinyclip.jsonl --catalog out/bench/pe-check/openaccess.csv.gz --flowers out/bench/pe-check/flower_photos.tgz
python -B scripts/bench/perception_search.py soak out/bench/pe-check/pe-192-int8.onnx
```

Use the size that passed the short screen in the last two commands. The quality run scores the held-out galleries with thresholds from the calibration galleries. The soak uses 10,000 encodes of eight synthetic RGB inputs and reports session memory, process CPU time and timing with preprocessing. Keep the JSON results and remove the exported models and data from the scratch directory when done. [Measured results](../../docs/visual-evaluation.md#pe-core-t16-int8)

#### Pooled MobileNetV2 regions

Use the same Flowers archive and Met catalog and credits as the PE-Core comparison. Use the pinned MobileNetV2-12 weights from the earlier retrieval probes. The gallery comparison keeps the same threshold splits and evaluates the global descriptor alongside four pooled regions. For the motif comparison, use the byte-identical public ArtMiner archive linked in the authors' download script. [Authors' download script](https://github.com/XiSHEN0220/ArtMiner/blob/043e25e7f2883c80661ab42a1ea1b5bcdeda5dff/data/download_dataset.sh)

```powershell
python -B scripts/bench/regional_search.py out/visual-eval/net.onnx gallery --met out/bench/met-tinyclip.jsonl --catalog out/bench/pe-check/openaccess.csv.gz --flowers out/bench/pe-check/flower_photos.tgz
python -B scripts/bench/regional_search.py out/visual-eval/net.onnx motifs --archive Brueghel.zip --labels brueghelTest.json
python -B scripts/bench/regional_search.py out/visual-eval/net.onnx soak
```

Pass `--local-scale` to the `gallery` command to compare seventh-neighbor query and candidate radii with the absolute and median thresholds. The probe recomputes those radii when the query itself or its class is removed. Keep the JSON measurements and remove the scratch copies of the source data. [Regional results](../../docs/visual-evaluation.md#so-khớp-theo-vùng-trong-cùng-lượt-suy-luận) · [Local scaling results](../../docs/visual-evaluation.md#chuẩn-hóa-khoảng-cách-theo-lân-cận)

### Compare with PureRef 2.1.4

Build the UI, install the normal Python benchmark dependencies and close PureRef before starting. Run `python -B scripts/bench/pureref.py --pureref "C:\Program Files\PureRef\PureRef.exe"` on Windows. This opt-in check starts the installed application via its documented CLI with four temporary scenes derived from the [MIT fixture](../../src-tauri/src/pur_test_data/README.md). It uses a synthetic gradient, never opens a personal board and exits if it detects an existing PureRef process. PureRef may list test paths in recent files.

PureRef exports an image and saves a separate scene. The test removes the source directory before starting an isolated Frame profile. It checks rectangular crop, clockwise rotation, coordinates, original PNG bytes, every rendered pixel after saving and reopening, and Legacy guidance for nested groups and missing linked images. The rotated PureRef export itself can differ by a constant of 1, 1 and 2 in RGB. The test requires an exact match between Frame and the source pixels in both cases.

### Playback during a Blender render

On Windows with one NVIDIA GPU, OptiX, Blender 5.2, `nvidia-smi` and the normal benchmark dependencies, run

```powershell
python -B scripts/bench/render_load.py --blender 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' --cycles 4
```

Run `npm run build:ui` first. Keep the benchmark visible and allow about five minutes. This explicitly starts a background Blender process with factory settings, the default cube, a ground plane and 32 samples at 1280 × 720. Each render pauses for 200 ms before the next one. The script does not open an existing project or write rendered images. Each pair uses the same synthetic board and verifies its digest. Order is 1080p alone, 1080p with Blender, 4K with Blender, 4K alone. Each phase starts a fresh Frame process. The same private WebView2 profile is reused.

Use `comparison.jsonl` for the four phase totals and `events.jsonl` for individual cycles. System GPU and VRAM samples include other processes. The count of completed renders covers each playback test session, including hover, seek, pause, loop and cleanup checks. Short runs exercise contention and cannot replace the 8-hour soak.

The video soak report groups playback measurements by system GPU usage during the preceding idle period. It takes the median of available samples 30–45 seconds after closing the previous board, before starting the next one. The first cycle and cycles without a matching sample are counted as unmatched. Older recordings without GPU measurements or wall-clock timestamps return no breakdown. These exploratory bands (below 30%, 30% to below 60%, 60% and above) describe concurrent system load. They cannot identify the program using the GPU or explain why a frame dropped.

Run `python -B scripts/bench/run.py --cases 100 --limits --timeout 360` for the separate resource checks. Allow at least 2 GiB for WebView2. The real exporter encodes six PNG blobs and checks output dimensions before the file dialog. The Pinterest test substitutes local photos and a simulated feed for the network, then exercises actual section creation, late cancellation, retry and undo. These tests do not contact Pinterest.

Run `python -B scripts/bench/cutout.py --whole-only` to check both optional models on four 32 MP inputs. Install both models through Frame first. The script verifies copies of the models and runtime, downloads two hash-pinned public photos from scikit-image, and generates two synthetic cases. It checks source hashes and transparent edges. Omit `--whole-only` to also compare four overlapping tiles. Allow at least 8 GiB of free memory for Detailed. The script removes its temporary checkout, masks and inputs on exit.

Use `python -B scripts/bench/save_stages.py --repeat 3` to profile the large board. Each save writes two records in `save-timing.jsonl`. The first measures preparation, packaging, disk sync and verification. The second measures version capture and replacement. The probe times the existing operations, including full sync and verification. As with the main runner, use `events.jsonl` for end-to-end timings.

Run `python -B scripts/bench/library_visual.py --count 100` for a cold analysis, board move, unchanged restart, source replacement and manual rebuild. Use `--count 10000` or `--count 50000` to time the first three phases on 100-card archives. All launches use separate processes and the same test WebView2 folder. The 64 × 40 JPEGs are synthetic. The probe counts analysis requests and samples independently of the seven visible thumbnails.

Run `python -B scripts/bench/windows_interactions.py` after building the UI to exercise a custom shortcut, synthetic Vietnamese composition, note and website focus, and real Open/Save dialogs above a pinned test window. Requires Pillow. The script captures only the benchmark window at 520 × 440 and 1366 × 768. Inspect its 12 PNGs for clipping. Both dialogs are cancelled after checking their owner, monitor and Z order. No path returned by either dialog can be used. The keyboard events and website transport are simulated.

With two displays available, add `--monitors` to move the pinned test board to the second screen and back. At each position it verifies that the camera and selection stayed in place, the Selection menu fits, the Crop handle responds, and both native dialogs appear on the right monitor. The script reports whether the actual display scales differed. It does not change their settings.

Dispatch **Frame Windows desktop QA** with `check: telex` to check the Windows input service on a disposable hosted runner. The workflow sets the runner's input method, types unaccented key strokes into its own focused Frame note and checks trusted WebView2 events, Ctrl+Enter and the final text. Read `telex-evidence/events.jsonl` for the detected profile and committed value.

Dispatch `check: openkey` to test OpenKey 2.0.5 RC with the same scan codes. The workflow verifies the pinned download, uses Telex with Unicode and checks the committed note and a standard Windows edit control. OpenKey produces ordinary Windows input events. The test requires the expected text in both controls.

Dispatch the same workflow with `check: tray` to verify mouse recovery from click-through. The runner looks for the Frame notification icon by its accessible Shell label, opens the hidden-icons panel if needed, and clicks the icon once. It checks that click-through ends, opacity returns to 100%, and the Shell removes the icon. Both checks require an interactive Windows desktop.

After building the UI, run `python -B scripts/bench/share_offline.py --large` for a detached share, recipient and three large exports. The isolated sender uses a loopback HTTP fixture and substitutes a single private save path for the Windows dialog. The recipient opens only the new archive at the source location, after the server stops and the sender's profile, temp and WebView2 folders are moved aside. Browser HTTP traffic outside the local app goes to a non-serving local proxy. This tests same-machine isolation without changing Windows networking. It does not simulate another physical PC. With `--large`, reserve 5 GiB of free space and install psutil. Each large run measures private process-tree memory and temporary archive size at 100 ms intervals, checks card names and SHA-256 digests, and verifies no history was created by the detached save. The fixture includes sixteen identical clips with distinct names. No transcoding is requested.

To inspect resources after closing boards, run `python -B scripts/bench/run.py --cases 100 mixed 1080p 4k --lifetime-cycles 3 --timeout 300`. This opt-in diagnostic injects counters into the benchmark only. It records a blank baseline and a sample before and 1.5 seconds after each close. Resource counters cover media elements, detached sources, media with decoded data, player queues, active jobs, tracked bitmaps and object URLs. A shared WebGL renderer may remain after the mixed board. These counters cannot enumerate physical decoders. This run skips the normal save/round-trip checks. Use the normal benchmark for those checks and timings.

The mixed lifetime probe holds real PDF and model replies plus a simulated thumbnail reply through same-ID replacement and tab changes. It checks disposal and the new scene. The 100-image case holds an OCR reply until the card has been replaced. The video cases also hover each clip, pause and seek the group to 80%, then verify every player loops from 85% back to the 5% in-point. Use `--cases 5000 --lifetime-cycles 3` to close Fit All with overview batches outstanding. The Rust unit test separately cancels between JPEG decodes.

For staged timing, build the UI and run `python -B scripts/bench/open_stages.py --cases 1000 5000 10000 --repeat 3`. Each trial starts with new Frame and WebView2 profiles, opens a board, closes it, then opens the same bytes using the verified package cache. OS file caches are not flushed. The instrumented copy reports ZIP directory parsing, manifest validation, preview and extraction or verification, scene construction and authorization, URL conversion and the first image paint. `previewPaint` measures a visible original on the read-only layer. `firstPaint` measures a regular card in the complete scene. The IPC estimate is elapsed time minus native and URL handling. It includes scheduling and serialization. Fit All and round-trip checks run on the reopened scene. The 10,000 case also exercises Save and Save As during an actual open command.

With `--profile-overview`, the `overviewProfile` event adds the number of concurrent JPEG batches, whether the WebView had focus when they started, cumulative native batch time, estimated IPC overhead, atlas assembly time and canvas drawing time. Batch timings overlap, so their sums can exceed the elapsed Fit All time. The extra instrumentation is confined to the probe build.

Run `python -B scripts/bench/run.py --cases mixed 5000 --quality` for a full-size video snapshot and a Fit All board containing crop, blend, exposure, palette and an embedded sRGB ICC profile. It compares sampled exported PNG pixels against separately decoded originals, checks dimensions, verifies saved edit metadata and hashes all original assets. This requires Pillow with ImageCms support.

With psutil, `lifetime.jsonl` and new soak logs include process-group private MiB, where GPU means the browser GPU process's private memory, distinct from system VRAM. Align samples with resource events via `at` (Unix milliseconds). The soak report groups idle samples 30–45 seconds after closing a board. Old logs lacking wall timestamps use approximate elapsed clocks. Run `python -B scripts/bench/test_soak_report.py` to test old/new clock alignment and incomplete runs.

Run `python -B scripts/bench/windows_pair.py` after building the UI to start two Tauri windows against the same synthetic source, profile, storage root and save target. The test uses independent WebView2 data folders. It replaces only the final Windows clipboard write with a file sink for each worker. This tests the serialization, media lifetime and access after idle cleanup without changing the user's clipboard.

For a cross-version check, build the UI and run `python -B scripts/bench/compatibility.py` on Windows with the v2.9.38 commit available locally. The script uses a Git archive of the pinned commit and that revision's isolation harness. It builds two benchmark binaries with separate profiles. It sends eight synthetic cards through the current build, v2.9.38 and the current build again, checking media hashes and scene data after each save. The older build is expected to drop the separate filename on a shared asset. No installed Frame profile or original board is used.

The 100 case also creates two synthetic legacy scenes. It checks original bytes, detached saves, history preview and Library queries. The mixed case switches between five board tabs. These extra probes run after the initial navigation measurements.

For video durability, use `python -B scripts/bench/run.py --cases 1080p --soak-minutes 60` and then `python -B scripts/bench/soak_report.py out/bench/run-...` with the exact printed directory. Run again with 480 minutes for the overnight test. Each cycle starts players, checks release, closes the scene and waits before reopening. This exercises repeated setup and teardown rather than continuous playback. The report aggregates all cycles. System GPU and VRAM include other processes. CPU seconds are sampled cumulative totals of live processes. Keep the desktop awake, visible and unlocked for valid timings.

Run from the repository root on a desktop with WebView2. Use Frame's normal Rust toolchain, Node 24 and Python 3.11+. These probes are opt-in. They build a separate `frame-bench.exe`, never a setup or release.

```powershell
npm ci
npm run build:ui
python -m pip install numpy Pillow imageio-ffmpeg psutil
python -B scripts/bench/run.py
```

For an existing workspace, skip `npm ci` if dependencies are current. The smoke run generates 100 distinct JPEG cards. The video and large cases need imageio-ffmpeg. Private memory sampling is optional and needs psutil. Use Node 24 for the JavaScript tests in CI. Leave the app visible and the pointer off the canvas. Avoid other benchmark or build jobs during timings.

```powershell
python -B scripts/bench/run.py --cases 100 500 1000 5000 10000 --repeat 3
python -B scripts/bench/run.py --cases 1080p 4k large
python -B scripts/bench/run.py --full --fit-all --timeout 300
python -B scripts/bench/run.py --cases 1080p --soak-minutes 60
```

Each run gets a new folder under `out/bench`. The probe copies native sources and the generated UI, isolates WebView2, temporary files and the application profile, disables startup association and updater paths, and only allows synthetic boards. Cargo reuses the normal dependency cache under `src-tauri/target`. The largest case needs several GB free beyond build dependencies. Successful runs delete generated board files. Remove the run folder after retaining `events.jsonl` and `summary.jsonl` as needed. If source checks fail, rebuild the UI or review changed native startup hooks before retrying.

## Reading results

In `events.jsonl`, take the 95th percentile of all `interaction.pan` or `interaction.zoomMs` samples for a case across the repeats (nearest rank). `summary.jsonl` also reports per-run p95 and medians. Keep Fit All runs separate when comparing peak memory.

The optional soak repeats the group playback, deselect, offscreen, restore and board-close cycle with 50 seconds of idle time between cycles. With psutil, see soak.jsonl for private memory and cumulative process CPU samples every 10 seconds. Keep the test window visible for the entire run.

- Compare equivalent runs on the same machine. Each process reports its own timings in ms. Use medians across repeats. The app must finish all assertions for that trial to appear in the summary. Failures exit nonzero and leave evidence in the run folder.
- Image fixtures follow audit 85da428 with seeded RGB JPEGs, quality 80, a 25-column grid of 224 × 126 cards, and a 1× starting camera. Opening measures until initially visible images report dimensions plus one animation callback. Pan and zoom report median and p95 callback intervals for 24 steps, not display FPS. Optional Fit All measures two callbacks, not full image decoding. This can put every card on screen simultaneously.
- Canvas probes check search and jump to a distant image, edit and undo/redo, reorder and undo, save, geometry, ordering, and SHA-256 of every packaged asset. The 100-card and large boards reopen twice to report cache reuse. All cases check native asset scope and refusal to package a synthetic file outside the approved media set.
- The 100-card run also exercises offscreen export and corner clipping, marquee selection, grouping, section collapse and expand, Library mapping after undo, and Auto Layout. The mixed case checks a two-page PDF, an OBJ, video playback and 125 photos. With `--fit-all`, the 5,000 and 10,000-image cases check overscan, a rendered pixel, the pointer target under it, selection and return to the shared layer. `overview.dimensionsReady` measures time from Fit All until every photo reports dimensions. The probe then measures a 240 px pan and return, followed by zoom to 130% of the fitted scale and back. This does not prove that every thumbnail has been painted.
- The large case uses 624 full HD images and 16 MP4 copies with notes and loops. Video cases use 16 × 1080p or 4 × 4K silent H.264 test clips, exercising single/group playback, deselection, offscreen release and return. Dropped frames use a 2.5-second interval after activation. Measurements exclude online providers.
- Peak private MiB samples the process tree about every 120 ms. It does not measure physical RAM or GPU memory. The harness drives internal application actions and does not validate operating-system pointer events or UI appearance.
