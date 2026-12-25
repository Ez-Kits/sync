//! The built-in conflict policies of `@ez-kits/sync-client-conflict-resolution`, for native
//! apps. Each decides from the remote event and the local row; the caller supplies anything
//! app-specific (versions, field merges) as plain values or closures.

use crate::event::{Event, Op};
use crate::reconcile::Decision;
use crate::value::{Map, Value};

/// The side a policy picks when it has no better rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// Keep the local writes.
    Local,
    /// Take the remote event.
    Remote,
}

impl From<Side> for Decision {
    fn from(side: Side) -> Decision {
        match side {
            Side::Local => Decision::Local,
            Side::Remote => Decision::Remote,
        }
    }
}

/// Always keep the local writes.
pub fn local_wins() -> Decision {
    Decision::Local
}

/// Always take the remote event.
pub fn remote_wins() -> Decision {
    Decision::Remote
}

/// A record version for [`last_write_wins`]: a number (a timestamp for a date) or a string,
/// compared lexicographically.
#[derive(Clone, Debug, PartialEq)]
pub enum Version {
    /// A number; non-finite numbers count as missing.
    Number(f64),
    /// A string.
    Text(alloc::string::String),
}

/// Last write wins by caller-chosen versions. A missing version, or versions of different
/// kinds, decide `on_missing`; equal ones `on_tie`.
pub fn last_write_wins(
    local: Option<&Version>,
    remote: Option<&Version>,
    on_missing: Side,
    on_tie: Side,
) -> Decision {
    let (local, remote) = (finite(local), finite(remote));
    let side = match (local, remote) {
        (Some(Version::Number(local)), Some(Version::Number(remote))) => {
            pick(local.partial_cmp(remote), on_tie)
        }
        (Some(Version::Text(local)), Some(Version::Text(remote))) => {
            pick(Some(local.cmp(remote)), on_tie)
        }
        _ => on_missing,
    };
    side.into()
}

/// A version that can be compared: non-finite numbers count as missing.
fn finite(version: Option<&Version>) -> Option<&Version> {
    version.filter(|v| !matches!(v, Version::Number(n) if !n.is_finite()))
}

fn pick(order: Option<core::cmp::Ordering>, on_tie: Side) -> Side {
    match order {
        Some(core::cmp::Ordering::Greater) => Side::Local,
        Some(core::cmp::Ordering::Less) => Side::Remote,
        _ => on_tie,
    }
}

/// Merges one field from its local and remote values (`None` when missing).
pub type FieldMerge = dyn Fn(Option<&Value>, Option<&Value>) -> Value;

/// Remote data as the base with chosen fields merged, shallowly: `merges` gives each field's
/// merged value from the local and remote values. A remote delete decides `on_remote_delete`,
/// a missing local row `on_missing_local`; remote data that is not an object is taken.
pub fn merge_fields(
    remote: &Event,
    local: Option<&Value>,
    merges: &[(&str, &FieldMerge)],
    on_missing_local: Side,
    on_remote_delete: Side,
) -> Decision {
    let data = match &remote.op {
        Op::Delete(_) => return on_remote_delete.into(),
        Op::Create(data) | Op::Update(data) => data,
    };
    let Some(local) = local.and_then(Value::as_object) else {
        return on_missing_local.into();
    };
    let Some(remote) = data.as_object() else {
        return Decision::Remote;
    };
    let mut merged: Map = local.spread(remote);
    for (field, merge) in merges {
        merged.insert(*field, merge(local.get(field), remote.get(field)));
    }
    Decision::Merge(Value::Object(merged))
}

/// Delete-versus-update cases: a remote delete decides `on_remote_delete`, a remote write over
/// a missing local row `on_missing_local`; anything else takes the remote event.
pub fn delete_vs_update(
    remote: &Event,
    local: Option<&Value>,
    on_remote_delete: Side,
    on_missing_local: Side,
) -> Decision {
    if remote.op.is_delete() {
        return on_remote_delete.into();
    }
    if local.is_none() {
        return on_missing_local.into();
    }
    Decision::Remote
}

