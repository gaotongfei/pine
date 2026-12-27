# Pine

![Pine](./assets/app-screenshot.png)

A compact macOS desktop client for Pi.

## Run

Requires macOS, Node.js 22.19+ (tested with Node 24), Git, Xcode command-line tools, and a current Rust toolchain. Connect a model with Pi's `/login` or your normal Pi provider configuration.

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
