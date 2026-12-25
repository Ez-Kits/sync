//! Primary keys and the record ids the outbox, revisions and skipped events are keyed by.

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

use crate::json;
use crate::value::{Map, Value};

/// A collection's primary key: one field, or several in order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PrimaryKey {
    /// A single field; its value is the key.
    Single(String),
    /// Several distinct fields; the key is an object of them.
    Composite(Vec<String>),
}

impl Default for PrimaryKey {
    fn default() -> PrimaryKey {
        PrimaryKey::Single("id".into())
    }
}

/// A key that does not fit its collection's primary key. `Display` gives the message the
/// TypeScript client throws as a `TypeError`.
#[derive(Clone, Debug, PartialEq)]
pub enum KeyError {
    /// A composite key with no fields or a repeated one.
    InvalidFields {
        /// The collection.
        collection: String,
        /// The fields as configured.
        fields: Vec<String>,
    },
    /// An object passed for a single-field key.
    ObjectForSingle {
        /// The collection.
        collection: String,
        /// The key field.
        field: String,
    },
    /// Something other than an object passed for a composite key.
    NotAnObject {
        /// The collection.
        collection: String,
        /// The key fields.
        fields: Vec<String>,
        /// `typeof` the value passed (`"undefined"` when missing).
        got: &'static str,
    },
    /// A key field whose value is neither a string nor a number.
    InvalidValue {
        /// The collection.
        collection: String,
        /// The key field.
        field: String,
        /// `typeof` the value (`"undefined"` when missing).
        got: &'static str,
    },
}

impl fmt::Display for KeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeyError::InvalidFields { collection, fields } => write!(
                f,
                "Collection \"{collection}\" needs distinct fields in its composite primary key, got {}.",
                fields_json(fields)
            ),
            KeyError::ObjectForSingle { collection, field } => write!(
                f,
                "Collection \"{collection}\" has a single primary field \"{field}\": pass its value, not an object."
            ),
            KeyError::NotAnObject { collection, fields, got } => write!(
                f,
                "Collection \"{collection}\" has a composite primary key {}: pass an object of its fields, got {got}.",
                fields_json(fields)
            ),
            KeyError::InvalidValue { collection, field, got } => write!(
                f,
                "Collection \"{collection}\" needs a string or number value in its primary field \"{field}\", got {got}."
            ),
        }
    }
}

fn fields_json(fields: &[String]) -> String {
    Value::Array(
        fields
            .iter()
            .map(|field| Value::from(field.as_str()))
            .collect(),
    )
    .to_json()
}

fn describe(value: Option<&Value>) -> &'static str {
    value.map_or("undefined", Value::type_name)
}

/// A collection's name with its primary key, which is all key handling needs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyConfig {
    /// The collection.
    pub collection: String,
    /// Its primary key.
    pub primary_key: PrimaryKey,
}

impl KeyConfig {
    /// A collection keyed by `primary_key`.
    pub fn new(collection: impl Into<String>, primary_key: PrimaryKey) -> KeyConfig {
        KeyConfig {
            collection: collection.into(),
            primary_key,
        }
    }

    /// The key fields in order. Fails for a composite key with no fields or a repeated one.
    pub fn fields(&self) -> Result<Vec<&str>, KeyError> {
        match &self.primary_key {
            PrimaryKey::Single(field) => Ok(alloc::vec![field.as_str()]),
            PrimaryKey::Composite(fields) => {
                let distinct = fields
                    .iter()
                    .enumerate()
                    .all(|(index, field)| !fields[..index].contains(field));
                if fields.is_empty() || !distinct {
                    return Err(KeyError::InvalidFields {
                        collection: self.collection.clone(),
                        fields: fields.clone(),
                    });
                }
                Ok(fields.iter().map(String::as_str).collect())
            }
        }
    }

    /// The primary key of a row: its key field's value, or an object of every key field it has.
    pub fn key_of(&self, row: &Map) -> Result<Option<Value>, KeyError> {
        let fields = self.fields()?;
        Ok(match self.primary_key {
            PrimaryKey::Single(_) => row.get(fields[0]).cloned(),
            PrimaryKey::Composite(_) => Some(Value::Object(
                fields
                    .iter()
                    .filter_map(|field| Some((*field, row.get(field)?.clone())))
                    .collect(),
            )),
        })
    }

