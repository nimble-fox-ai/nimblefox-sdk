#!/bin/sh
# Builds the Rust smoke game into build/. Needs cargo with the wasm32-unknown-unknown target and wasm-bindgen-cli
# 0.2.130 (cargo install wasm-bindgen-cli --version 0.2.100).
set -eu
cd "$(dirname "$0")"
cargo build --release --target wasm32-unknown-unknown
mkdir -p build
wasm-bindgen --target web --out-dir build target/wasm32-unknown-unknown/release/nimblefox_smoke.wasm
cp index.html ../../../packages/js/dist/nimblefox.global.js build/
