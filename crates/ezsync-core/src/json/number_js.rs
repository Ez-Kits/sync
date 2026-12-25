//! Numbers formatted and read by JavaScript's `String` and `Number`.

use alloc::string::String;
use wasm_bindgen::prelude::wasm_bindgen;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = String)]
    fn number_to_string(number: f64) -> String;
    #[wasm_bindgen(js_name = Number)]
    fn string_to_number(text: &str) -> f64;
}

/// `Number(text)`.
pub fn parse(text: &str) -> Option<f64> {
    Some(string_to_number(text))
}

/// `String(number)`.
pub fn write(number: f64, out: &mut String) {
    out.push_str(&number_to_string(number));
}