    /// The `(field, value)` pairs a key matches a row by, for a `WHERE` clause. Refuses an
    /// object for a single field and anything but an object for a composite key. A missing
    /// field of a composite key is `None`.
    pub fn key_entries<'v>(
        &self,
        key: &'v Value,
    ) -> Result<Vec<(String, Option<&'v Value>)>, KeyError> {
        let fields = self.fields()?;
        let object = key.as_object();
        match (&self.primary_key, object) {
            (PrimaryKey::Single(field), None) => Ok(alloc::vec![(field.clone(), Some(key))]),
            (PrimaryKey::Single(field), Some(_)) => Err(KeyError::ObjectForSingle {
                collection: self.collection.clone(),
                field: field.clone(),
            }),
            (PrimaryKey::Composite(_), Some(map)) => Ok(fields
                .iter()
                .map(|field| (field.to_string(), map.get(field)))
                .collect()),
            (PrimaryKey::Composite(_), None) => Err(self.not_an_object(Some(key))),
        }
    }

    /// The string the outbox identifies a record by: `String(key)` for a single field, or a
    /// JSON array of the key values in field order for a composite key.
    pub fn record_id(&self, key: Option<&Value>) -> Result<String, KeyError> {
        let fields = self.fields()?;
        match &self.primary_key {
            PrimaryKey::Single(field) => self.key_value(field, key).map(|value| match value {
                Value::Number(number) => {
                    let mut out = String::new();
                    json::write_number(*number, &mut out);
                    out
                }
                other => other.as_str().unwrap_or_default().into(),
            }),
            PrimaryKey::Composite(_) => {
                let map = key
                    .and_then(Value::as_object)
                    .ok_or_else(|| self.not_an_object(key))?;
                let values = fields
                    .iter()
                    .map(|field| self.key_value(field, map.get(field)).cloned())
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(Value::Array(values).to_json())
            }
        }
    }

    /// The identity of a record across collections.
    pub fn record_key(&self, key: Option<&Value>) -> Result<RecordKey, KeyError> {
        Ok(RecordKey {
            collection: self.collection.clone(),
            record_id: self.record_id(key)?,
        })
    }

    fn key_value<'v>(&self, field: &str, value: Option<&'v Value>) -> Result<&'v Value, KeyError> {
        match value {
            Some(value @ (Value::String(_) | Value::Number(_))) => Ok(value),
            other => Err(KeyError::InvalidValue {
                collection: self.collection.clone(),
                field: field.into(),
                got: describe(other),
            }),
        }
    }

    fn not_an_object(&self, key: Option<&Value>) -> KeyError {
        let fields = match &self.primary_key {
            PrimaryKey::Composite(fields) => fields.clone(),
            PrimaryKey::Single(field) => alloc::vec![field.clone()],
        };
        KeyError::NotAnObject {
            collection: self.collection.clone(),
            fields,
            got: describe(key),
        }
    }
}

/// A record's identity: its collection and record id.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RecordKey {
    /// The collection.
    pub collection: String,
    /// The record id (see [`KeyConfig::record_id`]).
    pub record_id: String,
}

impl RecordKey {
    /// A record of `collection`.
    pub fn new(collection: impl Into<String>, record_id: impl Into<String>) -> RecordKey {
        RecordKey {
            collection: collection.into(),
            record_id: record_id.into(),
        }
    }

    /// The identity as one string, `collection\0recordId`, as the TypeScript client keys maps.
    pub fn to_key_string(&self) -> String {
        let mut out = String::with_capacity(self.collection.len() + 1 + self.record_id.len());
        out.push_str(&self.collection);
        out.push('\0');
        out.push_str(&self.record_id);
        out
    }
}

