use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local};
use ratatui::Frame;
use ratatui::layout::{Constraint, Rect};
use ratatui::style::{Modifier, Style, Stylize};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Cell, Paragraph, Row, Table, TableState};

use crate::data_structures::Theme;
use crate::helpers;

const MAX_ENTRIES: usize = 5_000;

/// How a command was run.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RunMode {
    /// Run to completion, output captured.
    Capture,
    /// Long-running, output streamed (logs -f, get -w, flux reconcile).
    Stream,
    /// Handed the real terminal (exec -it, edit).
    Interactive,
    /// Detached helper process (port-forward).
    Background,
}

struct Outcome {
    ok: bool,
    elapsed: Duration,
    summary: String,
}

/// One journal entry as plain data, for front ends that draw it themselves.
#[derive(Clone, Debug, PartialEq)]
pub struct EntryView {
    pub id: u64,
    /// Local time, `YYYY-MM-DD HH:MM:SS`.
    pub at: String,
    pub command: String,
    pub origin: String,
    /// CHANGE, read, stream, shell or bg.
    pub kind: &'static str,
    pub change: bool,
    pub auto: bool,
    pub repeats: u32,
    /// None while it runs.
    pub ok: Option<bool>,
    pub seconds: Option<f64>,
    pub summary: String,
}

struct JournalEntry {
    id: u64,
    at: DateTime<Local>,
    started: Instant,
    command: String,
    origin: String,
    mode: RunMode,
    change: bool,
    auto: bool,
    repeats: u32,
    outcome: Option<Outcome>,
}

impl JournalEntry {
    fn kind_label(&self) -> &'static str {
        match (self.change, self.mode) {
            (true, _) => "CHANGE",
            (false, RunMode::Capture) => "read",
            (false, RunMode::Stream) => "stream",
            (false, RunMode::Interactive) => "shell",
            (false, RunMode::Background) => "bg",
        }
    }

    fn status(&self, theme: &Theme) -> (Span<'static>, String) {
        match &self.outcome {
            None => (Span::styled("…", theme.fg(theme.warning)), "running".into()),
            Some(o) => {
                let icon = if o.ok {
                    Span::styled("✔", theme.fg(theme.success))
                } else {
                    Span::styled("✘", theme.fg(theme.danger).bold())
                };
                (icon, format!("{:.2}s", o.elapsed.as_secs_f64()))
            }
        }
    }
}

/// Log of every command kubewatcher runs on your behalf: the bridge between
/// "I pressed a key" and "this is the kubectl/helm/flux command that did it".
/// Non-automatic entries are also appended to one log file per day.
pub struct Journal {
    entries: Vec<JournalEntry>,
    next_id: u64,
    /// `~/.local/state/kubewatcher/journal/`, if it could be created.
    dir: Option<PathBuf>,
    /// Today's open log file and the day it belongs to.
    file: Option<(String, File)>,
    pub filter: String,
    pub changes_only: bool,
    pub hide_auto: bool,
    state: TableState,
    follow: bool,
}

impl Journal {
    /// Logs go to `<dir>/YYYY-MM-DD.log`, one file per day; normally `dir` is
    /// `$XDG_STATE_HOME/kubewatcher/journal/` (default `~/.local/state/kubewatcher/journal/`).
    pub fn open(dir: Option<PathBuf>) -> Self {
        let dir = dir.filter(|dir| fs::create_dir_all(dir).is_ok());
        Self {
            entries: Vec::new(),
            next_id: 0,
            dir,
            file: None,
            filter: String::new(),
            changes_only: false,
            hide_auto: false,
            state: TableState::default(),
            follow: true,
        }
    }

    /// Appends to the file for `day`, switching files when the day changes.
    fn append(&mut self, day: String, text: &str) {
        let Some(dir) = &self.dir else { return };
        if self.file.as_ref().is_none_or(|(open_day, _)| *open_day != day) {
            let path = dir.join(format!("{day}.log"));
            self.file = OpenOptions::new().create(true).append(true).open(path).ok().map(|f| (day, f));
        }
        if let Some((_, file)) = self.file.as_mut() {
            let _ = writeln!(file, "{text}");
        }
    }

