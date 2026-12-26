// No console window next to the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        // Opens the database file for the page.
        .plugin(tauri_plugin_ezsync::init())
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
