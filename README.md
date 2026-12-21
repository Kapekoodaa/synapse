# Synapse 0.1.0-alpha.3

Synapse connects a Markdown workspace to coding agents on Linux. Pick a note in Universe, send it to an agent, review the result and continue the conversation from its graph node. Notes and search work offline. Agent turns use the provider accounts and limits configured on your machine.

## Install on Linux x86_64

The private archive includes the Tauri application, Node.js 24.24.0, the server and the web client. You need GTK 3, WebKitGTK 4.1, the usual GNU command-line tools and flock. No developer server, AppImage mount or administrator rights are needed. Keep both downloaded files together and close an old Synapse window before upgrading.

```sh
sha256sum -c synapse-0.1.0-alpha.3-linux-x64.tar.gz.sha256
tar -xzf synapse-0.1.0-alpha.3-linux-x64.tar.gz
./Synapse/install.sh
```

Open **Synapse** from your application menu. If the launcher is unavailable, run `~/.local/opt/synapse/synapse` from a terminal to see diagnostic messages. An upgrade preserves the previous managed installation at `~/.local/opt/synapse.previous`. To remove the app, close it and run `~/.local/opt/synapse/uninstall.sh`. Profiles, vaults, backups and the previous installation stay on disk.

## Try it in Atlas

1. Open **Universe**. Double-click Helsinki to edit the sample note. Use **Ctrl+S** to save. Add a link such as `[[Bookshops]]`, then open the linked note or return to the graph.
2. Drag a card on the technical map and zoom with the wheel. The map uses compact marks at low zoom. Zoom in to read a title, or choose **Fit** to see the whole project. The list toggle offers a searchable keyboard alternative. Use **Ctrl+K** for quick find. **Settings** includes motion and glow controls.
3. Use the plus button beside the project selector to choose your own code folder and, optionally, a separate Markdown vault. An empty path creates an app-managed folder. Agent tools run in the project root. Notes are indexed from the vault.
4. Choose **Run agent**, review the selected provider, model, project, permissions and full prompt preview, then send. Attach only saved notes you want the provider to receive. A changed reference blocks submission until you review the update.
5. Follow the session timeline. The approval inbox opens pending Codex requests. **Stop** interrupts a turn. Save useful answers to Memory. **Changes** shows local Git state, including work done outside Synapse. File nodes represent successful changes explicitly reported by Codex. Shell commands and other tools can edit files without reporting a file event.
6. Reopen a session and send a follow-up to resume the same provider ID. Reopening the window or graph never resubmits a prompt.

## Watch simultaneous sessions

Open **Sessions** in the project you want to monitor. Each active session has a card with its latest text and permission state. Select a card for the conversation and approval controls. Finished sessions remain in the history. Reconnecting restores live previews without resending the user prompt.

The live grid shows sessions launched in Synapse. External terminals and the development team console run separately.

## Connect a saved conversation

Open **Sessions → Link session**, select Codex or OpenCode and click **Find sessions**. Select a match and click **Link session**. Synapse checks the directory again. It requests up to 100 recent provider entries and retains only exact directory matches. A session from a sibling folder, a different account or an older provider list may be unavailable.

Only the reference, title and new Synapse activity appear locally. The provider keeps earlier messages. Newly linked sessions start with read-only or plan permissions. If an entry is already linked, Synapse opens the existing reference with its existing settings. Finish any turn in another client before continuing. OpenCode cannot always report whether a separate terminal is still busy. Linking a conversation does not attach to its terminal or replay output that arrived while disconnected.

### Tested setup

| Component | Check |
| --- | --- |
| Arch Linux x86_64, KDE Wayland, WebKitGTK 2.54.4 | Desktop launch, isolated packaged WebKit window and local profile |
| Codex CLI 0.177.4 | App Server over stdio, local thread discovery, file changes and exact-ID resume |
| Grok Build 2.0.25 | Local Grok 4.7 with xhigh reasoning, start and resume of Synapse-created sessions |
| OpenCode 2.5.1 local and 2.4.3 remote | JSON CLI, plan mode, conversation discovery and resume, SSH recovery |

