# Synapse 0.1.0-alpha.20

Synapse connects a Markdown workspace to coding agents on Windows and Linux. Start from a repository, describe a change and review the resulting code alongside the conversation. The project map connects sessions, notes, tasks, agents and reported files. Notes and search work offline. Agent turns use the provider accounts and limits configured on your machine.

## Alpha 20 · Running a project

Use **Economy**, **Balanced** or **Thorough** in Mission Control to set editable limits. The presets allow 3, 6 or 6 concurrent turns and 250,000, 500,000 or 1,000,000 reported tokens respectively. All keep the selected checks and switch off automatic Apply. Balanced adds a 45-minute run option.

For a new Grok module, start the step with `Create only src/example.ts and tests/example.test.ts` and give the exact interface and acceptance cases. With default routing, Synapse assigns the roles locally and sends the Verifier’s checklist to the writers first. For edits, inspect suggested tracked paths at confirmation. Use **Go back** to remove irrelevant hints. Confirmation suggestions use tracked path names only. For named creation tasks, the server also searches public type declarations in the pinned commit and shares up to four matching source paths without copying the source lines.

The Agent Wall shows the latest reported tool, quiet periods and the cumulative standalone budget. A tool-limit stop can retry stalled workers with a fresh provider thread at a valid build or review checkpoint. Inspect partial edits before confirming. The existing checkout and completed work are retained. Automatic retries still require an available recovery allowance.

Synapse estimates room for simultaneous Grok turns, review and finalization before dispatch. It may ask for a higher total before the threshold. Provider usage can arrive late, so this is not a hard billing cap. **Run history** compares the last 20 runs and copies a Markdown report of cumulative usage, team attempts, approved reviews, repairs and clarifications.

For Rust projects on Linux, select individual format, build, Clippy and test checks. They use bubblewrap and system tools in `/usr/bin`. Place `Cargo.toml` at the project root and include `Cargo.lock` for builds, Clippy and tests. Vendor external crates or use local path dependencies. Checks run offline without access to the user's Cargo registry or credentials.

## Cumulative budgets and review decisions

**Resume** keeps the reported tokens already spent. The dialog shows the current limit, the pause threshold after any reserve, and the remaining allowance. Leave **New total token budget** blank to keep the current limit. Enter a higher total to increase it explicitly. Raising the budget turns off automatic Apply for that roadmap.

For example, a 100,000 token total with a 10% reserve pauses at 90,000. After spending 90,000, raising the total to 150,000 leaves 45,000 before the next pause. The maximum total is 10,000,000. The runtime timer starts fresh on resume.

When configured checks pass, Synapse asks a Grok reviewer to clarify a change request that lacks a marked blocking defect. An unresolved verdict stays unverified. Failed checks still require correction. **Usage by role** separates read-only clarifications from repairs for the selected attempts.

## Mission Control

**First wave** previews which steps will start together and how many concurrent agent slots they can use. Enter every step to see the preview. Changing dependencies, supervision or capacity updates it locally. Supervised mode runs one step at a time. Other modes keep the earliest ready step and fit as many independent teams alongside it as possible. Teams with a shared file hint wait for separate waves. Hints can miss overlaps, so integration still checks the patches.

Open **Why steps are deferred** to see which dependencies, shared file hints, mode or capacity limits are holding steps back. The breakdown uses step numbers and keeps task text and paths out of the list.

**Usage by role** shows each role’s share of the reported total for the selected step and attempt. All roles tied for the highest positive count are marked. Percentages are unavailable when the total is zero. The summary also shows tokens reported before role restarts. These are already included in the total. Missing reports mean actual usage may be higher.

Open **Mission Control** from the project sidebar. On a wide screen, edit the plan on the left and configure the team, limits and verification on the right. On smaller screens, **Run settings** jumps to those controls. The footer explains what you still need before starting.

During a run, the step list and live team sit alongside **Run details**. Expand **Usage by role** to inspect reports. **Review combined patch** takes keyboard focus to the diff. Applying changes still requires confirmation unless you enabled automatic application.

## Plan and steer a team

