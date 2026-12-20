#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -f lib/postgresql.jar ]; then python3 scripts/dependency.py; fi
mkdir -p build/classes
javac --release 21 -cp lib/postgresql.jar -d build/classes src/main/java/lab/*.java