    /// Records a command that is about to run and returns its journal id.
    /// Consecutive identical automatic commands (watch polling) collapse into one entry.
    pub fn record(&mut self, argv: &[String], origin: &str, mode: RunMode, auto: bool) -> u64 {
        let command = helpers::shell_join(argv);
        if auto
            && let Some(last) = self.entries.iter_mut().rev().find(|e| e.auto && e.command == command)
            && last.outcome.is_some()
        {
            last.repeats += 1;
            last.at = Local::now();
            last.started = Instant::now();
            last.outcome = None;
            return last.id;
        }
        self.next_id += 1;
        self.entries.push(JournalEntry {
            id: self.next_id,
            at: Local::now(),
            started: Instant::now(),
            change: Self::is_change(&command),
            command,
            origin: origin.to_string(),
            mode,
            auto,
            repeats: 1,
            outcome: None,
        });
        if self.entries.len() > MAX_ENTRIES {
            self.entries.remove(0);
        }
        self.next_id
    }

    /// Marks a command as finished; the first line of its output/error becomes the summary.
    pub fn finish(&mut self, id: u64, ok: bool, output: &str) {
        let Some(entry) = self.entries.iter_mut().rev().find(|e| e.id == id) else {
            return;
        };
        if entry.outcome.is_some() {
            return;
        }
        // The summary is written to disk, and final values can hold secrets.
        let hidden = ok && ["--show-values", "--show-vars"].iter().any(|flag| entry.command.contains(flag));
        let summary: String = output
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(|l| if hidden { "(values shown, not logged)" } else { l })
            .unwrap_or("")
            .chars()
            .take(160)
            .collect();
        let outcome = Outcome { ok, elapsed: entry.started.elapsed(), summary };

        // Logged under the day the command started.
        let line = (!entry.auto).then(|| {
            let text = format!(
                "{}  {:<4} {:>7.2}s  {:<6}  {}\n    $ {}\n    → {}",
                entry.at.format("%Y-%m-%d %H:%M:%S"),
                if outcome.ok { "OK" } else { "FAIL" },
                outcome.elapsed.as_secs_f64(),
                entry.kind_label(),
                entry.origin,
                entry.command,
                if outcome.summary.is_empty() { "(no output)" } else { &outcome.summary },
            );
            (entry.at.format("%Y-%m-%d").to_string(), text)
        });
        entry.outcome = Some(outcome);
        if let Some((day, text)) = line {
            self.append(day, &text);
        }
    }

    /// The id of the newest entry, to ask for `changes_since` later.
    /// Every entry of this session, oldest first.
    pub fn entries(&self) -> Vec<EntryView> {
        self.entries
            .iter()
            .map(|e| EntryView {
                id: e.id,
                at: e.at.format("%Y-%m-%d %H:%M:%S").to_string(),
                command: e.command.clone(),
                origin: e.origin.clone(),
                kind: e.kind_label(),
                change: e.change,
                auto: e.auto,
                repeats: e.repeats,
                ok: e.outcome.as_ref().map(|o| o.ok),
                seconds: e.outcome.as_ref().map(|o| o.elapsed.as_secs_f64()),
                summary: e.outcome.as_ref().map(|o| o.summary.clone()).unwrap_or_default(),
            })
            .collect()
    }

    pub fn last_id(&self) -> u64 {
        self.next_id
    }

    /// Commands that changed something after entry `id`, oldest first; failed ones are left out.
    pub fn changes_since(&self, id: u64) -> Vec<String> {
        self.entries
            .iter()
            .filter(|e| e.id > id && e.change && e.outcome.as_ref().is_none_or(|o| o.ok))
            .map(|e| e.command.clone())
            .collect()
    }

