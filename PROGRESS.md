# Synapse development

## Alpha 20 · Parallel dispatch and run history

Parallel Grok turns reserve estimated headroom for other workers, review and
finalization. A waiting turn rechecks the balance when capacity frees up.
Tool loops can stop a single worker. Inspect its edits and retry from a valid
checkpoint. Presets keep checks enabled as configured and reset automatic Apply.

Mission Control shows cumulative usage, per-run shares and a Markdown report.
The Agent Wall distinguishes a coordinating lead from a quiet worker. Isolated
Rust verification supports formatting, locked offline build, Clippy and tests.

On a private checkout of 0138b1e, three five-role Grok teams built run history
statistics, token bars and reporting. All three reviews passed and the combined
patch reached Ready in 330 seconds with 418,916 reported tokens on a 750,000
budget. The shorter 250,000-token replay paused after 131 seconds at 235,328,
above its 225,000 pause threshold. Two writers finished. Provider reports can
arrive late. These runs used different briefs and do not measure savings.

## Alpha 19 · Cumulative budgets and review decisions

Resuming a roadmap or standalone milestone carries forward reported usage.
The confirmation shows spent tokens, reserve, pause threshold and remaining
allowance. Raising the total requires an explicit higher limit and leaves
roadmap application manual. In-flight reports can still exceed the threshold.

With passing checks, Grok reviewers requesting changes without a concrete
blocker get one read-only clarification. An unresolved verdict stays unverified.
Mission Control reports clarifications separately from repair work.

On core commit 4498f89, two five-role Grok teams built the budget control and
review totals in an isolated Synapse checkout. Both passed review with zero
repairs. The combined patch reached Ready in 207 seconds with 300,153 reported
tokens. The tasks differed from Alpha 18, so this is not a savings benchmark.

## Alpha 18 · Parallel milestone follow-up

Mission Control explains deferrals in a keyboard-accessible disclosure. Usage
shares reflect the selected attempt, including ties and missing reports. Round
integer token counts to tenths before formatting to avoid rounding down at 0.15%.

Two direct Grok teams worked concurrently on separate UI changes. Both reviewers
approved after two test-only repairs on the wave preview. Both steps passed
isolated checks with 116 browser tests each. Cumulative usage was 1,423,916
reported tokens across the interrupted run and its resumptions. The one-million
allowance renews per resume. Keep the cumulative total visible when comparing runs.

## Alpha 18 · Parallel scheduling and review recovery

Mission Control previews the first wave using the same scheduler as the server.
Keep the earliest ready step and maximize compatible teams within the configured
capacity. Prefer fuller waves on ties, then plan order. Matching focus paths are
a conservative reason to defer work. Real patch conflict checks still apply.

For a confirmed tool stall during review, Autopilot spends a replacement on a
fresh reviewer thread. Preserve the completed work, rerun verification and replay
the full patch even when the interrupted turn was a clarification. Missing usage
for the whole wave still pauses unattended recovery. Usage by role breaks out
reported tokens before restarts without adding them twice. Direct Grok prompts
omit duplicate role rules except in verbatim mode.

A real Grok 4.7 xhigh run on f20f6b5 used two parallel five-role teams, six slots
and two direct assignments for the first-wave preview and retry summary. Both
passed TypeScript, changed Vitest checks and independent review. The combined
patch reached Ready in 180 seconds with 347,518 reported tokens and no repairs or
retries. This is a single run without a matched baseline. Reviewer failure cases
used controlled provider fixtures. Integration added UI wiring, styling, explicit
test expectations and browser coverage.

## Alpha 17 · Agent Wall

Each pane shows elapsed time and the local time of the last meaningful event.
New output counts as progress while streaming. Informational messages do not
clear the 90-second progress warning. The toolbar quiet count still includes
all logged events and now also accounts for streamed output. Approval requests
take priority over inactivity. Finished panes use recorded timestamps only.
When recent history lacks the start of a turn, the tooltip explains the fallback.

