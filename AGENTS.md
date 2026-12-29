# Architecture

- `src/` — React UI and frontend state.
- `bridge/` — Node.js backend, Pi SDK integration, Git, and agent tools.
- `shared/` — Types and contracts shared between frontend and bridge.
- `src-tauri/` — Native macOS integration, runtime management, and packaging.
- Keep business logic out of UI components. Reuse existing modules before creating new ones.

# Pi SDK

- Access the Pi SDK through `bridge/sdk.ts`. Do not import SDK runtime
  dependencies directly elsewhere.
- Pine must support independently installed and updated Pi runtimes.
- Prefer existing Pi SDK functionality over reimplementing it.

# Communication

- Define frontend–bridge API contracts in `shared/protocol.ts`.
- Keep bridge stdout reserved for protocol messages. Send logs to stderr.
- Never expose stored credentials or session file paths to the frontend.

# Agent permissions

- Standalone chats cannot access local files.
- Project chats have read-only project access.
- Only coding tasks can modify files, run commands, and load project instructions.
- Enforce permissions in code, never solely through prompts.

# Git and worktrees

- Never discard user changes or delete branches and worktrees without
  explicit authorization.
- Preserve user-selected branches and existing worktree associations.
- Never use raw user prompts as Git branch names.

# Development

- Prefer small, focused changes over unrelated refactors.
- Avoid new dependencies when existing functionality is sufficient.
- Preserve existing behavior unless a change is explicitly requested.
- Never edit generated files in `bridge-dist/`, `dist/`, or `src-tauri/target/`.

# Testing

- Run `npm run check` and `npm test` after TypeScript changes.
- Run `cargo test --manifest-path src-tauri/Cargo.toml` after Rust changes.
- Add regression tests for bug fixes and tests for new behavior.
- Use temporary directories, isolated profiles, and mocked providers in tests.
  Never use real user credentials, sessions, or projects.

# Prompts

Define all new prompts and model-facing instructions in `bridge/prompts.ts`, including tool descriptions, parameter guidance, and search objectives. Import them at the call site instead of writing prompt text inline. Use named constants for fixed text and small functions for prompts that vary by context.

# Documentation

- Keep README.md compact, simple, and focused on what Pine is and how to get started.
- Do not automatically document new features, bug fixes, implementation details, development notes, or testing instructions.
- Do not use README.md as a changelog, feature catalog, or development log.
- When explicitly asked to update README.md, make only the requested changes. Prefer revising existing content over adding new sections.
- Do not create additional documentation files unless explicitly requested.
- Summarize completed work in the conversation, not in repository documentation.