1. Open **Mission Control**. Enter a goal, or add steps first. **Tune locally** uses the current Git index to suggest up to four file paths per step, verification criteria and a team configuration. Blank single steps use the goal. Tuning makes no model calls and reads no file contents. Review the paths and remove irrelevant hints before sharing. Retune after changing the goal.
2. Simple work can use local assignments. This skips the lead's planning turn while keeping independent verification, review and a final summary. Grok reviewers in this mode receive the proposed patch and can read specific dependencies. For a direct step such as “Create only src/summary.ts”, Grok writers get the Grok Verifier’s checklist before editing. This can take longer to start. Initial writes use exact paths without repository searches. Broader tasks favor agent planning and a separate test writer. Change the checkboxes before starting. Suggested criteria guide the agents. Select executable checks separately.
3. **Usage by role** groups reported tokens by step, attempt and role. Missing reports are flagged. Earlier turns and cached input count toward the total. These figures are not billing estimates.
4. To change direction, pause a running roadmap and open **Redirect a step**. Edit an unfinished step, choose a provider and model for all of its roles, review and confirm. Resume explicitly. Earlier teammates and their edits remain in their worktrees. This step starts fresh, without old path hints or role overrides, and keeps its memory attachments. Automatic Apply turns off.
5. On a worker tool loop, Autopilot can reopen just the stalled roles in new provider threads when a sibling finished. It preserves their private checkouts, counts previous usage and consumes the step's recovery allowance. Approval, checks and review are still required. If the Reviewer hits a tool limit, Synapse can retry review on the saved patch without repeating completed builds. It reruns configured checks and submits the full patch to a fresh reviewer thread. Other provider errors pause for inspection.

## Project memory for a roadmap

1. Open a local project, then **Mission Control**. Enter the goal and steps, or draft them with an agent. The planner receives the goal alone.
2. Expand **Project memory** below a step when the project has saved memories. Suggestions come first. Search across titles, paths and full note text, or choose **Show more memories** to browse the next 20 results. Open a result to inspect its saved Markdown. Nothing is selected automatically.
3. Choose **Attach** to share a saved revision with that step’s team. Each step accepts up to three memories totaling 8,000 characters. Check the names and providers on the confirmation screen. Attachments are shared with the team, including any replacement team for that step.
4. If a memory changes, Synapse pauses before dispatching affected work. Review **Attached project memories** and choose **Remove unfinished steps’ memories** to continue without those attachments. Affected blocked teams restart in clean sessions. This cannot revoke content already sent to a provider. The project checkout and changes in it remain visible to agents.
5. On a ready or applied roadmap, open **Save roadmap as memory**. Edit the short Markdown draft and add decisions or follow-ups. Saving creates a new note in the project’s Memory folder. Drafts omit agent reports, tool logs and check output. Review the goal, steps and file names before saving.

## Mission Control

Choose how much to delegate before you start.

| Mode | When it pauses |
| --- | --- |
| Supervised | After each integrated step, with manual Apply at the end |
| Assisted (default) | At checkpoints, limits or a problem that the current team cannot resolve |
| Autopilot | At checkpoints, limits, missing verification or exhausted recovery attempts |

Autopilot requires isolated checks on Linux and a finite reported token budget. The default 10% reserve requests a pause at 90% of the allowance. Usage reports can arrive late. When an entire wave produces no new token report, Synapse requires an explicit resume before continuing. **Run history** shows the last 20 runs of this roadmap. Only the time allowance renews on resume. The replacement count stays with the step.

After authorized repairs, Autopilot can replace a rejected team or a Grok team stopped by the tool-loop guard. If parallel patches overlap or fail combined tests, it can verify the first patch separately and reassign later steps one at a time. Each replacement uses a fresh checkout, new review and the same checks. Choose zero fresh teams to disable replacements. Unavailable tools, permission issues and changed checkouts require inspection.

**Providers and models** lets you select the default model and override each role. Providers receive the assignment and its context. Confirm those choices before starting. Expand **Agents** to resize all tiles, follow live activity, inspect reported token usage or jump into a conversation. Cached reads are included in totals and shown separately where reported.

Before applying, expand **Integration checkout** and choose **Roll back last wave** to return to the preceding checkpoint. This resets later attempts to pending, preserves their worktrees and disables automatic Apply. **Previous worktree locations** lists saved paths for retired writers. A restart leaves interrupted work paused until you confirm Resume.

With visual checks enabled, expand **Visual evidence** after integration to compare the previous checkout and the new patch on desktop and mobile. The gallery shows the latest wave. Diagnostic summaries include overflow, browser errors and recognized accessibility rules. Images stay on this computer.


Open **Mission Control** in the project sidebar of a local Git repository. Start with a clear objective. Enter the steps yourself, import unfinished work with **Use project plan**, or select **Draft with agent** to spend one read-only turn on a proposal. Review the steps before confirming.

