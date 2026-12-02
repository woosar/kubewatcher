# kubewatcher desktop

kubewatcher as a desktop app (Tauri v2 + React + shadcn/ui, scaffolded with
create-tauri-shadcn). Same lists, actions, safety questions and journal as the terminal
UI: both are built on `crates/kubewatcher-core`.

**Where the tools run.** On Linux and macOS kubectl, helm and flux run right here. On
Windows every command runs inside a WSL distribution (Settings picks which one): its
home, its kubeconfig files in `~/.kube/config.d`, its journal and the tools Setup
installs into its `~/.local/bin`. If WSL is missing, Setup offers to install it.

```sh
pnpm install
pnpm tauri dev      # run
pnpm tauri build    # installers
```

Themes: the template's Violet, Jade and Retro plus Catppuccin, Tokyo Night, Kanagawa,
Rosé Pine, the Nightfox family, One Dark, Gruvbox Material, GitHub, Everforest,
Cyberdream and Tokyo Dark, generated from `tools/themes/palettes.toml`
(`python3 tools/themes/generate.py` writes them for both front ends).

**Views that follow the selection.** Logs opened from Workloads switch to whatever is
selected next (Pin keeps one). Logs and the inspector each open in a window of their own
(the window button); those windows follow the main window's selection, and anything that
needs the console or a terminal runs in the main window. Closing a window stops its
streams; closing the main window closes them all.

**Editing.** The inspector's Edit tab has a form (replicas, images, pull policy, cpu and
memory, env) that becomes one `kubectl patch`, and a YAML editor that becomes
`kubectl replace -f` (the file is written to `~/.config/kubewatcher/edits`). The confirm
dialog lists the changes or shows the diff first.

**Tables.** Columns can be hidden per kind (NOMINATED NODE and READINESS GATES are by
default); side panels are resized at their left edge (double-click resets). Both are
remembered. Live refresh is on at start (`w` toggles it).
