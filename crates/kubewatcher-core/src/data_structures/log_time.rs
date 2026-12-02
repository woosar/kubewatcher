//! Seeing and filtering logs by time. Logs are fetched with `--timestamps`, so every line
//! starts with an RFC 3339 time (after the `[pod/x/container]` prefix of `--prefix`). The
//! time is shown in local time and a [`TimeFilter`] keeps only the lines of a time window.

use chrono::{DateTime, Duration, FixedOffset, Local, NaiveTime, TimeZone};

/// Where the timestamp sits in a log line and what it says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    /// Byte range of the timestamp token, including the space after it.
    pub start: usize,
    pub end: usize,
    pub at: DateTime<FixedOffset>,
}

/// Finds the timestamp at the start of `line`, or right after a `[...] ` prefix.
pub fn find_stamp(line: &str) -> Option<Stamp> {
    let start = match line.strip_prefix('[') {
        Some(rest) => rest.find("] ").map(|i| i + 3)?,
        None => 0,
    };
    let rest = &line[start..];
    let token_len = rest.find(' ').unwrap_or(rest.len());
    let token = &rest[..token_len];
    // Cheap check first: logs without timestamps are common and long.
    if token.len() < 20 || token.as_bytes().get(4) != Some(&b'-') || token.as_bytes().get(10) != Some(&b'T') {
        return None;
    }
    let at = DateTime::parse_from_rfc3339(token).ok()?;
    let end = (start + token_len + 1).min(line.len());
    Some(Stamp { start, end, at })
}

/// The line with its timestamp shortened to local `HH:MM:SS.mmm`, for display.
pub fn local_display(line: &str) -> String {
    match find_stamp(line) {
        Some(stamp) => {
            let local = stamp.at.with_timezone(&Local).format("%H:%M:%S%.3f");
            format!("{}{local}  {}", &line[..stamp.start], &line[stamp.end..])
        }
        None => line.to_string(),
    }
}

/// A time window over log lines; either end may be open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimeFilter {
    pub from: Option<DateTime<Local>>,
    pub to: Option<DateTime<Local>>,
    /// What was typed, shown back as the filter's name.
    pub label: String,
}

impl TimeFilter {
    /// Reads what the user typed, relative to `now`:
    /// `15m` / `2h` / `1d` (the last 15 minutes …), `14:05` (since 14:05 today),
    /// `14:05-14:30` (that window today), `2026-11-17 14:05` (since then).
    /// Empty input means no filter.
    pub fn parse(input: &str, now: DateTime<Local>) -> Result<Option<Self>, String> {
        let input = input.trim();
        if input.is_empty() {
            return Ok(None);
        }
        let label = input.to_string();
        if let Some(window) = relative(input) {
            return Ok(Some(Self { from: Some(now - window), to: None, label }));
        }
        let (from, to) = match input.split_once(" - ").or_else(|| input.split_once('-').filter(|(a, _)| a.contains(':') && !a.contains(' ')))
        {
            Some((a, b)) => (a.trim(), Some(b.trim())),
            None => (input, None),
        };
        let from = point(from, now).ok_or_else(|| format!("'{input}': use 15m, 2h, 14:05, 14:05-14:30 or 2026-11-17 14:05"))?;
        let to = match to {
            Some(t) => Some(point(t, now).ok_or_else(|| format!("'{t}' is not a time like 14:30"))?),
            None => None,
        };
        if to.is_some_and(|to| to < from) {
            return Err(format!("'{input}': the window ends before it starts"));
        }
        Ok(Some(Self { from: Some(from), to, label }))
    }

    pub fn contains(&self, at: DateTime<FixedOffset>) -> bool {
        self.from.is_none_or(|from| at >= from) && self.to.is_none_or(|to| at <= to)
    }

    /// Indices of the lines inside the window. Lines without a timestamp (stack traces,
    /// wrapped messages) go with the line before them.
    pub fn apply<S: AsRef<str>>(&self, lines: &[S]) -> Vec<usize> {
        let mut keep = false;
        lines
            .iter()
            .enumerate()
            .filter_map(|(i, line)| {
                if let Some(stamp) = find_stamp(line.as_ref()) {
                    keep = self.contains(stamp.at);
                }
                keep.then_some(i)
            })
            .collect()
    }
}

