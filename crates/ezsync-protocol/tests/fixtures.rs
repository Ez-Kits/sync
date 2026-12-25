//! Messages as the TypeScript Durable Object sends and accepts them, round-tripped through the
//! Rust types. Each must come back as the same JSON.

use ezsync_protocol::{ClientMessage, PushReply, ServerMessage};
use serde_json::{from_str, to_value, Value};

fn round_trip<T: serde::de::DeserializeOwned + serde::Serialize>(json: &str) -> T {
    let parsed: T = from_str(json).unwrap_or_else(|e| panic!("{json}: {e}"));
    assert_eq!(
        to_value(&parsed).unwrap(),
        from_str::<Value>(json).unwrap(),
        "{json}"
    );
    parsed
}

#[test]
fn push_replies() {
    let applied: PushReply = round_trip(r#"{"ok":true,"applied":[{"eventId":"e1","rev":2}]}"#);
    assert!(matches!(applied, PushReply::Applied(ref a) if a[0].rev == 2));
    let conflict: PushReply = round_trip(
        r#"{"ok":false,"reason":"conflict","records":[{"collection":"todos","id":"a","rev":3,"data":{"title":"x"},"deleted":false},{"collection":"todos","id":"b","rev":1,"deleted":true}]}"#,
    );
    assert!(matches!(conflict, PushReply::Conflict(ref r) if r.len() == 2));
    let rejected: PushReply =
        round_trip(r#"{"ok":false,"reason":"rejected","index":1,"code":"permission-denied"}"#);
    assert_eq!(
        rejected,
        PushReply::Rejected {
            index: 1,
            code: "permission-denied".into()
        }
    );
    let expired: PushReply = round_trip(r#"{"ok":false,"reason":"unauthenticated"}"#);
    assert_eq!(expired, PushReply::Unauthenticated);
    assert!(from_str::<PushReply>(r#"{"ok":false,"reason":"other"}"#).is_err());
    assert!(from_str::<PushReply>(r#"{"ok":false,"reason":"rejected"}"#).is_err());
}

#[test]
fn client_messages() {
    round_trip::<ClientMessage>(
        r#"{"type":"pull","checkpoints":{"todos":4,"tags":null},"limit":500,"count":true}"#,
    );
    round_trip::<ClientMessage>(r#"{"type":"pull","checkpoints":{}}"#);
    round_trip::<ClientMessage>(
        r#"{"type":"preview","collections":{"todos":{"column":"createdAt","direction":"desc"},"tags":null},"limit":20}"#,
    );
    round_trip::<ClientMessage>(r#"{"type":"auth","token":"t"}"#);
    round_trip::<ClientMessage>(
        r#"{"type":"push","requestId":"r1","clientId":"c1","events":[{"eventId":"e1","collection":"todos","type":"create","id":"1","data":{"title":"a"},"rev":1},{"eventId":"e2","collection":"todos","type":"delete","id":"2","rev":3,"deletedAt":1700000000000}]}"#,
    );
}

#[test]
fn server_messages() {
    round_trip::<ServerMessage>(
        r#"{"type":"changes","changes":[{"collection":"todos","id":"1","seq":7,"rev":2,"deleted":false,"data":{"title":"a"}},{"collection":"todos","id":"2","seq":8,"rev":4,"deleted":true}],"checkpoints":{"todos":8},"hasMore":false}"#,
    );
    round_trip::<ServerMessage>(r#"{"type":"caught-up"}"#);
    round_trip::<ServerMessage>(r#"{"type":"poke"}"#);
    round_trip::<ServerMessage>(r#"{"type":"count","collection":"todos","total":12}"#);
    round_trip::<ServerMessage>(
        r#"{"type":"push-result","requestId":"r1","reply":{"ok":true,"applied":[]}}"#,
    );
    round_trip::<ServerMessage>(r#"{"type":"preview","changes":[]}"#);
    round_trip::<ServerMessage>(r#"{"type":"unauthenticated"}"#);
    round_trip::<ServerMessage>(r#"{"type":"reset-required"}"#);
}
