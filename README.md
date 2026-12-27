# Pine

A compact macOS desktop client for Pi. React and TypeScript run in Tauri's system webview. A local Node process hosts Pi SDK sessions and talks to the webview over Tauri IPC and pipes. The packaged app has no local web server.

## Run

Requires macOS, Node.js 22.19+ (tested with Node 24), Git, Xcode command-line tools, and a current Rust toolchain. Connect a model with Pi's `/login` or your normal Pi provider configuration.

```sh
npm ci
npm run dev
```

For a local, ad-hoc signed build:

```sh
npm run build
open src-tauri/target/release/bundle/macos/Pine.app
```

Development uses the SDK pinned in `package-lock.json`. To keep the app small, the release reuses Node and the SDK from Pi's **managed installation** in `~/.pi/agent/install` (tested with Pi 1.12.0). It isn't a standalone redistributable. If Finder can't find Node, launch from a terminal with Node on PATH or set `PINE_NODE` to the absolute Node executable. Finder also won't inherit provider keys exported only by your shell.

## Workflow

- **⌘N** starts a standalone conversation. Pi gets no local tools, project instructions, templates, skills or extensions. Text and images explicitly attached by the user are sent to the selected provider. Pi still stores the conversation locally.
- **⌘O** opens a project. Use **+** beside a folder for another independent task. Switching conversations leaves agents running. **Esc** or the stop button interrupts the selected run. Quitting Pine stops runs.
- Pine makes one extra request to the selected model to title each new chat or task. It sends the first message text and attachment names, not the file contents. The title is saved with the Pi session.
- While Pi is working, **Enter** or the send arrow uses **Steering** to guide the next step. Use the menu beside the arrow to **Interrupt** (stop the current response and send now) or **Queue** (wait for Pi to finish). The next send defaults back to Steering.
- Before sending a project’s first message, choose a workspace under the composer:
  - **New worktree** (default for Git projects with a commit) creates a separate `pine/task-…` branch and checkout on first send. It starts from the selected checkout’s `HEAD`, without uncommitted changes. Opening or discarding a draft creates nothing.
  - **Ask** lets Pi read and search files in the selected folder, including local changes, without a new worktree, edit tools, shell commands or extensions.
  - **Current folder** lets Pi edit directly in the selected folder. This is the default for non-Git folders, repositories without commits and checkouts explicitly opened from the branch menu.
- Linked tasks appear under the main checkout with a worktree badge. Follow-ups and diffs use the task’s actual folder. Pine keeps generated worktrees in `~/Library/Application Support/app.pine.desktop/worktrees/`. Commit and merge changes yourself; use the branch menu from another checkout to remove a clean worktree and keep its branch.
- Choose a model and thinking level, then open the model picker and click **Set as default**. New Pine chats and tasks use that pair. **Clear default** restores Pi’s defaults for future conversations without changing Pi’s CLI settings.
- **⌘K** searches titles, messages, drafts and project paths. `cache redis` finds both words in one prompt or reply, in either order. `"cache redis"` requires that exact phrase. Each conversation appears once. Press **Enter** to jump to its best match.
- A **Pine** badge means the session was created in Pine. Pine checks the open, idle session for replies saved by the CLI. Avoid sending prompts to the same session simultaneously in Pine and the CLI.
- **⌘⇧D** shows all uncommitted changes in the Git worktree. The branch menu switches or creates local branches and opens, adds or removes linked worktrees.
- **⌘,** opens settings, including desktop notifications for background completions and refresh for models and session history.

Only open projects you trust. Editing agents can modify files and run commands with your account's permissions. A working directory is not a sandbox. Tasks in the same folder share files, and separate worktrees still share Git history and refs.

## Local search

The first message search builds a SQLite FTS5 index in `~/Library/Application Support/app.pine.desktop/search.db` using Node’s built-in SQLite. It stores a local, unencrypted copy of user and assistant text on the current conversation branch, including text attachments, but not images, tool output or thinking. No search data is sent to a provider. On subsequent searches Pine reindexes only changed sessions and removes sessions no longer in the library. Quit Pine and delete `search.db` to clear the index; the next search rebuilds it from Pi’s original files.

Title and draft matches come first. Message matches prefer contiguous phrases, then FTS5 relevance (BM25), then the most recent message. The trigram index supports partial words and code identifiers. Searches consisting only of one- or two-character terms scan the stored messages instead.

## Verification

```sh
npm run check
npm test
cargo check --manifest-path src-tauri/Cargo.toml
```

The Node tests use temporary projects and a local streaming model stub, not paid provider calls.
