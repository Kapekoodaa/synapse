# Synapse 0.1.0-alpha.1

Synapse is a private Linux x64 coding workspace. Markdown notes stay in local project vaults. Sessions run through the Codex CLI app-server, Grok Build 4.7 with xhigh reasoning, or OpenCode on this machine or on a remote host over SSH. Synapse has no hosted service.

This alpha is for private use.

## Requirements

Linux x86_64 is required. Development needs Node.js 24.14.0 or newer and pnpm 11.25.0.

Session providers are optional and must already be installed. Synapse looks for `codex`, `grok`, `opencode`, and `ssh` on PATH, then in the local user bin directory and the OpenCode bin directory. Set `SYNAPSE_CODEX` when the Codex binary has another name or location.

Arch Linux with KDE is the tested environment.

## Development

Install dependencies, then start the development server.

```
pnpm install
pnpm dev
```

Open the address printed in the terminal. Synapse binds to 127.0.0.1 and prints a link for that run.

Useful commands

```
pnpm check
pnpm test
pnpm build
pnpm start
pnpm desktop
```

`pnpm build` produces the web assets and the bundled server. `pnpm start` runs that build. `pnpm desktop` builds the desktop binary.

## Packaged build

`scripts/package-linux.sh` creates a Linux x86_64 archive with the desktop binary, bundled Node, the server, and the web assets. Extract the archive and run `install.sh` from the Synapse folder. The installer adds a desktop entry. Launch Synapse from that entry.

## Profile

Synapse stores the profile in a private data directory. Set `SYNAPSE_HOME` to use another profile folder. Set `SYNAPSE_PORT` to choose the listen port. An unset or zero port selects a free port.

Keep the server process running while you use the workspace. Use only the printed link for that run.

## Projects

A project has a name, an optional description, a local root, and a vault. Local agents run in the root. Notes live in the vault as Markdown files.

A remote project also has `user@host` and an absolute remote path. Remote sessions use OpenCode over SSH. Codex and Grok Build are available for local projects.

SSH uses batch mode and strict host key checking. The remote host must already allow noninteractive login, and OpenCode must be installed there.

## Notes and drafts

Notes, tasks, and memory items are `.md` files in the vault. Synapse watches the vault and refreshes the index when Markdown files change. Hidden paths, `node_modules`, and other file types are skipped.

Each save sends the revision that was loaded. If the file changed on disk, the save is refused until you reload.

A draft keeps unsaved editor content for a note, including body, kind, done state, and the revision it started from. Drafts stay in the profile. Saving writes the Markdown file. Load the current note again when you want the editor to follow the file on disk.

Trash removes a note from the active set. Rename changes its vault path.

Markdown notes remain in each project vault. Keep a separate copy of those vaults.

## Sessions

Choose a provider, enter a prompt, and attach context notes from the same project. The agent runs in the project root, or in the remote path for a remote project.

Codex sessions use the Codex CLI app-server and the default model. Grok Build sessions use model `grok-4.7` and reasoning effort `xhigh`. OpenCode sessions use the model string you provide and can run locally or remotely.

Send another turn to continue a session. Stop a run when you want the process to end. When a session asks for permission, approve or deny that request in the session view.

## Permissions

Leave Request write access off when the agent should inspect and plan. Enable it only when the agent should be allowed to change the project.

With write access off, Grok Build runs in plan permission mode and OpenCode uses the plan agent. With write access on, Grok Build runs in default permission mode and OpenCode uses the build agent.

Permission prompts still need an explicit allow or deny. Review the request and the project path before allowing a write.

## Backup and restore

Open Settings and choose Create backup. Synapse writes a profile backup and reports the backup path.

Restore into a new folder from the packaged install directory.

```
runtime/node runtime/server.mjs --restore <backup> <new-profile>
```

The target folder is the new profile. After restore, start Synapse with `SYNAPSE_HOME` set to that folder. Restore while Synapse is stopped. Keep the backup file after a successful restore until you have opened the new profile and checked the workspace.

## Limitations

Synapse 0.1.0-alpha.1 is private alpha software for Linux x86_64. Arch Linux with KDE is the tested setup. Other distributions and desktops are unverified.

The server listens on the local loopback interface. There is no Synapse account, hosted workspace, or remote sync service.

Providers must already work in a terminal. Remote projects support OpenCode over SSH. Codex and Grok Build sessions run on the local machine.

Vault watching follows Markdown files in the configured vault. Concurrent edits can conflict and need a reload.

A profile backup covers Synapse profile data. Project vaults stay in the folders you chose and need their own copies.

Backup restore creates a new profile folder. Point `SYNAPSE_HOME` at that folder to use it.
