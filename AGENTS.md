# Synapse development

Read PROGRESS.md for the active milestone. Limit context to the components being changed.
Build the smallest complete change, reuse existing behavior, and avoid speculative features.
Keep TypeScript strict. Validate process and filesystem boundaries. Keep credentials and session
data outside the repository. Never log authorization headers, model reasoning or full tool payloads.
Use isolated temporary directories and test data for integrations. Preserve local edits.
Run pnpm check, pnpm test and pnpm build before handing off shared changes.
Each worker owns the assigned paths. Return changes and focused evidence for integration review.
Only the lead integrates, pushes, or publishes. Never publish publicly without explicit permission.
