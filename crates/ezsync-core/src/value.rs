//! Rows and event data as the engine sees them: JSON values with JavaScript's number semantics.
//!
//! The engine keeps its own value type rather than `serde_json`'s so that the WebAssembly build
//! stays small, objects keep their insertion order (as JavaScript objects do), and equality
//! follows `Object.is` for numbers.

use alloc::string::String;
use alloc::vec::Vec;

use crate::json;

/// A JSON value. Numbers are `f64`, as in JavaScript.
#[derive(Clone, Debug, Default)]
pub enum Value {
    /// `null`.
    #[default]
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// A number, compared with `Object.is` (so `NaN` equals itself and `0` differs from `-0`).
    Number(f64),
    /// A string.
    String(String),
    /// An array.
    Array(Vec<Value>),
    /// An object, in insertion order.
    Object(Map),
}

impl Value {
    /// The object's map, if this is an object.
    pub fn as_object(&self) -> Option<&Map> {
        match self {
            Value::Object(map) => Some(map),
            _ => None,
        }
    }

    /// The string, if this is a string.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::String(text) => Some(text),
            _ => None,
        }
    }

    /// The number, if this is a number.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Value::Number(number) => Some(*number),
            _ => None,
        }
    }

    /// A field of an object; `None` for a missing field or a value that is not an object.
    pub fn get(&self, field: &str) -> Option<&Value> {
        self.as_object().and_then(|map| map.get(field))
    }

    /// JavaScript's `typeof` of the value, for error messages.
    pub fn type_name(&self) -> &'static str {
        match self {
            Value::Null => "null",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "string",
            Value::Array(_) | Value::Object(_) => "object",
        }
    }

    /// The value as `JSON.stringify` writes it.
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        json::write(self, &mut out);
        out
    }

    /// Parse JSON text.
    pub fn from_json(text: &str) -> Result<Value, json::ParseError> {
        json::parse(text)
    }
}

impl PartialEq for Value {
    /// Deep equality: numbers by `Object.is`, arrays in order, objects by their set of fields
    /// whatever their order.
    fn eq(&self, other: &Value) -> bool {
        match (self, other) {
            (Value::Null, Value::Null) => true,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Number(a), Value::Number(b)) => same_number(*a, *b),
            (Value::String(a), Value::String(b)) => a == b,
            (Value::Array(a), Value::Array(b)) => a == b,
            (Value::Object(a), Value::Object(b)) => a == b,
            _ => false,
        }
    }
}

/// `Object.is` for numbers.
fn same_number(a: f64, b: f64) -> bool {
    if a.is_nan() {
        return b.is_nan();
    }
    a.to_bits() == b.to_bits()
}

impl From<&str> for Value {
    fn from(text: &str) -> Value {
        Value::String(text.into())
    }
}

impl From<String> for Value {
    fn from(text: String) -> Value {
        Value::String(text)
    }
}

impl From<f64> for Value {
    fn from(number: f64) -> Value {
        Value::Number(number)
    }
}

impl From<bool> for Value {
    fn from(flag: bool) -> Value {
        Value::Bool(flag)
    }
}

impl From<Map> for Value {
    fn from(map: Map) -> Value {
        Value::Object(map)
    }
}

/// An object's fields in insertion order. Setting an existing field keeps its place, as in
/// JavaScript.
#[derive(Clone, Debug, Default)]
pub struct Map(Vec<(String, Value)>);

impl Map {
    /// An empty object.
    pub fn new() -> Map {
        Map(Vec::new())
    }

    /// The value of `field`.
    pub fn get(&self, field: &str) -> Option<&Value> {
        self.0
            .iter()
            .find(|(key, _)| key == field)
            .map(|(_, value)| value)
    }

    /// Set `field`, in place when it exists, else at the end.
    pub fn insert(&mut self, field: impl Into<String>, value: Value) {
        let field = field.into();
        match self.0.iter_mut().find(|(key, _)| *key == field) {
            Some(entry) => entry.1 = value,
            None => self.0.push((field, value)),
        }
    }

    /// Remove `field`, returning its value.
    pub fn remove(&mut self, field: &str) -> Option<Value> {
        let index = self.0.iter().position(|(key, _)| key == field)?;
        Some(self.0.remove(index).1)
    }

