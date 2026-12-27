//! Generates the permissions of the plugin's commands.

const COMMANDS: &[&str] = &["open", "exec", "close", "destroy"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
