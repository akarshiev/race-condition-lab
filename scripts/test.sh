#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
sh scripts/build.sh
javac --release 21 -cp 'build/classes:lib/postgresql.jar' -d build/classes src/test/java/lab/*.java
java -cp 'build/classes:lib/postgresql.jar' lab.LabTest