- Use up to 24 steps. Select earlier steps as dependencies. Give independent steps separate files so they can run together. Each team has a lead, builder, verifier and reviewer. A separate test writer is optional.
- The concurrency limit covers simultaneous provider turns in this roadmap. A waiting lead still has a session. A wave can contain several teams. A checkpoint pauses after its entire wave, and a final checkpoint requires manual Apply.
- Select **Needs attention** to show blocked steps and teams waiting for approval. Overall totals and step numbers stay unchanged. Choose **All steps** to restore the full list.
- Follow the progress cards, open any step for the full agent wall, and select **Mission Control** there to return. The handoff includes reported files and the lead's summary. Later teams start from the integrated Git snapshot.
- The runtime timer resets on resume. Mission Control tracks reported tokens across all attempts. Synapse checks the shared budget at each usage report and before launching an agent. Provider usage can be delayed, missing or include cached input, so these limits can overshoot. They do not measure subscription quota. Closing Synapse pauses unfinished work. A restart clears automatic Apply permission.
- Work starts at the latest commit. Writers use separate Git worktrees. Synapse saves reviewed waves in detached commits and leaves the project untouched until Apply. Inspect **Review combined patch** before applying. Conflicts, a moved HEAD, unsupported edits or incomplete evidence can block integration. Keep the saved worktrees for manual recovery. A portable backup preserves conversations but cannot resume worktrees.
- On Linux with bubblewrap, choose isolated checks for individual patches and the combined checkout. Only use trusted projects. Checks have a read-only checkout, temporary storage and no host network. TypeScript, Vitest, ESLint, Vite and Playwright use project dependencies. Browser checks need Chromium in the default Playwright cache. Python needs system pytest. Cargo requires an offline build with a lockfile. Custom checks accept simple arguments to node, python3 or cargo without a shell.
- Visual checks build a Vite site and inspect its home page at 1280 × 800 and 390 × 844. They record local screenshots, browser errors and horizontal overflow. When the project has @axe-core/playwright installed, serious and critical WCAG findings also fail the check. Review the images yourself, especially for pages that need a backend or login.
- Automatic Apply is off by default. It requires explicit confirmation, passing checks, approved patches and a clean path to the project. Application leaves changes unstaged. Cancel retains the separate checkouts.

## Run a milestone

1. Open a local Git repository with at least one commit. In **New session**, select **Milestone** and describe a change and its acceptance criteria. You can also choose **Project goal → Use next milestone**.
2. Select a signed-in provider. **Prompt Engineer** can refine the request first. Accepting a draft clears edit permissions. Accepting suggested workers switches to a custom team.
3. Allow Builder to edit a separate Git worktree. Optionally allow repairs and re-review. Expand **Parallel work and limits** to add a Test Builder or set limits. Select **Run milestone**.
4. Watch the **Agent wall**. Lead plans the work. Builder edits a checkout of the latest commit while Verifier examines the starting project. Reviewer receives the proposed patch and Verifier’s checklist. Lead summarizes what happened.
5. Open **Review** on Builder to inspect the diff. Only **Apply to project** changes the original checkout through Synapse. Review the patch yourself even after agent approval. An agent verdict does not demonstrate that tests passed.

With **Test Builder** enabled, the Lead shares one interface plan with both writers and the reviewers. Builder and Test Builder work in separate checkouts while Verifier prepares a checklist. Synapse combines compatible test changes in Builder’s checkout. During an authorized repair, Builder can correct both implementation and tests in that checkout, subject to your file restrictions. Conflicts pause the run and preserve both copies. Grok milestone agents can search and read files. Writers can also edit and write inside their worktrees. Run the tests yourself before applying changes.

Open **Timeline details** to inspect recorded phase times, review sections, repairs, clarification requests and retries. Choose **Copy summary** for Markdown with phase timing, roles, review verdict, check status, retries and repairs. Prompts, logs, project paths and session identifiers stay out of the summary. The wall labels synthesis as **Finalizing**. Completion means the run ended, and the verdict tells you whether the patch was approved. Repeated phase visits accumulate time. Pauses and unfinished visits interrupted by a server crash do not add guessed time.