Install and authenticate any desired CLI separately. Check that it runs in a terminal first. The desktop launcher also searches the local user bin, OpenCode bin and the installed ChatGPT resources directory. Use `SYNAPSE_CODEX` for a custom Codex executable. A provider indicator reports executable availability. Sign-in, quota, network access and model availability are checked by the provider. A blank OpenCode model selects its configured default, which may have a cost.

For a remote project, enter `user@host` and an absolute remote project path. Configure a trusted host key and noninteractive SSH key access first. Synapse uses strict host verification and batch mode. It starts OpenCode on the remote host. The vault and Git panel stay local. Synapse does not copy provider credentials, sync a checkout or run a remote daemon. After a disconnect, verify the state of any remote work before sending a follow-up. Stopping the local SSH process cannot guarantee the remote process stopped.

### Permissions and privacy

Leave write access off for planning. Codex requests read-only or workspace-write mode with on-request approvals. Supported command and file requests have explicit Allow and Deny controls. A workspace-write session may edit files without a separate prompt for each operation. Grok and OpenCode enforce their own plan or execution modes and have no interactive approval bridge here. Plan mode can still read files. Limit each project to a directory you trust.

A model receives your message and selected context. Tools may read other files within their permissions. The app stores local activity, session IDs, prompts, diffs, drafts and notes. Filtering covers several common credential formats and cannot remove every secret. Keep secrets out of prompts and notes. Protect the profile and backups. Provider history and billing are independent of Synapse.

The backend listens only on 127.0.0.1 and validates the origin and a per-launch token. Keep the printed browser link private. Only one backend may open a profile at a time. Turns have a 45-minute timeout.

## Recovery

By default the profile is `$XDG_DATA_HOME/synapse` or `~/.local/share/synapse`. Set `SYNAPSE_HOME` to choose another folder. Markdown remains in the configured vault. The alpha indexes up to 10,000 notes, 20 MiB in total and 1 MiB per file. Hidden paths and symlinks are skipped. Trash moves files under `.synapse-trash` in the vault. If an external edit conflicts, save a copy of your draft or reload the disk version.

When no turn is active, choose **Settings → Create backup** and keep the resulting directory intact. The backup covers the profile database and eligible Markdown notes. It excludes code, provider histories and credentials, hidden files, ignored files and skipped content. Keep independent copies of your repositories and vaults.

Close Synapse. Restore only a backup you trust into a new folder. Replace the first path below with the backup directory shown in Settings.

```sh
cd "$HOME/.local/opt/synapse"
runtime/node runtime/server.mjs --restore "/path/to/backup" "$HOME/Synapse-restored"
SYNAPSE_HOME="$HOME/Synapse-restored" ./synapse
```

Restored notes live in separate vaults beneath the new profile. External project roots still point to their original locations. Review them before allowing tools to write. A saved session also needs the same provider account and its retained conversation. Keep the old profile until you have checked the new one. The menu launcher uses the default profile unless you configure its environment.

## Build and test

Development requires Node.js 24.14 or newer and pnpm 11.25.0. For native builds install Rust, Cargo, GTK 3 and WebKitGTK 4.1 development files. The Linux package script verifies the bundled Node archive against a pinned checksum.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
bash scripts/check.sh
node scripts/browser-bench.mjs
bash scripts/package-linux.sh
bash scripts/test-package.sh "$PWD"/release/synapse-0.1.0-alpha.3-linux-x64.tar.gz
```

For browser development run `pnpm build`, then `pnpm dev`, and open the one-time address in the terminal. Use `SYNAPSE_PORT` to choose the local port. Run `pnpm start` to serve an existing production build. Use the archive for the complete desktop runtime. Tests use disposable profiles and stub providers. Live CLI checks are separate and use provider allowances.

This private alpha targets Linux x86_64. Other distributions, Windows and macOS have no verified build. See the archive's THIRD_PARTY_NOTICES.md and runtime/LICENSE.node for dependency notices.