    /// Whether a command modifies the cluster or your kubeconfig.
    fn is_change(command: &str) -> bool {
        let words: Vec<&str> = command.split_whitespace().collect();
        let verb = words.get(1).copied().unwrap_or("");
        let has = |w: &str| words.contains(&w);
        let dry_run = command.contains("--dry-run") || has("--export") || has("template");
        let changing = match words.first().copied() {
            Some("kubectl") => {
                [
                    "apply", "create", "delete", "edit", "patch", "replace", "scale", "label", "annotate", "set",
                    "cordon", "uncordon", "drain", "taint", "autoscale", "expose", "run",
                ]
                .contains(&verb)
                    || (verb == "rollout" && ["restart", "undo", "pause", "resume"].iter().any(|w| has(w)))
                    || (verb == "config" && ["use-context", "set-context", "delete-context", "rename-context"].iter().any(|w| has(w)))
            }
            Some("helm") => {
                ["install", "upgrade", "uninstall", "rollback"].contains(&verb)
                    || (verb == "repo" && (has("add") || has("remove")))
            }
            Some("flux") => ["suspend", "resume", "reconcile", "delete", "bootstrap", "install", "uninstall", "create"].contains(&verb),
            _ => false,
        };
        changing && !dry_run
    }

    fn visible(&self) -> Vec<usize> {
        (0..self.entries.len())
            .filter(|&i| {
                let e = &self.entries[i];
                (!self.changes_only || e.change)
                    && (!self.hide_auto || !e.auto)
                    && helpers::matches_filter([e.command.as_str(), e.origin.as_str()], &self.filter)
            })
            .collect()
    }

    pub fn step(&mut self, delta: isize) {
        let len = self.visible().len();
        let selected = helpers::step_selection(self.state.selected(), len, delta);
        self.state.select(selected);
        self.follow = selected.is_none_or(|s| s + 1 >= len);
    }

    pub fn clamp(&mut self) {
        let len = self.visible().len();
        self.state.select(helpers::clamp_selection(self.state.selected(), len));
    }

    pub fn selected_command(&self) -> Option<String> {
        let visible = self.visible();
        self.state
            .selected()
            .and_then(|i| visible.get(i))
            .map(|&i| self.entries[i].command.clone())
    }

    /// Full journal view (its own tab).
    pub fn render(&mut self, frame: &mut Frame, area: Rect, theme: &Theme) {
        let visible = self.visible();
        if self.follow {
            self.state.select(visible.len().checked_sub(1));
        }
        let rows = visible.iter().map(|&i| {
            let e = &self.entries[i];
            let (icon, duration) = e.status(theme);
            let time = if e.repeats > 1 {
                format!("{} ×{}", e.at.format("%H:%M:%S"), e.repeats)
            } else {
                e.at.format("%H:%M:%S").to_string()
            };
            let command_style = if e.change {
                theme.fg(theme.warning).add_modifier(Modifier::BOLD)
            } else if e.auto {
                theme.fg(theme.muted)
            } else {
                Style::new()
            };
            let summary_style = match &e.outcome {
                Some(o) if !o.ok => theme.fg(theme.danger),
                _ => theme.fg(theme.muted),
            };
            Row::new([
                Cell::from(time),
                Cell::from(icon),
                Cell::from(duration),
                Cell::from(e.kind_label()).style(command_style),
                Cell::from(e.origin.as_str()).style(theme.fg(theme.accent)),
                Cell::from(Line::from(vec![
                    Span::styled(format!("$ {}", e.command), command_style),
                    Span::styled(
                        e.outcome.as_ref().map(|o| format!("   → {}", o.summary)).unwrap_or_default(),
                        summary_style,
                    ),
                ])),
            ])
        });

        let mut flags = Vec::new();
        if self.changes_only {
            flags.push("changes only");
        }
        if self.hide_auto {
            flags.push("auto hidden");
        }
        let mut title = format!(" Journal ({}) ", visible.len());
        if !flags.is_empty() {
            title.push_str(&format!("[{}] ", flags.join(", ")));
        }
        if !self.filter.is_empty() {
            title.push_str(&format!("/{} ", self.filter));
        }
        let file = self.dir.as_ref().map_or("not saved to disk".to_string(), |d| format!("saved to {}/<day>.log", d.display()));
        let block = theme
            .block()
            .title(title)
            .title_bottom(Line::from(format!(" {file} ")).dim())
            .title_bottom(Line::from(" Enter → prompt · c changes only · a hide auto ").right_aligned().dim());
        let header = Row::new(["TIME", "", "TOOK", "KIND", "TRIGGERED BY", "COMMAND"])
            .style(theme.header());
        let table = Table::new(
            rows,
            [
                Constraint::Length(13),
                Constraint::Length(1),
                Constraint::Length(8),
                Constraint::Length(6),
                Constraint::Length(34),
                Constraint::Fill(1),
            ],
        )
        .header(header)
        .block(block)
        .column_spacing(1)
        .row_highlight_style(theme.selected())
        .highlight_symbol("▶ ");
        frame.render_stateful_widget(table, area, &mut self.state);
    }

