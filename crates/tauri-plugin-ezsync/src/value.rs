//! SQLite values as JSON. What JSON has no form for travels as an object with one key, which
//! no plain SQLite value can be mistaken for: `{"blob": [bytes]}`, `{"int": "digits"}` and
//! `{"real": "Infinity"}`. `packages/client-storage-tauri/src/values.ts` is the other side.

use rusqlite::types::{Value as SqlValue, ValueRef};
use serde_json::{json, Value};

/// A parameter from the page, or `None` when SQLite has no type for it.
pub(crate) fn to_sql(value: &Value) -> Option<SqlValue> {
    Some(match value {
        Value::Null => SqlValue::Null,
        Value::Bool(value) => SqlValue::Integer((*value).into()),
        Value::Number(number) => match number.as_i64() {
            Some(integer) => SqlValue::Integer(integer),
            None => SqlValue::Real(number.as_f64()?),
        },
        Value::String(text) => SqlValue::Text(text.clone()),
        Value::Array(_) => return None,
        Value::Object(tagged) => {
            let (tag, value) = tagged.iter().next()?;
            match tag.as_str() {
                "blob" => SqlValue::Blob(
                    value
                        .as_array()?
                        .iter()
                        .map(|byte| byte.as_u64().and_then(|byte| byte.try_into().ok()))
                        .collect::<Option<_>>()?,
                ),
                "int" => SqlValue::Integer(value.as_str()?.parse().ok()?),
                "real" => SqlValue::Real(value.as_str()?.parse().ok()?),
                _ => return None,
            }
        }
    })
}

/// A cell of a result row.
pub(crate) fn from_sql(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(integer) => integer.into(),
        ValueRef::Real(real) if real.is_infinite() => {
            json!({ "real": if real > 0.0 { "Infinity" } else { "-Infinity" } })
        }
        ValueRef::Real(real) => real.into(),
        ValueRef::Text(text) => String::from_utf8_lossy(text).into(),
        ValueRef::Blob(bytes) => json!({ "blob": bytes }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_survive_the_round_trip() {
        for value in [
            json!(null),
            json!(1),
            json!(-9_007_199_254_740_993_i64),
            json!(1.5),
            json!("text"),
            json!({ "blob": [0, 255] }),
            json!({ "real": "Infinity" }),
            json!({ "real": "-Infinity" }),
        ] {
            let sql = to_sql(&value).unwrap();
            assert_eq!(from_sql(ValueRef::from(&sql)), value);
        }
    }

    #[test]
    fn page_values_become_sqlite_values() {
        assert_eq!(to_sql(&json!(true)), Some(SqlValue::Integer(1)));
        assert_eq!(
            to_sql(&json!({ "int": "9223372036854775807" })),
            Some(SqlValue::Integer(i64::MAX))
        );
        // Past an integer's range, as JavaScript numbers can be.
        assert_eq!(to_sql(&json!(1e19)), Some(SqlValue::Real(1e19)));
    }

    #[test]
    fn other_values_are_refused() {
        for value in [
            json!([1]),
            json!({}),
            json!({ "date": 1 }),
            json!({ "blob": [256] }),
            json!({ "int": "1.5" }),
        ] {
            assert_eq!(to_sql(&value), None, "{value}");
        }
    }
}
