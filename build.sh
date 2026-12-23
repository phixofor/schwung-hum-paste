#!/bin/sh
# Builds dsp.so for Move (aarch64 Linux), tests everything, and packs hum-paste-module.tar.gz.
# Needs node, `pip install ziglang`, and Schwung's sources: ./build.sh path/to/schwung/src/
set -e
cd "$(dirname "$0")"
mkdir -p build
rm -f build/failed
ZIG="${PYTHON:-python3} -m ziglang cc -Wall -Wextra -Isrc"
$ZIG -target wasm32-wasi -mexec-model=reactor -O3 -ffast-math -msimd128 -fvisibility=hidden -Wl,--export-dynamic '-DMODULE="../src/hum_paste.c"' tests/sim.c -o build/sim.wasm
# in three parts at the same time
for i in 0 1 2; do node tests/test.mjs build/sim.wasm "$1" $i/3 > build/test$i.txt 2>&1 || touch build/failed & done; wait
cat build/test?.txt
[ ! -e build/failed ]
$ZIG -target aarch64-linux-gnu.2.17 -O3 -ffast-math -s -shared -fPIC -fvisibility=hidden src/hum_paste.c -o hum-paste/dsp.so
tar --owner=0 --group=0 -czf hum-paste-module.tar.gz hum-paste
