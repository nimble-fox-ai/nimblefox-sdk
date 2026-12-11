#!/bin/sh
# Exports the Godot smoke game for the web into build/. Needs Godot 4.3+ with its web export templates on PATH as
# `godot` (or Docker: barichello/godot-ci).
set -eu
cd "$(dirname "$0")"
rm -rf addons build && mkdir -p addons build
cp -r ../../../packages/godot/addons/nimblefox addons/
godot --headless --import >/dev/null 2>&1 || true
godot --headless --export-release Web build/index.html
