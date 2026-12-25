//! JSON text for [`Value`], written exactly as JavaScript's `JSON.stringify` writes it, so ids
//! and stored data built here match the ones the TypeScript code built before.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::{self, Write};

use crate::value::{Map, Value};

/// Append `value` as `JSON.stringify` would write it. Non-finite numbers become `null`.
pub fn write(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) if number.is_finite() => write_number(*number, out),
        Value::Number(_) => out.push_str("null"),
        Value::String(text) => write_string(text, out),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (index, (field, item)) in map.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_string(field, out);
                out.push(':');
                write(item, out);
            }
            out.push('}');
        }
    }
}

/// Append `number` as JavaScript's `String(number)` writes it (ECMAScript `Number::toString`).
pub fn write_number(number: f64, out: &mut String) {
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

fn write_string(text: &str, out: &mut String) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Why JSON text could not be read, with the byte offset it stopped at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseError {
    /// Byte offset of the first character that could not be read.
    pub offset: usize,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid JSON at byte {}", self.offset)
    }
}

/// Parse JSON text. Lone surrogates in `\u` escapes become U+FFFD.
pub fn parse(text: &str) -> Result<Value, ParseError> {
    let mut parser = Parser {
        bytes: text.as_bytes(),
        text,
        at: 0,
    };
    let value = parser.value(0)?;
    parser.space();
    if parser.at < parser.bytes.len() {
        return Err(parser.error());
    }
    Ok(value)
}

/// Deeper nesting than this is refused rather than risk the stack.
const MAX_DEPTH: usize = 512;

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    at: usize,
}

