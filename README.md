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

- **⌘N** starts a standalone chat. Pi can search the web and read public pages, but gets no local tools, project instructions, templates, skills or extensions. Text and images you attach are sent to the selected provider. Pi still stores the conversation locally.
- **⌘O** opens a project. Use **+** beside a folder for another independent task. Switching conversations leaves agents running. **Esc** or the stop button interrupts the selected run. Quitting Pine stops runs.
- Pine makes one extra request to the selected model to title each new chat or task. It sends the first message text and attachment names, not the file contents. The title is saved with the Pi session.
- While Pi is working, **Enter** or the send arrow uses **Steering** to guide the next step. Use the menu beside the arrow to **Interrupt** (stop the current response and send now) or **Queue** (wait for Pi to finish). The next send defaults back to Steering.
- Before sending a project’s first message, choose a workspace under the composer:
  - **New worktree** (default for Git projects with a commit) uses the AI-generated title to name a new branch and checkout on first send, for example `add-dark-mode-a1b2c3d4`. The suffix keeps similar tasks separate. If the title is unavailable, Pine falls back to `task-…`. The checkout starts from the selected checkout’s `HEAD`, without uncommitted changes. Opening or discarding a draft creates nothing.
  - **Chat** lets Pi search the web and read project files, including local changes, without a new worktree, edit tools, shell commands or extensions. Existing Ask conversations reopen in this mode.
  - **Current folder** lets Pi edit directly in the selected folder. This is the default for non-Git folders, repositories without commits and checkouts explicitly opened from the branch menu.
- Linked tasks appear under the main checkout with a worktree badge. Follow-ups and diffs use the task’s actual folder. Pine keeps generated worktrees in `~/Library/Application Support/app.pine.desktop/worktrees/`. Commit and merge changes yourself; use the branch menu from another checkout to remove a clean worktree and keep its branch.
- Choose a model and thinking level, then open the model picker and click **Set as default**. New Pine chats and tasks use that pair. **Clear default** restores Pi’s defaults for future conversations without changing Pi’s CLI settings.
- **⌘K** searches sessions and projects. A **Pine** badge means the session was created in Pine. Pine checks the open, idle session for replies saved by the CLI. Avoid sending prompts to the same session simultaneously in Pine and the CLI.
- **⌘⇧D** shows all uncommitted changes in the Git worktree. The branch menu switches or creates local branches and opens, adds or removes linked worktrees.
- **⌘,** opens settings, including desktop notifications for background completions and refresh for models and session history.

Both chat modes use [Exa](https://exa.ai/docs/reference/exa-mcp) for web search and page reading. No extra API key is needed; free rate limits apply. When Pi uses the web, Exa receives the search query or page URL. Expand the steps in a reply to see what Pi sent. Avoid sharing sensitive data in searches or links.

Only open projects you trust. **New worktree** and **Current folder** use Pi’s normal tool settings. By default the coding agent can read, edit and write files, and run shell commands with your account’s permissions, including network access. A working directory is not a sandbox. Tasks in the same folder share files, and separate worktrees still share Git history and refs.

## Verification

```sh
npm run check
npm test
cargo check --manifest-path src-tauri/Cargo.toml
```

The Node tests use temporary projects and a local streaming model stub, not paid provider calls.
