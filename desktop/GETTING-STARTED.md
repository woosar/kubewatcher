# Getting started with Tauri

The essentials for working in this project: how the two halves fit together,
the commands you will run every day, and the things that trip people up.
Official docs: <https://v2.tauri.app>.

## The mental model

A Tauri app is **two programs in one window**:

| Half | Lives in | Runs as | Language |
| --- | --- | --- | --- |
| Frontend | `src/` | a web page in the OS webview (WebView2 on Windows, WebKit on macOS/Linux) | React + TypeScript |
| Backend | `src-tauri/` | the native process that owns the window | Rust |

There is no Node.js and no bundled browser in the shipped app. Vite compiles
the frontend to static files in `dist/`, and Tauri embeds them in the Rust
binary. The frontend can only reach the machine (files, shell, network
without CORS, OS dialogs …) by asking Rust, and Rust only answers what the
**capabilities** allow.

## Daily commands

```sh
pnpm tauri dev        # Vite dev server + Rust app, hot reload for the frontend
pnpm tauri build      # release build + installers in src-tauri/target/release/bundle
pnpm build            # type-check and build the frontend only
pnpm lint             # ESLint
pnpm dlx shadcn@latest add <component>   # add a shadcn/ui component
pnpm tauri icon app-icon.svg             # re-render every app icon size
```

`pnpm tauri dev` restarts the Rust side whenever a file in `src-tauri/`
changes; frontend changes hot-reload without a restart. The first Rust build
takes minutes, later ones seconds.

If the project was created with `--installer-dir`, `pnpm build:app` runs
`tauri build` and then moves the installers and the binary to that directory.

## Project layout

```
src/                         the frontend
├── App.tsx                  the starter screen; replace it
├── lib/invocations.ts       one typed wrapper per Rust command (see below)
├── lib/themes.ts            theme registry (Violet is the default)
├── components/ui/           shadcn components, as the CLI writes them
├── styles/                  theme tokens, themes and the skin
└── i18n/                    i18next setup and the en / de locales
src-tauri/                   the backend
├── src/lib.rs               commands, plugins, app setup — start here
├── src/main.rs              calls lib.rs; leave it alone
├── Cargo.toml               Rust dependencies
├── tauri.conf.json          window, bundle and build settings
├── capabilities/            what the frontend is allowed to call
└── icons/                   generated from app-icon.svg
```

## Calling Rust from the frontend

### 1. Write a command in `src-tauri/src/lib.rs`

```rust
#[tauri::command]
fn add(a: i32, b: i32) -> i32 {
    a + b
}

// Fallible and async commands: return Result<T, String> (or an error type
// that implements serde::Serialize) and the promise rejects with the error.
#[tauri::command]
async fn read_notes(path: String) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}
```

### 2. Register it

```rust
.invoke_handler(tauri::generate_handler![greet, add, read_notes])
```

A command that is not listed here fails at runtime with "command not found",
not at compile time.

### 3. Wrap it in `src/lib/invocations.ts`

Every command gets exactly one typed wrapper, and components import the
wrapper instead of calling `invoke` themselves:

```ts
export function add(a: number, b: number): Promise<number> {
  return invoke<number>("add", { a, b })
}

export function readNotes(path: string): Promise<string> {
  return invoke<string>("read_notes", { path })
}
```

The command name string appears only here. Argument keys are **camelCase** on
the JavaScript side even when the Rust parameter is snake_case
(`user_id` → `{ userId }`); Tauri converts them.

### Arguments and return values

Anything that implements `serde::Deserialize` can be an argument and anything
that implements `serde::Serialize` can be returned. Add `serde` with
`features = ["derive"]` to `Cargo.toml` (it usually is already) and derive:

```rust
#[derive(serde::Serialize, serde::Deserialize)]
struct Note { title: String, body: String }
```

## Rust → frontend: events

For progress, background work or anything Rust starts on its own:

```rust
use tauri::Emitter;
app.emit("download-progress", 42)?;
```

```ts
import { listen } from "@tauri-apps/api/event"
const unlisten = await listen<number>("download-progress", (e) => console.log(e.payload))
// call unlisten() when the component unmounts
```

For a stream tied to one call (large transfers), use a `tauri::ipc::Channel`
argument instead of events.

## Shared state in Rust

