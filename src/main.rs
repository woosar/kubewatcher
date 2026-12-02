mod app;

pub use kubewatcher_core::{data_structures, helpers};

/// Terminal setup and teardown need a real tty, so `main` is left out of test builds.
#[cfg(not(test))]
fn main() -> std::io::Result<()> {
    let mut terminal = ratatui::init();
    let result = app::App::new().run(&mut terminal);
    ratatui::restore();
    result
}