On Linux with bubblewrap, **Parallel work and limits → Run TypeScript and changed Vitest and Playwright files before review** is off by default. Enable it only on a trusted local project. Checks use the project’s existing `node_modules`, a root `tsconfig.json` and changed `*.test.ts`, `*.test.tsx`, `*.test.js` or equivalent module files. They run in a separate network namespace with a read-only checkout, temporary storage and a 90-second limit per command except for Playwright, which allows ten minutes. Synapse shares check results and diagnostic locations with the reviewer. Check failures block approval and can trigger authorized repair. Unavailable checks leave review unverified. Changed `.spec.ts` and equivalent JavaScript and JSX files also run under Playwright. Synapse builds its own browser and server bundles in a temporary directory for these tests. Missing, skipped, flaky or failing browser cases block approval. Select **Playwright tests** in Mission Control for the whole suite.

Grok roadmap and milestone prompts describe available file tools. They cannot run shell commands. Each provider invocation is limited to 16 read-only or 24 writing turns, shortened when reported usage approaches the allowance. Excessive tool calls stop the assignment. A delayed usage report can still exceed the remaining allowance, especially with concurrent workers and cached context.

A large eligible patch can require up to eight review sections. The same reviewer receives the sections in order. All must pass on the same revision. A changed patch invalidates the previous review. Sensitive, truncated and unsupported changes still require manual inspection.

When the reviewer gives conflicting verdicts or omits evidence, Synapse asks once for a clearer answer on that revision. This read-only turn uses the same time and token limits. An explicit **UNVERIFIED** or another ambiguous answer leaves review to you. A clear request for changes can start an authorized repair.

Repairs require permission. Choose up to five rounds of changes and re-review. Grok retries are off by default. Allow one or two retries per agent to continue an incomplete turn or a missing patch in the same session. Provider errors and cancellations stop the attempt.

The optional team timer stops the run. The reported token budget pauses new turns once usage reaches the limit. Parallel turns can exceed it and providers may omit usage. Confirming **Resume** keeps prior token usage and renews the time allowance.

The worktree excludes uncommitted changes. Readers see the original checkout, including local edits. Provider permissions still apply. Only run trusted projects. Selected notes go to the team. Automatic review skips empty, unsupported, oversized or potentially sensitive patches. Review those manually.

The wall counts the Lead and all started agents. Queued work is separate. A quiet agent also counts as running or waiting. Stopped and disconnected agents are listed separately from errors. The team timer spans multiple turns, including repairs, and freezes when everyone finishes.

Drag a divider or focus it and use the arrow keys to resize panes. Use **Focus Builder** on a wide wall, or expand any pane and press Escape to return. A quiet indicator means 90 seconds without a log entry. Open a single conversation for full history or acceptance checks. Use **Agent wall** to return. The resource display shows host CPU and RAM and provider-reported tokens and costs when available. Check quota on demand for Codex or Grok. OpenCode may not report quota.

After a stop or restart, open the lead and choose **Resume** to confirm the saved checkpoint. No work restarts automatically. Completed assignments are retained. If the commit, notes or saved goal no longer match, inspect the existing worktree before starting again.

## Prompt Engineer

Write a request in **New session**, then select **Prompt Engineer**. Compare your request with the proposed prompt, edit it and choose **Use draft**. This returns to the composer with write access off. Review the provider, attachments and permissions before running. Plain requests sent from the composer bypass review. Starting a request with `Upgrade my prompt`, `Plan first` or `Just build it` opens review when you press Run.

- **Auto** keeps focused requests intact and adds instructions for complex ones. **Direct** keeps the request itself. **Enhance** adds context, constraints and acceptance checks.
- **Plan first** prepares a single planning turn. **Just build it** favors safe defaults. Neither mode grants write access. **Goal** adds milestone and handoff instructions.
- The sliders beside the title edit the global operating instructions or a project override. The local rules use English command phrases and keywords. Suggested roles are editable in the team setup. When you accept new assignments, all workers initially follow the lead and edits are off.
- **Refine with …** is optional. **Request rewrite** starts one real turn in a separate session using the selected provider, its project access, the proposed text and the selected notes. Review the returned text before accepting it. This consumes provider usage. Local comparison uses none.

For ongoing work, keep the final `## Acceptance checks` section with up to 12 `- ` lines of up to 400 characters each. **Acceptance checks** in the session lets you record evidence, save a checkpoint and draft the next step from outstanding items. A follow-up turns the previous evidence into a reference for rechecking. A completed agent turn does not verify a check. Find unfinished work under **Sessions → Outstanding checks**. Recovery never sends a prompt on its own.

## Project workspace