```rust
use std::sync::Mutex;

#[derive(Default)]
struct Counter(Mutex<u32>);

#[tauri::command]
fn increment(state: tauri::State<Counter>) -> u32 {
    let mut n = state.0.lock().unwrap();
    *n += 1;
    *n
}

// in run():
.manage(Counter::default())
```

## Capabilities and permissions

Tauri 2 denies by default. `src-tauri/capabilities/default.json` lists what
the window may use, for example:

```json
{
  "identifier": "default",
  "windows": ["main"],
  "permissions": ["core:default", "opener:default"]
}
```

Your own `#[tauri::command]`s are allowed without an entry. **Plugin**
features are not: when a plugin call fails with "not allowed", the fix is
almost always a missing permission here, sometimes with a scope (for example
which URLs `http:default` may reach, or which folders `fs` may touch).

## Plugins

Most OS features come as official plugins, each a Rust crate plus an npm
package:

```sh
pnpm tauri add fs          # also: dialog, store, shell, notification,
                           # clipboard-manager, updater, log, sql, http …
```

`tauri add` installs both halves, registers the plugin in `lib.rs` and adds
its default permission. Check the plugin's page for the permissions you need
beyond the default.

## Configuration: `tauri.conf.json`

| Key | What it does |
| --- | --- |
| `productName`, `version`, `identifier` | app name, version, and the reverse-DNS id the OS uses to store data — do not change the identifier after release |
| `build.devUrl` / `build.frontendDist` | where the dev server (port 1420) and the built frontend are |
| `app.windows` | size, title, resizable, decorations … of the windows created at start |
| `app.security.csp` | Content Security Policy; tighten it before shipping |
| `bundle.targets` | which installers to build (`msi`, `nsis`, `dmg`, `deb`, `appimage` …) |

## Debugging

- **Frontend:** right-click → *Inspect* in a dev build, or `Ctrl+Shift+I` /
  `Cmd+Option+I`. It is real browser devtools.
- **Rust:** `println!` / `eprintln!` print to the terminal running
  `pnpm tauri dev`. For structured logs, add the `log` plugin.
- **Release-only bugs:** `pnpm tauri build --debug` builds an installer with
  devtools enabled.

## Building and shipping

- Build on each target OS: Windows installers on Windows, macOS on a Mac.
  CI (the `tauri-apps/tauri-action` GitHub Action) does all three.
- Unsigned apps work but trigger SmartScreen / Gatekeeper warnings. Code
  signing and macOS notarization are configured under `bundle` in
  `tauri.conf.json`.
- Auto-updates: the `updater` plugin plus a signing key pair
  (`pnpm tauri signer generate`).
- The app icon is `app-icon.svg`. Replace it and run `pnpm tauri icon app-icon.svg`.

## Common pitfalls

| Symptom | Cause |
| --- | --- |
| `fetch` works in dev, fails after build | CORS: the built app's origin is `tauri://localhost` / `http://tauri.localhost`. Make the request from Rust, or use the `http` plugin |
| "Port 1420 is already in use" | an old `pnpm tauri dev` is still running; Tauri needs exactly that port |
| "command X not found" | not added to `generate_handler!` |
| "X not allowed" | missing permission in `capabilities/` |
| Arguments arrive as `None` / missing | JavaScript keys must be camelCase |
| Blank window on an old Windows machine | the WebView2 runtime is missing; the installer can bundle or download it (`bundle.windows.webviewInstallMode`) |
| UI freezes during a long Rust call | make the command `async` or move the work to `tauri::async_runtime::spawn` |

## This project's extras

- **Themes:** Violet is the default, with Jade and Retro in the palette
  picker. To add one, see the README section the generator came with, or
  copy `src/styles/themes/violet.css` and register it in `src/lib/themes.ts`.
- **Translations:** `t("key")` from `react-i18next`. Add strings to
  `src/i18n/locales/en.ts` first. `de.ts` is typed against it, so a missing
  key fails the build.

## Keeping up to date

```sh
pnpm update --latest           # frontend packages
cargo update                   # Rust crates within Cargo.toml's ranges (run in src-tauri/)
pnpm tauri info                # versions of everything Tauri-related
```

Keep `@tauri-apps/api`, `@tauri-apps/cli` and the `tauri` crate on the same
minor version. `tauri info` warns when they drift.