/// The app's own decision, or `fallback` when it has none yet.
pub fn manual(decision: Option<Decision>, fallback: Decision) -> Decision {
    decision.unwrap_or(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::String;

    fn row(entries: &[(&str, Value)]) -> Value {
        Value::Object(entries.iter().cloned().collect())
    }

    fn update(data: Value) -> Event {
        Event::new("todos", Op::Update(data))
    }

    #[test]
    fn fixed_policies() {
        assert_eq!(local_wins(), Decision::Local);
        assert_eq!(remote_wins(), Decision::Remote);
        assert_eq!(manual(None, Decision::Remote), Decision::Remote);
        assert_eq!(
            manual(Some(Decision::Local), Decision::Remote),
            Decision::Local
        );
    }

    #[test]
    fn last_write_wins_compares_versions() {
        use Side::*;
        let n = |v: f64| Version::Number(v);
        let t = |v: &str| Version::Text(String::from(v));
        let lww = |l: Option<&Version>, r: Option<&Version>| last_write_wins(l, r, Remote, Local);
        assert_eq!(lww(Some(&n(2.0)), Some(&n(1.0))), Decision::Local);
        assert_eq!(lww(Some(&n(1.0)), Some(&n(2.0))), Decision::Remote);
        assert_eq!(lww(Some(&n(1.0)), Some(&n(1.0))), Decision::Local);
        assert_eq!(lww(Some(&t("b")), Some(&t("a"))), Decision::Local);
        assert_eq!(lww(Some(&t("a")), Some(&t("b"))), Decision::Remote);
        assert_eq!(lww(Some(&t("a")), Some(&t("a"))), Decision::Local);
        assert_eq!(lww(None, Some(&n(1.0))), Decision::Remote);
        assert_eq!(lww(Some(&n(f64::NAN)), Some(&n(1.0))), Decision::Remote);
        assert_eq!(
            lww(Some(&n(1.0)), Some(&n(f64::INFINITY))),
            Decision::Remote
        );
        assert_eq!(lww(Some(&n(1.0)), Some(&t("1"))), Decision::Remote);
        assert_eq!(pick(None, Local), Local);
    }

    #[test]
    fn merge_fields_merges_shallowly_over_remote() {
        use Side::*;
        let longer = |l: Option<&Value>, r: Option<&Value>| {
            let len = |v: Option<&Value>| v.and_then(Value::as_str).map_or(0, str::len);
            if len(l) >= len(r) {
                l.cloned().unwrap_or_default()
            } else {
                r.cloned().unwrap_or_default()
            }
        };
        let merges: [(&str, &FieldMerge); 1] = [("title", &longer)];
        let local = row(&[
            ("id", 1.0.into()),
            ("title", "local title".into()),
            ("done", false.into()),
        ]);
        let remote = update(row(&[
            ("id", 1.0.into()),
            ("title", "remote".into()),
            ("done", true.into()),
        ]));
        assert_eq!(
            merge_fields(&remote, Some(&local), &merges, Remote, Local),
            Decision::Merge(row(&[
                ("id", 1.0.into()),
                ("title", "local title".into()),
                ("done", true.into())
            ]))
        );
        let created = Event::new("todos", Op::Create(row(&[("id", 1.0.into())])));
        assert_eq!(
            merge_fields(&created, Some(&local), &[], Remote, Local),
            Decision::Merge(row(&[
                ("id", 1.0.into()),
                ("title", "local title".into()),
                ("done", false.into())
            ]))
        );
        let deleted = Event::new("todos", Op::Delete(1.0.into()));
        assert_eq!(
            merge_fields(&deleted, Some(&local), &merges, Remote, Local),
            Decision::Local
        );
        assert_eq!(
            merge_fields(&remote, None, &merges, Remote, Local),
            Decision::Remote
        );
        assert_eq!(
            merge_fields(&remote, Some(&Value::Null), &merges, Local, Local),
            Decision::Local
        );
        assert_eq!(
            merge_fields(&update(Value::Null), Some(&local), &merges, Local, Local),
            Decision::Remote
        );
        assert_eq!(longer(None, Some(&"x".into())), Value::from("x"));
        assert_eq!(longer(None, None), Value::Null);
    }

    #[test]
    fn delete_vs_update_cases() {
        use Side::*;
        let deleted = Event::new("todos", Op::Delete(1.0.into()));
        let local = row(&[("id", 1.0.into())]);
        assert_eq!(
            delete_vs_update(&deleted, Some(&local), Local, Remote),
            Decision::Local
        );
        assert_eq!(
            delete_vs_update(&update(local.clone()), None, Remote, Local),
            Decision::Local
        );
        assert_eq!(
            delete_vs_update(&update(local.clone()), Some(&local), Local, Local),
            Decision::Remote
        );
    }
}
