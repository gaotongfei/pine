# Pine

![Pine](./assets/app-screenshot.png)

A compact macOS desktop client for Pi.

## Getting started

Open **Pine.app** on macOS 13.5 or later (Apple Silicon or Intel). You don't need to install Node.js, npm or the Pi CLI. Pine looks for a compatible Pi SDK in Pi's managed installation (`~/.pi/agent/install`) and common global npm installations. If it can't use one, click **Install Pi for Pine**. The first download requires an internet connection.

## Removing a project

Hover over a project in the sidebar and click **Remove project from Pine**. Pine unpins the project and archives its tasks and project chats. It never deletes files, branches, or worktrees, even if you normally delete worktrees when archiving a session. Finish or stop running tasks and send or clear unsent drafts first.

To restore a session, reopen the folder with **⌘O**, expand the project, and choose **Archived sessions**.

## Suggested next steps

After Pi finishes a reply, Pine asks the same model for one short follow-up in the background. If a suggestion appears in the empty message box, press **Tab** to fill it in, then edit it or press **Enter** to send. You can also ignore it and type your own message.

## Clarifying questions

When a missing detail would change the result, Pi can use `ask_user` to pause a chat or coding task. Click a suggested answer, type your own and press **Enter**, or **Skip** to continue without answering. **Esc** stops the run.

Switching conversations preserves pending questions and drafts. Questions and answers stay in the transcript. Turn on notifications in **Settings** (⌘,) to hear when a background task needs an answer or finishes.

## AI Accounts

If you already use Pi, Pine picks up your configured models and credentials. Otherwise, click **Choose provider** after installation. You can also open **Settings → AI Accounts → Connect account** (⌘,) at any time. No terminal is required.

- **Sign in** uses the provider's account flow. Follow the prompts in Pine and your default browser. Some providers show a device code to enter in the browser or let you paste a redirect URL back into Pine.
- **API key** opens Pi's setup prompts for that provider. Paste the key itself, not a shell command or environment variable. Models refresh automatically after you connect. Saving a key doesn't verify your plan or quota.
- Pi stores and renews credentials in its own profile (`~/.pi/agent/auth.json` by default). **Disconnect** removes the saved credential for both Pine and the Pi CLI after confirmation. It does not cancel a subscription or revoke a key at the provider. Finish running agents before changing accounts.

Keys supplied by your environment or [Pi provider configuration](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md) are managed there. Finder won't inherit keys exported only by your shell. Use **Refresh models** after changing credentials outside Pine.

## Pi Runtime

Open **Settings → Pi Runtime** (⌘,) to see the source, active version and latest release.

- **Install for Pine** switches from an existing CLI to an independent copy. **Check for updates** and **Update Pi** work without upgrading Pine. Automatic checks run at startup and daily unless disabled. Pine never installs an update without your approval or updates your CLI.
- Pine uses the official `pi.dev` installer metadata and lockfiles. Private npm verifies package integrity and runs `ci` without lifecycle scripts. Releases live side by side in `~/Library/Application Support/app.pine.desktop/pi-runtime/`. Pi is not bundled in the app.
- Finish running agents before switching. Pine starts the candidate bridge, checks the Node engine, SDK features and cached catalog, then atomically switches without reloading the window or clearing drafts. If the candidate fails, the old bridge stays connected. If a release needs newer Node.js, update Pine first. **Roll back** returns to the previous working installation if it is still present. At launch Pine also tries the previous installation if the selected one no longer works.
- **Refresh models** checks configured providers independently of Pi releases. Pine shows Pi's cached models first, refreshes in the background at startup, every four hours and when back online, and makes compatible chat models available to new runs immediately. **Refresh history** reindexes sessions and reloads the archive. `PI_OFFLINE` disables network refresh and runtime downloads.

The bridge and session indexer use the same private Node executable and SDK. Pine doesn't install commands globally, edit shell startup files or put its own Node or npm on `PATH`. Project shell commands still use your environment. Git features require Git.

## Development

Building from source requires macOS, Node.js 22.19+ with npm (tested with Node 24), Git, Xcode command-line tools and a current Rust toolchain.

```sh
npm ci
npm run dev
```

Optional: install the [GitHub CLI](https://cli.github.com/) and run `gh auth login` to see the current branch’s pull request beside its name. Click the PR number to open it, or **Create PR** to compare branches on GitHub. Pine doesn’t push changes or submit pull requests.

For a local, ad-hoc signed build:

```sh
npm run build
open src-tauri/target/release/bundle/macos/Pine.app
```

`npm run dev` and local `npm run build` show the Git branch used to build Pine in the macOS app menu and beside **Pine** at the bottom of the sidebar. DMG builds (`npm run build -- --bundles dmg`) and CI builds keep the plain **Pine** name.

Development and tests use the Pi SDK pinned in `package-lock.json` by default. Development runtime selections are separate from production. The build runs `scripts/prepare-node.mjs` for the Cargo target, downloads the official Node 24 LTS archive and verifies its pinned SHA-256 before extraction. Archives are cached under `src-tauri/binaries/`. Tauri signs the Node sidecar with the JIT entitlement required by V8 and includes npm as a private resource.

The default build targets the host architecture. With the matching Rust target installed, use `npm run build -- --target aarch64-apple-darwin` or `npm run build -- --target x86_64-apple-darwin` for an architecture-specific app.

## Agent files

Pine keeps agent data in `~/.pine/`:

- `agent/` — Pi-compatible `settings.json`, `AGENTS.md`, skills and extensions for Pine. Only coding tasks load instructions, skills and extensions.
- `sessions/` — new chat and task transcripts, unless `PI_CODING_AGENT_SESSION_DIR` or the agent’s `sessionDir` setting overrides it.
- `archived-sessions.json` — session IDs hidden from the sidebar, shared by development, production and Git worktree builds on this Mac. Sessions archived only in an older build’s local storage reappear in history. Archiving and restoring leave Pi transcripts untouched.
- `chats/` — working directory for standalone chats.
- `worktrees/<repo>/workspace-<number>/` — Git worktrees created by Pine. Pine waits up to five seconds for the AI title before creating a task’s branch. If the title takes longer, the task starts on a temporary branch and Pine renames it when the title arrives, without moving the folder. If you switch or rename the branch yourself, Pine leaves it alone.
- `worktree-roots/<repo>/` — the original project path for each task worktree. This keeps conversations grouped after worktree removal without changing their working directory.

Pine uses your Pi installation for models and credentials. It scans only its configured session directory and shows only sessions created in Pine. You can continue a Pine session in the Pi CLI without removing it from Pine’s history. To browse Pine’s default transcripts in the terminal, run `pi --session-dir ~/.pine/sessions --resume`.

## Verification

```sh
npm run check
npm test
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
npm run build
npm run test:app
```

The tests use temporary homes, projects, credentials and sessions, a loopback browser callback, and mocked provider responses. `test:app` is a separate online smoke test. It verifies the signature, launches the native app in an isolated home with `/usr/bin:/bin` on PATH, tests real Pi downloads, activation, account setup with a dummy key, indexing and rollback using the signed resources, and relaunches offline. It needs a macOS desktop session and access to pi.dev and the npm registry.