/// A single-field record id read back as a key: a number when the id is a number's canonical
/// text (`String(Number(id)) === id`), the string otherwise. Ids are stored as text.
pub fn coerce_record_id(record_id: &str) -> Value {
    if let Some(number) = json::parse_number(record_id) {
        let mut canonical = String::new();
        json::write_number(number, &mut canonical);
        if !number.is_nan() && canonical == record_id {
            return Value::Number(number);
        }
    }
    Value::from(record_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn single() -> KeyConfig {
        KeyConfig::new("todos", PrimaryKey::default())
    }

    fn composite() -> KeyConfig {
        KeyConfig::new(
            "members",
            PrimaryKey::Composite(vec!["org".into(), "user".into()]),
        )
    }

    fn row(entries: &[(&str, Value)]) -> Map {
        entries.iter().cloned().collect()
    }

    #[test]
    fn composite_keys_need_distinct_fields() {
        for fields in [vec![], vec!["a".into(), "a".into()]] {
            let config = KeyConfig::new("t", PrimaryKey::Composite(fields));
            let error = config.fields().unwrap_err();
            assert!(config.key_of(&Map::new()).is_err());
            assert!(config.key_entries(&Value::Null).is_err());
            assert!(config.record_id(None).is_err());
            assert!(error
                .to_string()
                .starts_with("Collection \"t\" needs distinct fields"));
        }
        let config = KeyConfig::new("t", PrimaryKey::Composite(vec!["a".into(), "a".into()]));
        assert_eq!(
            config.fields().unwrap_err().to_string(),
            "Collection \"t\" needs distinct fields in its composite primary key, got [\"a\",\"a\"]."
        );
        assert_eq!(composite().fields().unwrap(), ["org", "user"]);
    }

    #[test]
    fn keys_of_rows() {
        let todo = row(&[("id", 7.0.into()), ("title", "a".into())]);
        assert_eq!(single().key_of(&todo).unwrap(), Some(7.0.into()));
        assert_eq!(single().key_of(&Map::new()).unwrap(), None);
        let member = row(&[
            ("user", "u".into()),
            ("org", "o".into()),
            ("role", "admin".into()),
        ]);
        assert_eq!(
            composite().key_of(&member).unwrap(),
            Some(row(&[("org", "o".into()), ("user", "u".into())]).into())
        );
        assert_eq!(
            composite().key_of(&row(&[("org", "o".into())])).unwrap(),
            Some(row(&[("org", "o".into())]).into())
        );
    }

    #[test]
    fn key_entries_match_the_key_shape() {
        let id = Value::from(3.0);
        assert_eq!(
            single().key_entries(&id).unwrap(),
            [("id".into(), Some(&id))]
        );
        assert_eq!(
            single().key_entries(&Map::new().into()).unwrap_err().to_string(),
            "Collection \"todos\" has a single primary field \"id\": pass its value, not an object."
        );
        let key: Value = row(&[("org", "o".into())]).into();
        let org = Value::from("o");
        assert_eq!(
            composite().key_entries(&key).unwrap(),
            [("org".into(), Some(&org)), ("user".into(), None)]
        );
        assert_eq!(
            composite().key_entries(&"x".into()).unwrap_err().to_string(),
            "Collection \"members\" has a composite primary key [\"org\",\"user\"]: pass an object of its fields, got string."
        );
    }

    #[test]
    fn record_ids_match_the_typescript_client() {
        assert_eq!(single().record_id(Some(&7.0.into())).unwrap(), "7");
        assert_eq!(single().record_id(Some(&1.5.into())).unwrap(), "1.5");
        assert_eq!(single().record_id(Some(&"a".into())).unwrap(), "a");
        assert_eq!(
            single().record_id(Some(&Value::Null)).unwrap_err().to_string(),
            "Collection \"todos\" needs a string or number value in its primary field \"id\", got null."
        );
        assert_eq!(
            single().record_id(None).unwrap_err(),
            KeyError::InvalidValue {
                collection: "todos".into(),
                field: "id".into(),
                got: "undefined"
            }
        );
        let key: Value = row(&[("user", 2.0.into()), ("org", "o".into())]).into();
        assert_eq!(composite().record_id(Some(&key)).unwrap(), r#"["o",2]"#);
        assert_eq!(
            composite().record_id(Some(&row(&[("org", "o".into())]).into())).unwrap_err().to_string(),
            "Collection \"members\" needs a string or number value in its primary field \"user\", got undefined."
        );
        assert_eq!(
            composite().record_id(None).unwrap_err().to_string(),
            "Collection \"members\" has a composite primary key [\"org\",\"user\"]: pass an object of its fields, got undefined."
        );
        assert_eq!(
            composite().record_id(Some(&true.into())).unwrap_err().to_string(),
            "Collection \"members\" has a composite primary key [\"org\",\"user\"]: pass an object of its fields, got boolean."
        );
    }

    #[test]
    fn not_an_object_names_a_single_field_too() {
        // Only reachable through a config switched after validation; keeps the error total.
        assert_eq!(
            single().not_an_object(None),
            KeyError::NotAnObject {
                collection: "todos".into(),
                fields: vec!["id".into()],
                got: "undefined"
            }
        );
    }

    #[test]
    fn record_keys() {
        let key = single().record_key(Some(&7.0.into())).unwrap();
        assert_eq!(key, RecordKey::new("todos", "7"));
        assert_eq!(key.to_key_string(), "todos\u{0}7");
        assert!(single().record_key(None).is_err());
    }

    #[test]
    fn record_ids_coerce_back_like_the_typescript_client() {
        assert_eq!(coerce_record_id("7"), Value::from(7.0));
        assert_eq!(coerce_record_id("-1.5"), Value::from(-1.5));
        assert_eq!(coerce_record_id("Infinity"), Value::from(f64::INFINITY));
        for text in [
            "", "07", "1.0", "1e3", "NaN", "inf", "0x10", " 1", "abc", "-0",
        ] {
            assert_eq!(coerce_record_id(text), Value::from(text), "{text}");
        }
    }
}
