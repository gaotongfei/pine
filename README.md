# Pine

![Pine](./assets/app-screenshot.png)

A compact macOS desktop client for Pi.

## Installation

Download Pine from [GitHub Releases](https://github.com/pine-works/pine/releases).

To build from source instead, you'll need Node.js 22.19+ with npm, Git, Rust, and the Xcode Command Line Tools.

```sh
git clone https://github.com/pine-works/pine.git
cd pine
npm ci
npm run build
open src-tauri/target/release/bundle/macos/Pine.app
```
