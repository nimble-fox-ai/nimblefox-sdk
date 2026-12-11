// The Rust recipe of docs/engines.md, as a game: submit a score, read the rank, submit it again, send the ready signal.
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = NimbleFoxBridge)]
    fn request(id: u32, target: &str, method: &str, args_json: &str);
    #[wasm_bindgen(js_namespace = NimbleFoxBridge)]
    fn poll() -> String;
}

#[wasm_bindgen(start)]
fn start() {
    request(1, "leaderboards", "submit", r#"["best", 4200]"#);
}

/// Called each frame by the page's requestAnimationFrame loop.
#[wasm_bindgen]
pub fn frame() {
    loop {
        let json = poll();
        if json.is_empty() {
            break;
        }
        // A real game uses serde_json; the smoke test only needs the id, ok and the rank.
        if !json.contains(r#""ok":true"#) {
            continue;
        }
        if json.starts_with(r#"{"id":1,"#) {
            let rank: i64 = json
                .split(r#""rank":"#)
                .nth(1)
                .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
                .and_then(|s| s.parse().ok())
                .unwrap_or(-1);
            request(2, "leaderboards", "submit", &format!(r#"["echo", {rank}]"#));
        } else if json.starts_with(r#"{"id":2,"#) {
            request(3, "", "loaded", "[]");
        }
    }
}