A five-role Grok run reached Ready after a Test Builder retry and a review
resume. The reviewed patch passed isolated checks. Browser fixtures also cover
keyboard focus, narrow layouts, approval, silence, new output and frozen timers.

## Alpha 17 · Mission Control

The plan and run views share a responsive layout. At 980px and above the settings
or run details appear beside the main work. At smaller sizes a keyboard shortcut
button jumps to that section. The Start footer explains the first unmet condition.
Provider selection uses a real disclosure button so the Linux accessibility bridge
can activate it. Opening the combined diff moves focus to the patch preview.
Keep the actual approval and Apply checks in the server.

### Grok roadmap draft follow-up

Draft with agent now gives Grok the objective and a four-turn planning limit.
Only Read is available as a fallback. Workers retain their own tool permissions.
Two real Agent Wall drafts through the browser returned five and three steps in
26 and 27 seconds, both with zero tool calls. No worker runs were started.
Failed drafts show the first recorded cause beside the controls and keep edits.
The browser regression covers manual recovery with Tune locally.

## Alpha 16 · Smarter orchestration

Mission Control can tune a plan locally from tracked path names. Users can review file hints,
test scope and assignments before dispatch. Compact assignments skip the planning call.
Stalled workers can restart without discarding completed siblings. Redirects require a
paused roadmap, its current revision and confirmation. Usage is grouped by step, attempt
and role. Live Grok teams contributed the aggregation helper and acceptance checks.

Two matched Grok tasks on isolated copies of b9a5978 used 313,914 and 201,133 reported
tokens on Alpha 15. The final targeted runs used 269,661 and 122,432. Both passed checks
and review. Earlier direct-assignment trials used 315,379 and 293,618, including one repair.
The follow-up pass tested the same two steps on isolated copies of b9a5978, with
Grok 4.7 xhigh, the same writer counts, TypeScript checks, changed Vitest tests and
independent review. Initial experiments totaled 336,045 and 389,955 tokens. A revised
review prompt reached 244,398 but a repeat needed two repairs and used 458,051.

For direct Grok tasks explicitly creating named files, Verifier now goes first.
Writers receive its bounded, redacted suggestions as untrusted evidence before
starting in parallel. Other providers keep parallel verification. Narrow tool
selection applies to initial named writes only. Retries retain discovery tools.

| Final experiment | Role usage | Acceptance hints | Total | Repairs |
| --- | ---: | ---: | ---: | ---: |
| First | 161,237 | 101,296 | 262,533 | 0 |
| Repeat | 160,692 | 98,941 | 259,633 | 0 |

Both pairs passed independent review and configured checks. All four outputs passed
separate behavior checks, including one fallback that returned two valid criteria
within the requested one-to-three range. Mean 261,083 reported tokens, 49.3% below
Alpha 15 and 33.4% below Alpha 16. Runs took 141–188 seconds versus 108–111 seconds
on Alpha 16. Small sample, variable load, no cost or general speed claim. Compare
future runs including repairs and failed attempts. Use real node_modules directories
because isolated checks reject linked dependencies.

## Alpha 15 · Project memory in Mission Control

Each step may include explicitly selected, revision-pinned Markdown memories.
Only the step's team receives its attachments. Other steps receive the completed
step scope and filenames, with its lead report omitted if it used memory.
Collapsed steps skip ranking and rendering the memory list. Open steps show
20 choices at a time and search the full text. Changed or deleted attachments
pause the roadmap so the user can remove unfinished steps’ memories.
Completed work stays integrated. An editable handoff lets users save verified
work as a new project memory. A live Grok team built the summary helper and
tests in a detached copy, including a real recovery from a Verifier tool loop.

Mission Control uses buttons with an expanded state for collapsible sections.
The Linux desktop exposed the old summary controls without an accessibility
action. Verify both keyboard and desktop activation when editing these panels.

## Alpha 14 · Autopilot

