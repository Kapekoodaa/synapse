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
