# Synapse development

## Initial milestone

Private Linux alpha. Establish the data model and live provider connections, then test the
note → context → session → change review → resume workflow. Keep personal notes and provider data
in the user's application data directory. Use synthetic vaults during testing.

## Backend checkpoint

Private repository initialized. Local tests passed for Markdown, layout, filesystem boundaries,
API authentication, save conflicts and restart persistence. The bundled backend passed a live
two-turn recall check across a restart with Codex, Grok Build, OpenCode, and remote OpenCode via SSH.
The first Codex restart showed a writer race. The adapter now waits for app-server exit and retries
a busy thread before sending the new turn. Tests used disposable project data.
Remaining work includes integrating the final client shell, browser tests, reviewing changes,
Linux packaging, real desktop tests and documenting verified limits.

## Desktop workflow checkpoint

The integrated web client, Tauri shell and first Linux archive are runnable. The desktop test
opened an isolated profile, installed twice, checked the launcher and used Quick find. The
storage soak completed 1,146 edit cycles. All 27 unit/integration tests and three consecutive
runs of the eight browser workflows passed after fixing editor feedback and duplicate graph
controls. The graph uses a Canvas 2D layer plus accessible HTML nodes. The synthetic 10,000-note
hierarchy layout fell from 1,868 ms to 183 ms median on this laptop after sharing a placement
cursor. That measures layout only. Continue with draft persistence, recovery, permission handling,
provider workflows and final packaging before distributing any binary.

## Recovery and packaging checkpoint

The local alpha opened on KDE. The updated package passed installation, upgrade,
profile restart, saved-note and removal checks in an isolated home. Typecheck, production build,
47 tests and 10 Playwright workflows passed, including profile recovery on another port.
A separate long-running browser test is exercising the bundled Node runtime.
Use bash scripts/check.sh for concise verification. Finish the real provider recheck, native
measurements and final artifact review before tagging. Keep all personal captures outside Git.

## Linux alpha 2 verification

The private Linux candidate includes explicit linking of saved Codex and OpenCode sessions,
an approval inbox, exact preview checks, verified Codex file nodes, SSH disconnect recovery
and installer rollback. Link discovery accepts only the exact project directory. A link
records no earlier transcript and starts no turn. A follow-up uses the selected provider ID.

On the test laptop, 67 Vitest cases, 17 Playwright workflows and two Rust tests passed.
Disposable projects passed real two-turn Codex, Grok Build and local and remote OpenCode
checks. A fresh profile linked Codex and both OpenCode conversations and resumed each after
a restart. Terminating just the SSH connection for a test job produced a disconnected
state. Only an explicit follow-up resumed it. Approval rejection and cancellation used
controlled provider fixtures. These tests are separate from CI.

The browser benchmark measured 925 ms to startup. For 10,000 synthetic notes, the p95
frame interval for pan and zoom was 16.7 and 16.8 ms respectively. The earlier bundled
server endurance check completed 1,045 browser cycles with 22 restarts and zero failures.
These are measurements on one machine. Other machines and the WebKit desktop can differ.

Recheck with bash scripts/check.sh, then run scripts/test-package.sh against the matching
archive. Use scripts/screenshots.mjs only with the sample profile. Before a wider release,
test other desktop and distribution combinations, measure native memory on additional devices
and confirm the distribution license and audience. No unattended provider or CI runs are enabled.

The packaged desktop on an isolated KWin Wayland display averaged about 0.06% of one
logical CPU over 45 seconds. The resident proportional set was 295 MiB including the Node
backend. The client accounted for 237 MiB, higher than the 200 MiB target. The software
rendering X11 test used more memory. A temporary SSH round trip also carried the browser,
WebSocket events and a Markdown save using a disposable profile.

The Linux packaging command now remaps local compiler paths and fails if the native binary
still contains the build user's home directory. Verify the archive and downloaded copy
before distributing this private candidate.

## Linux alpha 3

Universe now draws rectangular cards and orthogonal connections. The Atlas sample uses
a five-column layout. Existing default Atlas points are recognized as a set, so custom
layouts retain their saved coordinates. Use the list for keyboard browsing at overview zoom.

Sessions groups running conversations by project and shows approval requests. The server
coalesces partial output per live turn and replays its latest preview on reconnect. A
synthetic 12-session run recovered all 12 streams after a forced socket disconnect.
The sample map was checked at 1120, 1440 and 1920 pixels. A synthetic 10,000-note map
loaded in about two seconds on the development laptop. Some pan and zoom frames took
83 ms at that scale. This is a private Linux alpha. Large-map performance and verification
on other machines remain open.

The final candidate passed 105 unit tests, 28 browser tests, archive integrity and installer checks, and an isolated native close and relaunch.
