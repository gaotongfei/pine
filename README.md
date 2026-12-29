# Pine

![Pine](./assets/app-screenshot.png)

A compact macOS desktop client for Pi.

## Getting started

Open **Pine.app** on macOS 13.5 or later (Apple Silicon or Intel). You don't need to install Node.js, npm or the Pi CLI. Pine looks for a compatible Pi SDK in Pi's managed installation (`~/.pi/agent/install`) and common global npm installations. If it can't use one, click **Install Pi for Pine**. The first download requires an internet connection.

# Development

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