Open **Project goal → Edit plan** to track milestones and pin project memories. The plan lives in the local profile and its backups. Use **Insert in prompt** to share a checklist; attach pinned memories separately. Progress is checked off manually. A disconnected conversation with a provider ID offers an editable recovery message.

In **Settings → Codex LB**, choose **Connect Codex LB**, open the approval address in your browser, then choose **Check approval**. The connection is held in memory. Alternatively, set `SYNAPSE_CLB_CONFIG` to the absolute path of a private CLB Console JSON config with a server and access token. On Unix, restrict the file to its owner. Use browser approval for Windows DPAPI profiles.

Direct Codex is the default. Choose automatic routing or prefer an account. Before each routed Codex turn, Synapse checks both quota windows and prefers an eligible alternative when the preferred account is at or below 10% remaining. It never replays a partially executed turn. This setting is local to Synapse and does not change standalone OpenCode or Grok sign-ins. Keep the Codex LB panel open for periodic refreshes and reset countdowns. **Settings → Project usage** separates last-turn and whole-thread snapshots. Token counts are not subscription percentages.

**Undo patch** is available for patches applied during the current server lifetime. It checks the worker revision, project commit, staged changes and destination file contents before reversing. Keep the worktree until review is complete.

## Packages

Download the archive for your platform and the matching checksum from the [GitHub releases](https://github.com/Kapekoodaa/synapse/releases).

## Run on Windows x64

This build is unsigned. To check the ZIP before opening it, compare its SHA-256 hash with the accompanying checksum file from your trusted source. In PowerShell, run the following in the download folder.

```powershell
$zip = 'synapse-0.1.0-alpha.20-windows-x64.zip'
$expected = (Get-Content -LiteralPath "$zip.sha256" -Raw).Split(' ')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw 'Checksum mismatch' }
```

Extract **synapse-0.1.0-alpha.20-windows-x64.zip** to a new folder. Open the extracted **Synapse** folder and double-click **Synapse.exe**. Keep the **runtime** folder beside the executable.

The ZIP includes Node.js and the web client. The desktop uses [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). If it is missing, install the Evergreen Runtime from Microsoft.

For an upgrade, close Synapse and extract the new ZIP to a fresh folder. Your profile and vaults stay separate. To remove the portable app, close it and delete only its extracted application folder.

## Install on Linux x86_64

Download the archive and checksum from the [GitHub releases](https://github.com/Kapekoodaa/synapse/releases). The archive includes the Tauri application, Node.js 24.24.0, the server and the web client. You need GTK 3, WebKitGTK 4.1, the usual GNU command-line tools and flock. No developer server, AppImage mount or administrator rights are needed. Keep both downloaded files together and close an old Synapse window before upgrading.

```sh
sha256sum -c synapse-0.1.0-alpha.20-linux-x64.tar.gz.sha256
tar -xzf synapse-0.1.0-alpha.20-linux-x64.tar.gz
./Synapse/install.sh
```

Open **Synapse** from your application menu. If the launcher is unavailable, run `~/.local/opt/synapse/synapse` from a terminal to see diagnostic messages. An upgrade preserves the previous managed installation at `~/.local/opt/synapse.previous`. To remove the app, close it and run `~/.local/opt/synapse/uninstall.sh`. Profiles, vaults, backups and the previous installation stay on disk.

## Start with a project

New profiles open **New session** in **Atlas**, a sample project with engineering notes about a Git changes viewer. Choose **Open your project** to use your own files, or **Explore sample map** to browse the example. Try **Ctrl+K**, search for **Git parser**, then press **Enter**. Switch between the editor and **Preview**, follow `[[Test renames]]` and use **Ctrl+S** to save. Existing vaults keep their own notes. Use **Copy code** in a note preview or agent response to copy the contents of a fenced code block without its formatting.

1. Select **Open your project**, **Add project** or **+** beside the project selector. In the desktop app, click **Choose** next to **Project folder** or drop a local folder there. Check the suggested name. You can also paste absolute paths in the desktop app or a browser. Select a separate Markdown vault if you have one. Leaving the project folder blank creates a private workspace. Agents run in the project folder and notes are indexed from the vault.
2. **Create project** opens its first session draft. Use **New session** for another. Enter a request or select a starter to fill in a draft. Choose an installed agent and review its access. **Notes** adds saved notes, tasks or memories in full. **Code** inserts the lines you select into your editable prompt. Check **Preview** before pressing **Ctrl+Enter**.
3. In a conversation, expand the tool updates, answer any Codex approval request or use **Stop** to interrupt the turn. Use **Ctrl+F** to search the conversation and **Save as memory** on an answer to keep it in your vault. Type a follow-up while a turn is running and send it yourself once the agent finishes.
4. Open **Map** from a conversation to follow its agent, linked notes and reported files. On a wide screen, select a connection to center it or select the center to open it. **Overview** returns to the full layout. Drag a card there to save its position. Zoom with the wheel, choose **Fit** to see all nodes, or press **L** on the map for a searchable list.
5. Use **Hand off to another agent** to edit a brief containing the latest exchange, status, reported files and any recognized decisions, checks or next steps. Verify those claims before relying on them. In longer conversations, you can preview and include the original request separately. Check the context and remove anything private before sending. The other provider starts a new conversation. Reopening a saved session resumes its own provider ID when you send a follow-up.

Use the project name above the prompt to change repositories. The local profile saves one new-session draft per project and separate follow-ups per conversation. Synced drafts survive restarts and are included in profile backups. If a sync warning appears, copy your text before closing. Recovered prompts do not restore write requests or submit automatically.

After a completed reply, **Suggested project memory** lets you edit detected decisions and next steps before saving them to Markdown. As you type a new prompt, **Related memories** shows up to three keyword matches from this project. Review any warnings about newer file changes and choose **Attach memory** to include the full note.

### Run a team

1. Open a local project and select **New session → Team**. Choose the lead provider. Each of two to four workers can follow the lead or use a specific installed provider. Other providers use their default model settings. Every selected provider receives your prompt and selected notes. The lead also receives the workers’ reports.
2. Keep edits off for investigation. For implementation, enable **Allow edits in a separate worktree** only for the workers that need it. Git and a committed project root are required for writes. Readers and the lead see your original checkout, including local edits. Each writer starts from the same commit, in its own detached worktree. Workers run in parallel and cannot review one another’s pending edits through their own checkout.
3. **Run team** starts up to five provider turns, including a lead that combines the completed answers. The lead receives bounded, filtered answers and reported source paths. It does not see the workers’ patches in its checkout. Usage labels show the latest turn or the entire thread as reported by the provider. Any cost shown is a provider estimate.
4. Open a worker from the roster to read its conversation or respond to a Codex approval. Select its role to switch to another worker. **Stop worker** interrupts just that worker. **Stop team** interrupts the group. If only some workers succeed, the lead can still summarize their answers. A follow-up continues one conversation. **Reuse team** opens the original prompt, assignments and note selection with edits off. It uses the current versions of available notes. Review the shared preview before sending.
5. For a writer, select **Review changes**. Inspect the complete patch before confirming **Apply to project**. Synapse checks the reviewed version, base commit and destination paths again. Supported text edits and new source files land unstaged using the project’s Git line endings. Finish active sessions first. Synapse can preserve unstaged edits in the same file when they fall outside the patch and its context. Refresh the review if a local edit changes before confirmation. Staged edits in the target files still block Apply. Resolve conflicts, deletions, renames, incomplete previews, custom file conversions and other unsupported changes manually in Git.

Worktrees separate Git changes. The provider’s file and process permissions still apply. Grok workers with edits enabled receive file edit and write rules relative to their worktree. They get no automatic shell approval from Synapse. Use trusted projects and providers.

Synapse retains worktrees under the profile’s `worktrees` folder, including after applying a patch. **Copy path** gives the full location. Keep a separate copy of any work you need. Profile backups include the conversations and exclude worktree contents. Removing a worktree in Git prevents future review and follow-up in it.

### Review code and local changes

**Project files** reads eligible text files from the local Git index. Stage a file to make its current version available there. A file's unstaged edits and untracked files are excluded. The code map follows relative JavaScript and TypeScript imports. Dashed links are possible test or source matches based on names. Select up to 120 lines and 8,000 characters for one excerpt. Check the text for secrets before using it.

An inline diff is the record an agent returned for a turn. **Local changes** shows what Git sees now, including edits made outside Synapse. In a separate worker checkout the link reads **Worktree** and opens that worker’s files. Opening a review leaves files unchanged. A tool can edit files without reporting them, so the session's reported files may be incomplete. For SSH projects the Changes view refers to the local repository.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+Shift+J | New session |
| Ctrl+Enter | Send a new request |
| Enter / Shift+Enter | Send a follow-up when idle / insert a line |
| Ctrl+K / Ctrl+Shift+K | Quick find / commands |
| Ctrl+F | Find in the open conversation |
| Ctrl+M | Switch between the map and sessions |
| Ctrl+O | Browse tracked files in a local project |
| Ctrl+S | Save the open note |
| Alt+Left / Alt+Right | Go back or forward in this project outside a text field |
| Ctrl+/ | Show shortcuts |

### Renaming notes

Use the pencil in the editor to rename a note or move it to a subfolder. Save any open drafts first. Synapse lists the files that need wiki link updates before writing them. It keeps aliases, headings, inline code and fenced code intact. A move can also change the relative links inside the moved note. Already ambiguous or missing references and ordinary Markdown links stay as written. Check them manually after a move.

## Watch simultaneous sessions

Open **Sessions** in the project you want to monitor. Each active session has a card with its latest text and permission state. Select a card for the conversation and approval controls. Use the session menu to rename, pin or archive finished conversations. Choose **Archived** to restore one with its links intact. Reconnecting restores live previews without resending the user prompt.

The live grid shows sessions launched in Synapse, including team members. External terminals and the development team console run separately.

## Connect a saved conversation

Open **Sessions → Link session**, select Codex or OpenCode and click **Find sessions**. Select a match and click **Link session**. Synapse checks the directory again. It requests up to 100 recent provider entries and retains only exact directory matches. A session from a sibling folder, a different account or an older provider list may be unavailable.

Only the reference, title and new Synapse activity appear locally. The provider keeps earlier messages. Newly linked sessions start with read-only or plan permissions. If an entry is already linked, Synapse opens the existing reference with its existing settings. Finish any turn in another client before continuing. OpenCode cannot always report whether a separate terminal is still busy. Linking a conversation does not attach to its terminal or replay output that arrived while disconnected.

### Compatibility history

These checks span multiple builds. See PROGRESS.md for the tests run on the current alpha.

| Component | Check |
| --- | --- |
| Windows 11 x64, WebView2 | Packaged desktop launch, native folder selection, note save with Ctrl+S, backend shutdown and relaunch in an isolated profile |
| Arch Linux x86_64, KDE Wayland, WebKitGTK 2.54.4 | Desktop launch, isolated packaged WebKit window and local profile |
| Codex CLI 0.177.4 | App Server over stdio, local thread discovery, file changes and exact-ID resume |
| Grok Build 2.0.25 | Local Grok 4.7 with xhigh reasoning, start and resume of Synapse-created sessions |
| OpenCode 2.5.1 local and 2.4.3 remote | JSON CLI, plan mode, conversation discovery and resume, SSH recovery |

Install and authenticate any desired CLI separately. Check that it runs in a terminal first. Use **Settings → Set up agents → Check again** to detect a newly installed executable in an existing search location. Synapse looks in PATH and the user's `.local/bin`, `.opencode/bin` and `.grok/bin` folders. On Windows, use native executables such as `codex.exe`, `grok.exe` and `opencode.exe`. Shell wrappers such as `.cmd` and `.ps1` are skipped. Use `SYNAPSE_CODEX` for a custom Codex executable. Restart the app after changing PATH. A provider indicator reports executable availability. Sign-in, quota, network access and model availability are checked by the provider. A blank OpenCode model selects its configured default, which may have a cost.

For a remote project, enter `user@host` and an absolute remote project path. Configure a trusted host key and noninteractive SSH key access first. Synapse uses strict host verification and batch mode. It starts OpenCode on the remote host. The vault and Git panel stay local. Synapse does not copy provider credentials, sync a checkout or run a remote daemon. After a disconnect, verify the state of any remote work before sending a follow-up. Stopping the local SSH process cannot guarantee the remote process stopped.

### Permissions and privacy

Leave write access off for planning. Codex requests read-only or workspace-write mode with on-request approvals. Supported command and file requests have explicit Allow and Deny controls. A workspace-write session may edit files without a separate prompt for each operation. Grok and OpenCode enforce their own plan or execution modes and have no interactive approval bridge here. Plan mode can still read files. Limit each project to a directory you trust.

A model receives your message and selected context. Tools may read other files within their permissions. The app stores local activity, session IDs, prompts, diffs, drafts and notes. Filtering covers several common credential formats and cannot remove every secret. Keep secrets out of prompts and notes. Protect the profile and backups. Provider history and billing are independent of Synapse.

The backend listens only on 127.0.0.1 and validates the origin and a per-launch token. Keep the printed browser link private. Only one backend may open a profile at a time. Turns have a 45-minute timeout.

## Recovery

On Windows, new profiles use `%LOCALAPPDATA%\Synapse`. If an earlier build created `%USERPROFILE%\.local\share\synapse\synapse.db`, Synapse keeps using that profile. On Linux the default is `~/.local/share/synapse`. Both platforms honor `XDG_DATA_HOME` and use its `synapse` subfolder when set. An explicit `SYNAPSE_HOME` takes precedence over all defaults.

Markdown remains in the configured vault. The alpha indexes up to 10,000 notes, 20 MiB in total and 1 MiB per file. Hidden paths and symlinks are skipped. Trash moves files under `.synapse-trash` in the vault. If an external edit conflicts, save a copy of your draft or reload the disk version.

If a draft changes in another window, keep the conflicting tab open until you resolve it. **Save draft as new copy** keeps your text in a separate note and leaves the other window's draft in place. **Recover server draft** replaces this tab's text with the stored version. If the draft could not be loaded, use **Retry loading draft** before saving. Close and reopen old tabs after updating Synapse.

When no turn is active, choose **Settings → Create backup** and keep the resulting directory intact. Synapse waits for this tab's pending draft writes and stops if a conflict needs attention. Check other windows for unsaved work first. The backup covers the profile database and eligible Markdown notes. It excludes code, provider histories and credentials, hidden files, ignored files and skipped content. Keep independent copies of your repositories and vaults.

Close Synapse. Restore only a backup you trust into a new folder. Replace the first path below with the backup directory shown in Settings.

On Windows, open PowerShell in the extracted Synapse folder.

```powershell
$destination = Join-Path $env:USERPROFILE 'Synapse-restored'
.\runtime\node.exe .\runtime\server.mjs --restore 'C:\path\to\backup' $destination
if ($LASTEXITCODE -eq 0) {
  $env:SYNAPSE_HOME = $destination
  .\Synapse.exe
}
```

On Linux, use the installed runtime.

```sh
cd "$HOME/.local/opt/synapse"
runtime/node runtime/server.mjs --restore "/path/to/backup" "$HOME/Synapse-restored"
SYNAPSE_HOME="$HOME/Synapse-restored" ./synapse
```

Restored notes live in separate vaults beneath the new profile. External project roots still point to their original locations. Review them before allowing tools to write. A saved session also needs the same provider account and its retained conversation. Keep the old profile until you have checked the new one. The menu launcher uses the default profile unless you configure its environment.

## Build and test

Development requires Node.js 24.14 or newer and pnpm 11.25.0. Native builds also require Rust and Cargo. On Windows use the [MSVC toolchain and WebView2](https://v2.tauri.app/start/prerequisites/). Linux requires GTK 3 and WebKitGTK 4.1 development files. Both packaging scripts verify the bundled Node archive against a pinned checksum.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm check
pnpm test
pnpm build
pnpm e2e
node scripts/browser-bench.mjs
```

On Windows x64, run the following in PowerShell. The packaging command builds the desktop, checks a copied ZIP with a disposable profile, verifies save and restart, and writes the ZIP and SHA-256 file under `release`.

```powershell
cargo test --locked --release --manifest-path apps/desktop/Cargo.toml
pnpm package:windows
```

On a Linux x86_64 build machine, `bash scripts/check.sh --package` also runs the Rust tests, builds the archive and checks a copied archive in an isolated home. For a release, open the installed desktop with a disposable profile, save a note, close it and confirm the backend exits. Relaunch the same profile and check that the note is still present.

For browser development run `pnpm build`, then `pnpm dev`, and open the one-time address in the terminal. Use `SYNAPSE_PORT` to choose the local port. Run `pnpm start` to serve an existing production build. Use the archive for the complete desktop runtime.

### Optional live checks

The regular tests use disposable profiles and stub providers. After `pnpm build`, use one of the following commands to test an installed CLI. Each command creates a separate temporary project and Synapse profile. It uses your actual provider account, can consume quota and can leave conversations in provider history.

```sh
pnpm check:provider grok
pnpm check:provider grok --team
```

Replace `grok` with `codex` or `opencode`. For OpenCode, you can insert a `provider/model` after `opencode`. The default check verifies two-turn recall across a server restart. The team check uses three read-only conversations and checks that the lead received both workers’ sample values. Both checks verify the test project’s contents and print only the outcome.

This alpha targets Windows x64 and Linux x86_64. macOS has no verified build. See the archive's THIRD_PARTY_NOTICES.md and runtime/LICENSE.node for dependency notices.