Mission Control supports supervised, assisted and bounded autonomous execution.
Teams can route roles separately. The live grid links to conversations and
distinguishes active output from completed attempts. Failed parallel integration
can be retried in order within the approved replacement allowance. Manual
checkpoints remain in force. Resume after a restart is explicit and automatic
Apply is cleared. Rollback affects the detached queue only.

A five-role Grok run through Synapse built the remaining allowance calculation
and tests in an isolated project. Reviewer approved it and TypeScript and
Vitest passed on the integrated patch. Browser regression coverage includes
role selection, reserve controls, visual evidence, accessibility at 390px,
and rollback with reload. Git tests cover failed, missing and conflicting
checks, replacement limits, missing reports and interrupted runs.

## Alpha 13 maintenance · Attention filter and verification

Integrated the first three reviewed roadmap steps and corrected the final
Playwright fixture. It waits for the editor, toggles the dependency by keyboard,
uses the exact status label and sets the setup timeout inside the hook.
Changed Playwright specs run as part of the isolated TypeScript selection.
The runner checks the actual report for coverage and fails closed on omissions.
Grok receives explicit tool constraints and bounded turns. Roadmap dispatch
checks the shared allowance at each provider handoff. Reports may arrive late.

Linux verification passed 826 Vitest tests and 106 Playwright tests. The
desktop shell toggled both filters with a disposable profile. A scripted
Grok stand-in using the bundled Node runtime submitted a failing browser
test, then repaired it. Real Chromium verified the repair and combined patch.

## Alpha 13 · Mission Control

The roadmap coordinator schedules bounded waves of milestone teams. Independent
teams work in parallel. Approved changes feed a detached Git checkpoint for
the next wave. Resume renews run limits. Application checks the combined
revision and remains manual unless the user opts in to verified application.

Three live Grok teams built the editor, draft parser and progress board through
Synapse. Review caught missing usage from prior attempts and the repaired board
passed re-review. The browser regression uses an isolated provider fixture to
cover drafting, keyboard editing, compact layout, checkpoint recovery, team
navigation, accessibility, review and application. The roadmap tests exercise
real Git repositories, restart, backup restore, budgets and failed integration.

## Alpha 12 maintenance

A live Grok run paused on a credential-like test fixture. Correcting the fixture
let Synapse reuse the completed workers, combine their changes, run checks and
obtain review approval. Recovery messages now distinguish sensitive content,
unsupported changes, incomplete previews and conflicts.

The approved Copy summary patch landed through the updated Apply path alongside
earlier timeline fixes. The summary shares the timeline clock and filters role
labels. Apply binds reviewed local edits to the confirmation, and Undo preserves
pre-existing edits. Browser coverage includes narrow layouts, clipboard errors
and applying and undoing changes to an already edited file.

## Alpha 12 — milestone timeline and checked reviews

Parallel writers receive the same interface brief. Eligible patches that exceed
the review message limit are divided into ordered sections. Approval requires
all sections on the same revision. An optional Linux bubblewrap runner checks
TypeScript and changed Vitest units before review. No fallback runs unsandboxed.

The Alpha 11 timeline proposal reproduced the review-size problem. The original
77,394-character patch round-tripped across two requests. An isolated five-agent
Grok milestone repaired the module and browser role mismatch. Local checks and
the reviewer caught a fixture type error and a failure incorrectly shown as a
pause. The first run ended with changes requested because of explicit file
ownership. A focused Grok follow-up fixed the fixture and passed both checks
and review. The lead adjusted repair instructions, compact layout and the
presentation of skipped phases, and tested the integrated result separately.

## Alpha 11 — reviewer clarification and team activity

An ambiguous review gets one read-only follow-up on the same revision.
Resume preserves the pending clarification. Explicit uncertainty remains
unverified, and a repair still requires permission. The browser fixture
replays the contradictory review headings seen during the Alpha 10 trial.

