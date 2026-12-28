//! A bridge on standard input and output, one message a line, so that the tests of
//! `packages/client-react-native` run on the real engine without a phone:
//!
//! ```sh
//! cargo run -p ezsync-mobile --example bridge_stdio -- <folder for the databases>
//! ```

use std::io::{BufRead, Write};
use std::sync::Arc;

use ezsync_mobile::{Bridge, BridgeListener};

struct Output;

impl BridgeListener for Output {
    fn on_message(&self, message: String) {
        // The reader may be gone already, at the end of a test.
        let _ = writeln!(std::io::stdout(), "{message}");
    }
}

fn main() {
    let folder = std::env::args().nth(1).expect("a folder for the databases");
    let mut bridge = Bridge::new(folder.clone(), Arc::new(Output)).expect("a bridge");
    for line in std::io::stdin().lock().lines() {
        match line.expect("text").as_str() {
            // What happens when the app reloads its JavaScript.
            "reload" => {
                bridge.shutdown();
                bridge = Bridge::new(folder.clone(), Arc::new(Output)).expect("a bridge");
            }
            message => bridge.send(message.into()),
        }
    }
}