fn relative(input: &str) -> Option<Duration> {
    let (number, unit) = input.split_at(input.find(|c: char| !c.is_ascii_digit())?);
    let n: i64 = number.parse().ok()?;
    match unit.trim() {
        "s" => Some(Duration::seconds(n)),
        "m" | "min" => Some(Duration::minutes(n)),
        "h" => Some(Duration::hours(n)),
        "d" => Some(Duration::days(n)),
        _ => None,
    }
}

fn point(text: &str, now: DateTime<Local>) -> Option<DateTime<Local>> {
    let today = |time: NaiveTime| now.date_naive().and_time(time).and_local_timezone(Local).earliest();
    for format in ["%H:%M:%S", "%H:%M"] {
        if let Ok(time) = NaiveTime::parse_from_str(text, format) {
            return today(time);
        }
    }
    for format in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"] {
        if let Ok(at) = chrono::NaiveDateTime::parse_from_str(text, format) {
            return Local.from_local_datetime(&at).earliest();
        }
    }
    DateTime::parse_from_rfc3339(text).ok().map(|at| at.with_timezone(&Local))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Local> {
        Local.from_local_datetime(&chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()).unwrap()
    }

    #[test]
    fn finds_timestamps_with_and_without_the_pod_prefix() {
        let plain = find_stamp("2026-11-17T13:05:00.123456789Z GET /healthz").unwrap();
        assert_eq!(plain.start, 0);
        assert_eq!(&"2026-11-17T13:05:00.123456789Z GET /healthz"[plain.end..], "GET /healthz");
        let prefixed = "[pod/web-1/web] 2026-11-17T13:05:00Z GET /";
        let stamp = find_stamp(prefixed).unwrap();
        assert_eq!(&prefixed[..stamp.start], "[pod/web-1/web] ");
        assert!(find_stamp("GET / 200").is_none());
        assert!(find_stamp("[pod/web-1/web] no time here").is_none());
        assert!(local_display(prefixed).starts_with("[pod/web-1/web] "));
        assert!(local_display(prefixed).ends_with("  GET /"));
    }

    #[test]
    fn reads_relative_times_clock_times_and_windows() {
        let now = at("2026-11-17 14:40");
        let last = TimeFilter::parse("15m", now).unwrap().unwrap();
        assert_eq!(last.from, Some(at("2026-11-17 14:25")));
        assert_eq!(last.to, None);
        let since = TimeFilter::parse("14:05", now).unwrap().unwrap();
        assert_eq!(since.from, Some(at("2026-11-17 14:05")));
        let window = TimeFilter::parse("14:05-14:30", now).unwrap().unwrap();
        assert_eq!((window.from, window.to), (Some(at("2026-11-17 14:05")), Some(at("2026-11-17 14:30"))));
        let dated = TimeFilter::parse("2026-11-16 09:00 - 2026-11-16 10:00", now).unwrap().unwrap();
        assert_eq!(dated.to, Some(at("2026-11-16 10:00")));
        assert_eq!(TimeFilter::parse("  ", now), Ok(None));
        assert!(TimeFilter::parse("yesterday", now).is_err());
        assert!(TimeFilter::parse("14:30-14:05", now).unwrap_err().contains("ends before"));
    }

    #[test]
    fn keeps_lines_in_the_window_with_their_continuations() {
        let now = at("2026-11-17 14:40");
        let stamp = |hm: &str| at(&format!("2026-11-17 {hm}")).with_timezone(&chrono::Utc).to_rfc3339();
        let lines = vec![
            format!("{} early", stamp("14:00")),
            format!("{} panic: boom", stamp("14:10")),
            "  at main.go:12".to_string(),
            format!("{} late", stamp("14:35")),
        ];
        let filter = TimeFilter::parse("14:05-14:30", now).unwrap().unwrap();
        assert_eq!(filter.apply(&lines), [1, 2]);
    }
}