A five-role Grok milestone ran through the updated Synapse runner against
an isolated copy of the Alpha 10 Agent Wall proposal. Separate implementation
and test patches fixed elapsed time across turns and the queued reviewer count.
The combined patch received reviewer approval. Integration separates stopped
and disconnected sessions from failures and removes duplicate worker totals.

## Alpha 10 — milestone reliability and agent wall

Milestones check for a final Grok response and actual writer changes. Optional
same-session retries, repair rounds, time limits and reported token budgets
bound work. A fifth agent can write tests in a separate checkout. The combined
patch stays in Builder’s checkout pending explicit review and application.

Synapse ran three live Grok milestones for Builder focus, resource costs and
activity timers. All three reached reviewer approval, including a timer fix
after re-review. A fourth exercised two writers on Grok tool summaries. A test
fixture triggered the sensitive-content guard. The lead reviewed and corrected
that change manually. Treat blocked patches as unverified. Run local tests
independently of model verdicts.

## Alpha 9 — integrated milestone workspace

The merged workspace combines prompt review and acceptance evidence with a
resizable agent wall, provider quota checks and a local milestone workflow.
A milestone assigns planning, implementation, verification and patch review.
Only Builder receives worktree edits. One optional repair pass can lead to
a second review. Applying a patch remains a separate user action. A saved
execution checkpoint is distinct from user evidence for acceptance checks.

Merge verification on Linux passed TypeScript, the production build, 628 unit
tests and 96 Chromium tests. A saved Grok milestone reopened in the merged
workspace with the same four conversations and a matching patch verdict.
The combined test covers clearing both permissions after prompt review and
reloading without granting edits.

## Alpha 9 — prompt review and checkpoints

Prompt Engineer compares a local, rule-based brief with the request. An
optional provider rewrite runs separately. Suggested assignments are editable
and accepting a draft clears edit permissions. Global and project instructions
persist in the profile. Goal checkpoints require user evidence and become
stale on a follow-up. Sessions can filter outstanding checks. Project usage
separates provider snapshots by scope. Codex LB shows reset countdowns and
prefers a better eligible account at 10% remaining on either window.

Local validation: TypeScript, production build, 606 unit tests and 94 browser
tests passed on the final build. An earlier browser run overlapped a web
rebuild and failed one reload test. Reviewed Chromium screenshots, including
compact layouts, and ran the new runtime in the Linux desktop shell under Xvfb.
The prompt review passed its scoped accessibility scan. Provider rewrites and
quota routing used fixtures. No live subscription percentages were available.

## Alpha 8 — local preview

Project plans persist milestones and pinned memory references. Disconnected
threads can draft a recovery prompt. The team roster shows providers. Undo
uses an in-process patch receipt and rejects changed or staged destinations.
Codex LB supports browser device approval and quota-aware routing before each
Codex turn. The default is direct. No partial turn is replayed.

TypeScript, build, 602 unit tests and 90 browser tests passed. A new Codex LB
settings test passed separately with the goal and picker tests after final UI
edits. Axe reported no violations in settings and the plan editor. Tested
Chromium at 960×680 and 1280×800 and the new UI in the existing Linux shell
under Xvfb. The local Codex app-server accepted the routing options. Device
approval and quota changes were simulated; live routing and fresh native
packages still need verification.

## Alpha 8 — mixed-provider teams

Workers can inherit the lead provider or select an installed alternative.
Changing a worker provider clears its edit permission. Provider choices survive
draft recovery. A simulated three-provider run verified adapter routing,
model selection and report aggregation. No live provider calls were made.
TypeScript, build, 599 unit tests and 25 team/workspace browser tests passed.

## Alpha 7 — post-release frontend check

Ran the packaged Linux UI offline under Xvfb with software rendering, including
Quick find and New session. Chromium screenshots at 1024×720 exposed compact
connectors crossing labels. The source fix routes them between cards. Verified
the new screenshots, 598 unit tests and all 88 browser tests. The original
Alpha 7 downloads predate this fix.

