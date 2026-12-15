#!/bin/sh
# Builds the C smoke game with Emscripten into build/. Needs emcc (or Docker: emscripten/emsdk).
set -eu
cd "$(dirname "$0")"
mkdir -p build
cp ../../../packages/js/dist/nimblefox.global.js build/
emcc main.c -O2 -o build/index.html --shell-file shell.html '-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=$stringToNewUTF8'