impl Parser<'_> {
    fn error(&self) -> ParseError {
        ParseError { offset: self.at }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn eat(&mut self, byte: u8) -> Result<(), ParseError> {
        if self.peek() != Some(byte) {
            return Err(self.error());
        }
        self.at += 1;
        Ok(())
    }

    fn literal(&mut self, word: &str, value: Value) -> Result<Value, ParseError> {
        if !self.text[self.at..].starts_with(word) {
            return Err(self.error());
        }
        self.at += word.len();
        Ok(value)
    }

    fn value(&mut self, depth: usize) -> Result<Value, ParseError> {
        self.space();
        if depth > MAX_DEPTH {
            return Err(self.error());
        }
        match self.peek() {
            Some(b'n') => self.literal("null", Value::Null),
            Some(b't') => self.literal("true", Value::Bool(true)),
            Some(b'f') => self.literal("false", Value::Bool(false)),
            Some(b'"') => self.string().map(Value::String),
            Some(b'[') => self.array(depth),
            Some(b'{') => self.object(depth),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.error()),
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, ParseError> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if self.peek() == Some(b']') {
            self.at += 1;
            return Ok(Value::Array(items));
        }
        loop {
            items.push(self.value(depth + 1)?);
            self.space();
            if self.peek() == Some(b',') {
                self.at += 1;
                continue;
            }
            self.eat(b']')?;
            return Ok(Value::Array(items));
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, ParseError> {
        self.at += 1;
        let mut map = Map::new();
        self.space();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Ok(Value::Object(map));
        }
        loop {
            self.space();
            if self.peek() != Some(b'"') {
                return Err(self.error());
            }
            let field = self.string()?;
            self.space();
            self.eat(b':')?;
            let item = self.value(depth + 1)?;
            map.insert(field, item);
            self.space();
            if self.peek() == Some(b',') {
                self.at += 1;
                continue;
            }
            self.eat(b'}')?;
            return Ok(Value::Object(map));
        }
    }

    fn number(&mut self) -> Result<Value, ParseError> {
        let start = self.at;
        if self.peek() == Some(b'-') {
            self.at += 1;
        }
        match self.peek() {
            Some(b'0') => self.at += 1,
            Some(b'1'..=b'9') => self.digits(),
            _ => return Err(self.error()),
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            self.required_digits()?;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.at += 1;
            }
            self.required_digits()?;
        }
        // The grammar above only lets through text `f64` parses.
        let number = self.text[start..self.at].parse::<f64>().unwrap_or(f64::NAN);
        Ok(Value::Number(number))
    }

    fn digits(&mut self) {
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
    }

    fn required_digits(&mut self) -> Result<(), ParseError> {
        if !matches!(self.peek(), Some(b'0'..=b'9')) {
            return Err(self.error());
        }
        self.digits();
        Ok(())
    }

    fn string(&mut self) -> Result<String, ParseError> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let run = self.at;
            while matches!(self.peek(), Some(byte) if byte != b'"' && byte != b'\\' && byte >= 0x20)
            {
                self.at += 1;
            }
            out.push_str(&self.text[run..self.at]);
            match self.peek() {
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    self.escape(&mut out)?;
                }
                _ => return Err(self.error()),
            }
        }
    }

    fn escape(&mut self, out: &mut String) -> Result<(), ParseError> {
        let c = match self.peek() {
            Some(b'"') => '"',
            Some(b'\\') => '\\',
            Some(b'/') => '/',
            Some(b'b') => '\u{8}',
            Some(b'f') => '\u{c}',
            Some(b'n') => '\n',
            Some(b'r') => '\r',
            Some(b't') => '\t',
            Some(b'u') => {
                self.at += 1;
                let unit = self.hex4()?;
                out.push(self.code_point(unit));
                return Ok(());
            }
            _ => return Err(self.error()),
        };
        self.at += 1;
        out.push(c);
        Ok(())
    }

    /// The character of a `\u` escape, joining a surrogate pair written as two escapes.
    fn code_point(&mut self, unit: u32) -> char {
        if (0xd800..0xdc00).contains(&unit) && self.text[self.at..].starts_with("\\u") {
            let resume = self.at;
            self.at += 2;
            match self.hex4() {
                Ok(low) if (0xdc00..0xe000).contains(&low) => {
                    let joined = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                    return char::from_u32(joined).unwrap_or(char::REPLACEMENT_CHARACTER);
                }
                _ => self.at = resume,
            }
        }
        char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER)
    }

    fn hex4(&mut self) -> Result<u32, ParseError> {
        let digits = self
            .text
            .get(self.at..self.at + 4)
            .ok_or_else(|| self.error())?;
        let unit = u32::from_str_radix(digits, 16).map_err(|_| self.error())?;
        if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(self.error());
        }
        self.at += 4;
        Ok(unit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;
    use alloc::vec;

    fn number(value: f64) -> String {
        let mut out = String::new();
        write_number(value, &mut out);
        out
    }

    #[test]
    fn numbers_print_like_javascript() {
        let cases = [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (100.0, "100"),
            (0.1, "0.1"),
            (123.456, "123.456"),
            (0.000001, "0.000001"),
            (0.0000001, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (1e21, "1e+21"),
            (1.25e22, "1.25e+22"),
            (123456789012345680000.0, "123456789012345680000"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
            (9007199254740991.0, "9007199254740991"),
            (225413892452998.62, "225413892452998.62"),
            (1296824577937189.2, "1296824577937189.2"),
            // A power of two: the closest digits fall outside the narrower interval below a power of two.
            (7.120236347223045e-307, "7.120236347223045e-307"),
        ];
        for (value, expected) in cases {
            assert_eq!(number(value), expected, "{value:e}");
        }
    }

    #[test]
    fn values_stringify_like_json_stringify() {
        let map: Map = [
            ("s", Value::from("a\"b\\c\u{8}\u{c}\n\r\t\u{1}é")),
            ("n", Value::Number(f64::NAN)),
            ("b", false.into()),
            ("t", true.into()),
            ("z", Value::Null),
            ("a", Value::Array(vec![1.0.into(), 2.0.into()])),
            ("o", Map::new().into()),
        ]
        .into_iter()
        .collect();
        assert_eq!(
            Value::Object(map).to_json(),
            r#"{"s":"a\"b\\c\b\f\n\r\t\u0001é","n":null,"b":false,"t":true,"z":null,"a":[1,2],"o":{}}"#
        );
    }

    #[test]
    fn parses_every_kind() {
        let text = r#" { "a" : [ 1 , -2.5e3 , 0 , 1E-2 , 3e+1 ] , "b" : { } , "c" : [ ] ,
            "d" : null , "e" : true , "f" : false , "g" : "x\"\\\/\b\f\n\r\tz" } "#;
        let value = parse(text).unwrap();
        assert_eq!(
            value.to_json(),
            r#"{"a":[1,-2500,0,0.01,30],"b":{},"c":[],"d":null,"e":true,"f":false,"g":"x\"\\/\b\f\n\r\tz"}"#
        );
    }

    #[test]
    fn parses_unicode_escapes() {
        let text = r#""\u00e9\ud83d\ude00\ud800x\udc00\ud800\u0041\uD83D\uDE00""#;
        assert_eq!(
            parse(text).unwrap(),
            Value::from("é😀\u{fffd}x\u{fffd}\u{fffd}A😀")
        );
        // A high surrogate followed by a broken escape is reported at that escape.
        assert_eq!(parse(r#""\ud800\uzzzz""#), Err(ParseError { offset: 9 }));
    }

    #[test]
    fn rejects_invalid_text() {
        let cases = [
            ("", 0),
            ("nul", 0),
            ("tru", 0),
            ("x", 0),
            ("[1,", 3),
            ("[1 2]", 3),
            ("{1:2}", 1),
            ("{\"a\" 1}", 5),
            ("{\"a\":1,}", 7),
            ("{\"a\":1 \"b\"}", 7),
            ("-", 1),
            ("-a", 1),
            ("1.", 2),
            ("1e", 2),
            ("01", 1),
            ("\"abc", 4),
            ("\"\u{1}\"", 1),
            ("\"\\x\"", 2),
            ("\"\\u12\"", 3),
            ("\"\\u+123\"", 3),
            ("\"\\u12g4\"", 3),
            ("1 2", 2),
            ("{\"a", 3),
            ("{\"a\":x}", 5),
        ];
        for (text, offset) in cases {
            assert_eq!(parse(text), Err(ParseError { offset }), "{text}");
        }
        assert_eq!(
            ParseError { offset: 3 }.to_string(),
            "invalid JSON at byte 3"
        );
    }

    #[test]
    fn refuses_deep_nesting() {
        let deep = "[".repeat(MAX_DEPTH + 2);
        assert_eq!(
            parse(&deep),
            Err(ParseError {
                offset: MAX_DEPTH + 1
            })
        );
        let fine = "[".repeat(MAX_DEPTH) + &"]".repeat(MAX_DEPTH);
        assert!(parse(&fine).is_ok());
    }
}