## Alpha 7 — desktop release candidate

The handoff composer now groups reported decisions, checks, changed files and
next steps with the latest exchange. Earlier requests are opt-in. Project
memory suggestions use local keyword matching and require explicit attachment.
Prompts and follow-ups are versioned in the local profile; restoring a draft
does not grant write access or send a request.

TypeScript, the production build, 596 Vitest tests and 88 Chromium tests
passed. The browser suite passed 86 on its first run; the remaining two
passed after scoping a shared “Default model” label to the Codex button.
A separate disposable profile created with Alpha 6 (`9319cec`)
was opened with Alpha 7, given a follow-up draft, backed up and restored.
The session, message, draft text and draft version survived the round trip.

Before upgrading, copy any unsent Alpha 6 tab-only prompts and back up the
profile. If two windows edit the same prompt, copy unsynced text before
reloading. The new draft storage does not merge conflicting edits.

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

## Windows and Linux alpha 3

Synapse now targets Windows x64 alongside Linux x86_64. The Windows ZIP includes
Synapse.exe, the Node runtime, the web client and dependency notices. Extract it as
a unit. New Windows profiles use local application data. Existing profiles retain
their locations. The manual check workflow covers Windows and Linux.

The current fixes cover project creation, stale task edits, multi-window drafts,
reviewed wiki link updates, Git rename direction, modal dismissal and exact title
search. Note saves update a single search row. Position and session changes can
reuse cached note bodies. A backup waits for pending draft writes.

Windows 11 x64 passed type checking, 238 Vitest cases, the production build,
39 Playwright workflows and three Rust tests. The packaged WebView2 desktop saved
a nested Unicode note with Ctrl+S, closed its backend and reopened the same text.
Use pnpm package:windows to build and exercise the portable ZIP. Provider tests
used fixtures. Recheck live providers and the Linux package on their target
systems before distributing a new release. No automated publishing is enabled.

## Windows and Linux alpha 4

New profiles open the session composer with an explicit Atlas sample and a direct
path to add a project. Desktop builds can select or drop a local project folder
and a separate Markdown vault. Browser clients still accept paths. Existing
profiles keep their saved view. An empty session list can show new runs from
another window while preserving an active draft.

The workspace now supports conversation search, pinning and archiving, handoff
drafts, selected Git index excerpts, recorded diffs beside local changes, and
linked Markdown previews. The focused project map shows direct connections.
The code map resolves relative JavaScript and TypeScript imports and marks test
matches as suggestions. Replacing a busy note retries the individual write
with fresh path and revision checks, including during linked-note rollback.

Windows x64 passed type checking, the production build, 464 unit tests,
69 Playwright tests and nine Rust tests. Automated accessibility scans covered
40 desktop and compact states. A separate local benchmark with 10,000 synthetic
notes took 439 ms to switch to the map after indexing and 108 ms to search.
These timings describe this machine and fixture.

The portable ZIP passed checksum, authentication and restart checks. In an
isolated WebView2 profile the packaged desktop opened a Git folder through
the Windows chooser, read the branch and staged source, reviewed a diff, saved
a nested Unicode note and reopened it after restart. Each exit closed its backend.
Agent tests used fixtures. No live model calls or publishing were part of the
release check. The Linux shell scripts and locked dependency graph were checked
here. Build and exercise the Linux desktop and its GTK chooser on Linux before
distribution.

## Windows and Linux alpha 5

The session composer now puts the project, agent, access and selected context
together. New profiles can open a repository directly from the Atlas sample.
The sidebar groups recent conversations, project tools and the Markdown library.
The focused map keeps the current session at its center. Git review uses a
neutral selected row and a single rounded frame for each diff. Project files
shares that treatment across search, code and the dependency map. Provider
glyphs are adapted from T3 Code, with its MIT notice in both package formats.

