//! Numbers formatted and read by Rust, exactly as JavaScript does.

use alloc::string::String;
use core::fmt::Write;

/// `text` as an `f64`, when Rust's float syntax takes it.
pub fn parse(text: &str) -> Option<f64> {
    text.parse::<f64>().ok()
}

/// Append `number` as JavaScript's `String(number)` writes it (ECMAScript `Number::toString`).
pub fn write(number: f64, out: &mut String) {
    if number.is_nan() {
        return out.push_str("NaN");
    }
    if number == 0.0 {
        return out.push('0');
    }
    if number < 0.0 {
        out.push('-');
    }
    let magnitude = if number < 0.0 { -number } else { number };
    if magnitude.is_infinite() {
        return out.push_str("Infinity");
    }
    // `{:e}` gives the shortest digits that round-trip. When two such are equally close to the
    // value, JavaScript takes the even one: the value rounded to that many digits, half to even.
    let mut scientific = String::new();
    let _ = write!(scientific, "{magnitude:e}");
    let precision = scientific.find('e').unwrap_or(0).saturating_sub(2);
    let mut rounded = String::new();
    let _ = write!(rounded, "{magnitude:.precision$e}");
    if rounded.parse::<f64>() == Ok(magnitude) {
        scientific = rounded;
    }
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().unwrap_or(0) + 1;
    if k <= n && n <= 21 {
        out.push_str(&digits);
        (k..n).for_each(|_| out.push('0'));
    } else if 0 < n && n <= 21 {
        let (whole, fraction) = digits.split_at(n as usize);
        out.push_str(whole);
        out.push('.');
        out.push_str(fraction);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        (n..0).for_each(|_| out.push('0'));
        out.push_str(&digits);
    } else {
        let (first, rest) = digits.split_at(1);
        out.push_str(first);
        if !rest.is_empty() {
            out.push('.');
            out.push_str(rest);
        }
        let _ = write!(
            out,
            "e{}{}",
            if n > 0 { '+' } else { '-' },
            (n - 1).unsigned_abs()
        );
    }
}