    /// The fields in order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.0.iter().map(|(key, value)| (key.as_str(), value))
    }

    /// The number of fields.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Whether the object has no fields.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `{ ...self, ...other }`: `other`'s fields over these.
    pub fn spread(&self, other: &Map) -> Map {
        let mut merged = self.clone();
        for (field, value) in other.iter() {
            merged.insert(field, value.clone());
        }
        merged
    }
}

impl PartialEq for Map {
    fn eq(&self, other: &Map) -> bool {
        self.len() == other.len()
            && self
                .iter()
                .all(|(field, value)| other.get(field) == Some(value))
    }
}

impl<K: Into<String>> FromIterator<(K, Value)> for Map {
    fn from_iter<I: IntoIterator<Item = (K, Value)>>(entries: I) -> Map {
        let mut map = Map::new();
        for (field, value) in entries {
            map.insert(field, value);
        }
        map
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn object(entries: &[(&str, Value)]) -> Value {
        Value::Object(entries.iter().cloned().collect())
    }

    #[test]
    fn accessors_return_only_their_kind() {
        let row = object(&[("id", 1.0.into()), ("title", "a".into())]);
        assert_eq!(row.get("id").and_then(Value::as_f64), Some(1.0));
        assert_eq!(row.get("title").and_then(Value::as_str), Some("a"));
        assert_eq!(row.get("missing"), None);
        assert_eq!(Value::Null.get("id"), None);
        assert_eq!(Value::Null.as_str(), None);
        assert_eq!(Value::Null.as_f64(), None);
        assert_eq!(Value::default(), Value::Null);
    }

    #[test]
    fn type_names_follow_typeof() {
        let names: Vec<_> = [
            Value::Null,
            true.into(),
            1.0.into(),
            "a".into(),
            String::from("b").into(),
            Value::Array(vec![]),
            Map::new().into(),
        ]
        .iter()
        .map(Value::type_name)
        .collect();
        assert_eq!(
            names,
            ["null", "boolean", "number", "string", "string", "object", "object"]
        );
    }

    #[test]
    fn numbers_compare_like_object_is() {
        assert_eq!(Value::Number(f64::NAN), Value::Number(f64::NAN));
        assert_ne!(Value::Number(f64::NAN), Value::Number(1.0));
        assert_ne!(Value::Number(0.0), Value::Number(-0.0));
        assert_eq!(Value::Number(2.0), Value::Number(2.0));
    }

    #[test]
    fn deep_equality_ignores_field_order_but_not_kinds() {
        let a = object(&[("x", 1.0.into()), ("y", Value::Array(vec![true.into()]))]);
        let b = object(&[("y", Value::Array(vec![true.into()])), ("x", 1.0.into())]);
        assert_eq!(a, b);
        assert_ne!(a, object(&[("x", 1.0.into())]));
        assert_ne!(a, object(&[("x", 1.0.into()), ("z", Value::Null)]));
        assert_ne!(Value::Null, Value::Bool(false));
        assert_eq!(Value::Bool(true), Value::Bool(true));
        assert_eq!(Value::from("a"), Value::from("a"));
        assert_ne!(Value::Array(vec![]), Value::Array(vec![Value::Null]));
    }

    #[test]
    fn maps_keep_insertion_order_and_spread() {
        let mut map: Map = [("a", Value::from(1.0)), ("b", 2.0.into())]
            .into_iter()
            .collect();
        map.insert("a", 3.0.into());
        map.insert("c", 4.0.into());
        let fields: Vec<_> = map.iter().map(|(field, _)| field).collect();
        assert_eq!(fields, ["a", "b", "c"]);
        assert_eq!(map.remove("b"), Some(2.0.into()));
        assert_eq!(map.remove("b"), None);
        assert_eq!(map.len(), 2);
        assert!(!map.is_empty() && Map::new().is_empty());

        let over: Map = [("c", Value::Null), ("d", true.into())]
            .into_iter()
            .collect();
        let spread = map.spread(&over);
        assert_eq!(spread.to_owned_json(), r#"{"a":3,"c":null,"d":true}"#);
    }

    impl Map {
        fn to_owned_json(&self) -> String {
            Value::Object(self.clone()).to_json()
        }
    }

    #[test]
    fn json_round_trips_through_the_value() {
        let value = Value::from_json(r#"{"id":1,"tags":["a"]}"#).unwrap();
        assert_eq!(value.to_json(), r#"{"id":1,"tags":["a"]}"#);
        assert!(Value::from_json("{").is_err());
    }
}
