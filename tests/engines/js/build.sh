#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build
cp index.html ../../../packages/js/dist/nimblefox.global.js build/