An immediate edit survives a workspace refresh, preview and Ctrl+S. Ordinary
saves check the draft and revision again after a busy file clears. Renames
wait outside SQLite with no changes left on disk. A blocked later write can
move to the front of the queue once, after a complete rollback. Every new
attempt checks the original review and all drafts. An incomplete rollback
stops the operation and preserves independent edits. A plain Windows move can
retry after confirming the old file is intact and the new path is absent.

On Windows x64, type checking, the production build, 475 Vitest cases in
51 files, nine Rust tests and all 78 Playwright cases in each of Chromium and
WebKit passed. Automated accessibility scans reported no violations in 80
desktop and compact states. A separate WebKit test exercised 132 first edits
and immediate previews or saves. A Windows handle test covered transient
locks, prolonged locks, changed drafts and outside edits. Another test verified
80 consecutive moves and 240 linked note rewrites.

The unsigned portable ZIP passed checksum, authentication, save and restart
checks. In a separate WebView2 profile the extracted app opened a test Git
repository with the Windows picker, displayed staged source, reviewed changes,
opened both maps and reopened a nested Unicode note after restart. Each of three
exits closed its backend. The local walkthrough compares eight screens from
alpha 4 and alpha 5. Agent sessions in these checks used fixtures. Live provider
turns and the native Linux build and chooser still need verification on their
target systems. Nothing was published.

## Windows and Linux alpha 6

The active milestone is live provider validation and local multi-agent sessions.
Keep the alpha 5 release intact. Use the same provider for two to four parallel
workers and a lead. Keep write permission opt-in per assignment, place writers
in detached Git worktrees and require review before applying any changes.

The launcher, roster, map and session history share the existing session model.
Workers have their own provider conversations. Stopping every worker stops the
lead. A partial failure still allows a summary from completed answers. Reusing
a team clears write access, including after a failed setup. A restart never
replays a request. Conversations and assignments survive restart. Separately
retained Git worktrees are outside the profile backup.

With synthetic repositories and temporary Synapse profiles on Windows, Grok
Build and Codex both completed live two-turn recall across a server restart.
Each provider also completed a read-only team and a team with one writer.
The writer edited only its worktree. The reviewed patch applied unstaged
and preserved an unrelated dirty file. A temporary OpenCode 1.19.6 CLI passed
recall and team routing against a loopback test model. A hosted OpenCode run
is still unverified.

Type checking and the production build passed. All 591 tests across 61 suites
passed on Windows and in an isolated Debian x86_64 guest. The native Rust suites
passed on both platforms, with nine Windows tests and ten Linux tests.
A separate Linux server run checked startup authentication, a nested Unicode
note, parallel sessions, a resumed conversation after restart, a two-file
patch and shutdown of an uncooperative child process.

The unsigned Windows ZIP passed checksum, copy, authentication, save and
restart checks. With an isolated WebView2 profile, the extracted app opened
a Git repository through the native folder picker, preserved a draft without
restoring edit permissions and reopened a nested Unicode note after restart.
The same run checked the team roster, cancelled a patch confirmation, applied
the reviewed changes, rejected a second apply and closed the backend on exit.

The browser suite passed all 86 scenarios in each of Chromium and WebKit.
An accessibility pass checked team setup, conversations and patch review
across five viewport sizes.

The local Linux archive uses a cross-compiled x86_64 Tauri release with
WebKitGTK 4.1 and the pinned Linux Node runtime. The package test ran as
an unprivileged user in a network-isolated Debian guest. It verified the
checksum, install paths with spaces, refusal to replace foreign files,
rollback after an interrupted upgrade, profile preservation on uninstall
and a note saved across two launches of the bundled server.

The same archive opened a native GTK window on a virtual X11 display with
Mesa software rendering. The sample project rendered, Ctrl+K opened Quick
find and closing the window stopped the backend. The Linux native folder
chooser and hardware graphics still need a separate check. Both packages
are local. Nothing was pushed or published.