    /// Compact "last few commands" strip shown under every view.
    pub fn render_strip(&self, frame: &mut Frame, area: Rect, theme: &Theme) {
        let height = area.height.saturating_sub(2) as usize;
        let start = self.entries.len().saturating_sub(height);
        let lines: Vec<Line> = self.entries[start..]
            .iter()
            .map(|e| {
                let (icon, duration) = e.status(theme);
                let style = if e.change {
                    theme.fg(theme.warning).bold()
                } else if e.auto {
                    theme.fg(theme.muted)
                } else {
                    Style::new()
                };
                let quiet = theme.fg(theme.muted);
                let mut spans = vec![
                    Span::styled(format!("{} ", e.at.format("%H:%M:%S")), quiet),
                    icon,
                    Span::styled(format!(" {duration:>7} "), quiet),
                ];
                if e.repeats > 1 {
                    spans.push(Span::styled(format!("×{} ", e.repeats), quiet));
                }
                spans.push(Span::styled(format!("$ {}", e.command), style));
                spans.push(Span::styled(format!("   ← {}", e.origin), theme.fg(theme.accent)));
                Line::from(spans)
            })
            .collect();
        let block = Block::bordered()
            .border_style(theme.fg(theme.muted))
            .title(Line::from(" Commands run · J hide · 5 full journal ").style(theme.fg(theme.muted)));
        frame.render_widget(Paragraph::new(lines).block(block), area);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn journal() -> Journal {
        Journal {
            entries: Vec::new(),
            next_id: 0,
            dir: None,
            file: None,
            filter: String::new(),
            changes_only: false,
            hide_auto: false,
            state: TableState::default(),
            follow: true,
        }
    }

    #[test]
    fn classifies_changes() {
        assert!(Journal::is_change("flux suspend kustomization apps -n flux-system"));
        assert!(Journal::is_change("kubectl rollout restart deployments/web -n shop"));
        assert!(Journal::is_change("kubectl config use-context prod"));
        assert!(Journal::is_change("helm rollback web 2 -n shop"));
        assert!(!Journal::is_change("kubectl get pods -n shop -o wide"));
        assert!(!Journal::is_change("kubectl rollout status -w deployments/web"));
        assert!(!Journal::is_change("kubectl create deployment web --image=nginx --dry-run=client -o yaml"));
        assert!(!Journal::is_change("flux create source helm bitnami --url=https://x --export"));
        assert!(!Journal::is_change("flux get kustomizations -A"));
    }

    #[test]
    fn collapses_repeated_auto_commands() {
        let mut j = journal();
        let argv = helpers::argv(&["kubectl", "get", "pods"]);
        let first = j.record(&argv, "watch", RunMode::Capture, true);
        j.finish(first, true, "NAME ...");
        let second = j.record(&argv, "watch", RunMode::Capture, true);
        assert_eq!(first, second);
        assert_eq!(j.entries.len(), 1);
        assert_eq!(j.entries[0].repeats, 2);

        // A manual run of the same command is always its own entry.
        j.record(&argv, "you", RunMode::Capture, false);
        assert_eq!(j.entries.len(), 2);
    }

    #[test]
    fn finish_records_summary_once() {
        let mut j = journal();
        let id = j.record(&helpers::argv(&["kubectl", "delete", "pod", "x"]), "Resources ▸ delete", RunMode::Capture, false);
        j.finish(id, false, "\nError from server (NotFound): pods \"x\" not found\n");
        j.finish(id, true, "ignored");
        let outcome = j.entries[0].outcome.as_ref().unwrap();
        assert!(!outcome.ok);
        assert_eq!(outcome.summary, "Error from server (NotFound): pods \"x\" not found");
        assert!(j.entries[0].change);
        j.finish(999, true, "unknown ids are ignored");
    }

    #[test]
    fn final_values_never_reach_the_log_and_changes_can_be_listed() {
        let mut journal = Journal::open(None);
        let debug = journal.record(&crate::helpers::argv(&["flux", "debug", "helmrelease", "web", "--show-values"]), "Flux", RunMode::Capture, false);
        journal.finish(debug, true, "password: hunter2\n");
        assert_eq!(journal.entries[0].outcome.as_ref().unwrap().summary, "(values shown, not logged)");

        let mark = journal.last_id();
        assert!(journal.changes_since(mark).is_empty());
        let read = journal.record(&crate::helpers::argv(&["kubectl", "get", "pods"]), "x", RunMode::Capture, false);
        journal.finish(read, true, "");
        let failed = journal.record(&crate::helpers::argv(&["kubectl", "delete", "pod", "a"]), "x", RunMode::Capture, false);
        journal.finish(failed, false, "denied");
        let scale = journal.record(&crate::helpers::argv(&["kubectl", "scale", "deploy/web", "--replicas=2"]), "x", RunMode::Capture, false);
        journal.finish(scale, true, "scaled");
        journal.record(&crate::helpers::argv(&["kubectl", "edit", "deploy/web"]), "x", RunMode::Interactive, false);
        assert_eq!(journal.changes_since(mark), ["kubectl scale deploy/web --replicas=2", "kubectl edit deploy/web"]);
    }

    #[test]
    fn classifies_helm_and_flux_changes() {
        assert!(Journal::is_change("helm repo add bitnami https://charts.bitnami.com"));
        assert!(!Journal::is_change("helm repo update"));
        assert!(!Journal::is_change("helm template web ./chart"));
        assert!(!Journal::is_change("ls -la"));
        assert!(!Journal::is_change(""));
    }

    #[test]
    fn writes_one_log_file_per_day() {
        let dir = helpers::test_dir("journal");
        let mut j = Journal::open(Some(dir.clone()));
        let id = j.record(&helpers::argv(&["kubectl", "get", "pods"]), "you", RunMode::Capture, false);
        j.finish(id, true, "");
        let auto = j.record(&helpers::argv(&["kubectl", "get", "pods"]), "watch", RunMode::Capture, true);
        j.finish(auto, true, "not logged");
        j.append("2000-01-01".into(), "first");
        j.append("2000-01-01".into(), "second");
        j.append("2000-01-02".into(), "next day");

        let today = Local::now().format("%Y-%m-%d").to_string();
        let log = fs::read_to_string(dir.join(format!("{today}.log"))).unwrap();
        assert!(log.contains("$ kubectl get pods") && log.contains("(no output)"), "{log}");
        assert!(!log.contains("not logged"));
        assert_eq!(fs::read_to_string(dir.join("2000-01-01.log")).unwrap(), "first\nsecond\n");
        assert_eq!(fs::read_to_string(dir.join("2000-01-02.log")).unwrap(), "next day\n");
        drop(j);
        fs::remove_dir_all(&dir).unwrap();

        // A "directory" that is really a file: the journal still works, in memory only.
        let file = helpers::test_dir("journal-file");
        fs::write(&file, "").unwrap();
        let mut j = Journal::open(Some(file.join("journal")));
        assert!(j.dir.is_none());
        j.append("2000-01-01".into(), "dropped");
        fs::remove_file(&file).unwrap();
    }

    #[test]
    fn keeps_a_bounded_history() {
        let mut j = journal();
        let argv = helpers::argv(&["kubectl", "get", "pods"]);
        for _ in 0..=MAX_ENTRIES {
            j.record(&argv, "you", RunMode::Capture, false);
        }
        assert_eq!(j.entries.len(), MAX_ENTRIES);
        assert_eq!(j.entries[0].id, 2);
    }

    #[test]
    fn labels_every_kind_of_run() {
        let mut j = journal();
        for (mode, label) in [
            (RunMode::Capture, "read"),
            (RunMode::Stream, "stream"),
            (RunMode::Interactive, "shell"),
            (RunMode::Background, "bg"),
        ] {
            let id = j.record(&helpers::argv(&["kubectl", "logs", "web"]), "you", mode, false);
            assert_eq!(j.entries[id as usize - 1].kind_label(), label);
        }
        j.record(&helpers::argv(&["kubectl", "delete", "pod", "web"]), "you", RunMode::Capture, false);
        assert_eq!(j.entries.last().unwrap().kind_label(), "CHANGE");
    }

    #[test]
    fn filters_selects_and_renders() {
        let mut j = journal();
        let get = helpers::argv(&["kubectl", "get", "pods"]);
        let first = j.record(&get, "watch", RunMode::Capture, true);
        j.finish(first, true, "NAME");
        let again = j.record(&get, "watch", RunMode::Capture, true);
        j.finish(again, true, "NAME");
        let delete = j.record(&helpers::argv(&["kubectl", "delete", "pod", "web"]), "Resources ▸ delete", RunMode::Capture, false);
        j.finish(delete, false, "forbidden");
        j.record(&helpers::argv(&["kubectl", "logs", "-f", "web"]), "Resources ▸ logs", RunMode::Stream, false);

        let theme = Theme::default();
        let draw = |j: &mut Journal| {
            let mut terminal = ratatui::Terminal::new(ratatui::backend::TestBackend::new(140, 14)).unwrap();
            terminal
                .draw(|frame| {
                    j.render(frame, Rect::new(0, 0, 140, 6), &theme);
                    j.render_strip(frame, Rect::new(0, 6, 140, 8), &theme);
                })
                .unwrap();
            terminal.backend().to_string()
        };
        let screen = draw(&mut j);
        assert!(screen.contains("×2") && screen.contains("forbidden") && screen.contains("not saved to disk"), "{screen}");
        assert_eq!(j.selected_command().as_deref(), Some("kubectl logs -f web"));

        j.step(-1);
        assert_eq!(j.selected_command().as_deref(), Some("kubectl delete pod web"));
        j.changes_only = true;
        j.hide_auto = true;
        j.filter = "web".into();
        j.clamp();
        let screen = draw(&mut j);
        assert!(screen.contains("changes only, auto hidden") && screen.contains("/web"), "{screen}");
        j.filter = "nothing matches".into();
        j.clamp();
        assert_eq!(j.selected_command(), None);
        j.step(1);

        j.dir = Some(std::path::PathBuf::from("logs"));
        assert!(draw(&mut j).contains("saved to logs"));
    }
}

/// A journal that keeps entries in memory only, until one with a directory replaces it.
impl Default for Journal {
    fn default() -> Self {
        Self::open(None)
    }
}
