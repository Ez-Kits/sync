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

/// `Number(text)`. Whole numbers of up to 15 digits are read here, without a call into
/// JavaScript.
pub fn parse(text: &str) -> Option<f64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if !digits.is_empty()
        && digits.len() <= 15
        && digits.bytes().all(|b| b.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
    {
        let magnitude = digits
            .bytes()
            .fold(0u64, |n, b| n * 10 + u64::from(b - b'0')) as f64;
        return Some(if digits.len() < text.len() {
            -magnitude
        } else {
            magnitude
        });
    }
    Some(string_to_number(text))
}

/// `String(number)`. Whole numbers below 2^53 are written here, without a call into
/// JavaScript.
pub fn write(number: f64, out: &mut String) {
    if number.fract() == 0.0 && number.abs() < 9_007_199_254_740_992.0 {
        if number == 0.0 {
            return out.push('0');
        }
        let _ = core::fmt::Write::write_fmt(out, format_args!("{}", number as i64));
        return;
    }
    out.push_str(&number_to_string(number));
}
