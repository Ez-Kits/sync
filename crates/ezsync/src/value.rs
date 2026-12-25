//! Rows cross between the app (`serde_json`) and the core (its own JSON value).

use ezsync_core::{Map, Value};

/// A `serde_json` value as the core's value. Numbers become `f64`, as in JavaScript.
pub fn to_core(value: &serde_json::Value) -> Value {
    match value {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(flag) => Value::Bool(*flag),
        serde_json::Value::Number(number) => Value::Number(number.as_f64().unwrap_or(f64::NAN)),
        serde_json::Value::String(text) => Value::String(text.clone()),
        serde_json::Value::Array(items) => Value::Array(items.iter().map(to_core).collect()),
        serde_json::Value::Object(map) => Value::Object(
            map.iter()
                .map(|(field, value)| (field.as_str(), to_core(value)))
                .collect::<Map>(),
        ),
    }
}

/// The core's value as `serde_json`. A whole number within `i64` becomes an integer, so it
/// reads back into integer fields; a non-finite one becomes `null`, as `JSON.stringify` does.
pub fn from_core(value: &Value) -> serde_json::Value {
    match value {
        Value::Null => serde_json::Value::Null,
        Value::Bool(flag) => serde_json::Value::Bool(*flag),
        Value::Number(number) => number_value(*number),
        Value::String(text) => serde_json::Value::String(text.clone()),
        Value::Array(items) => serde_json::Value::Array(items.iter().map(from_core).collect()),
        Value::Object(map) => serde_json::Value::Object(
            map.iter()
                .map(|(field, value)| (field.to_owned(), from_core(value)))
                .collect(),
        ),
    }
}

fn number_value(number: f64) -> serde_json::Value {
    const LIMIT: f64 = 9_007_199_254_740_992.0;
    if number.fract() == 0.0
        && number.abs() < LIMIT
        && !(number == 0.0 && number.is_sign_negative())
    {
        return serde_json::Value::from(number as i64);
    }
    serde_json::Number::from_f64(number).map_or(serde_json::Value::Null, serde_json::Value::Number)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn round_trips() {
        let row = json!({"id": 1, "title": "a", "done": false, "tags": ["x"], "score": 1.5, "none": null});
        assert_eq!(from_core(&to_core(&row)), row);
    }

    #[test]
    fn numbers() {
        assert_eq!(from_core(&Value::Number(f64::NAN)), json!(null));
        assert_eq!(from_core(&Value::Number(-0.0)), json!(-0.0));
        assert_eq!(from_core(&Value::Number(1e300)), json!(1e300));
    }
}
