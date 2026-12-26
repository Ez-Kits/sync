//! Generates the permissions of the plugin's commands.

fn main() {
    tauri_plugin::Builder::new(&["open", "exec", "close", "destroy"]).build();
}
