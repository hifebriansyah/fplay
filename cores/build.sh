#!/usr/bin/env bash
# Build cores/pcsx_rearmed-wide.data: EmulatorJS's PS1 core with widescreen.patch.
#
#   cores/build.sh <empty work folder>     needs about 4 GB and some minutes
#
# The commits are the ones EmulatorJS 4.2.3 was built from, as close as its files
# tell. Needs git, make, Python 3.10 or newer (set EMSDK_PYTHON if `python3` is
# older) and bsdtar with 7-Zip support, as on macOS.
set -euo pipefail

CORE=588e1338f85a5867e46245f861e3d5958e7a4592      # EmulatorJS/pcsx_rearmed
FRONTEND=31ccb892522a7b0e914dc71731f0834c6495a218  # EmulatorJS/RetroArch
EMSDK_VERSION=3.1.74

here=$(cd "$(dirname "$0")" && pwd)
work=${1:?usage: cores/build.sh <empty work folder>}
mkdir -p "$work" && cd "$work" && work=$PWD
jobs=$(getconf _NPROCESSORS_ONLN)

get() { # <folder> <repository> <commit>
    [[ -d $1/.git ]] && return
    git init -q "$1"
    git -C "$1" fetch -q --depth 1 "$2" "$3"
    git -C "$1" checkout -q FETCH_HEAD
}

if [[ ! -d emsdk ]]; then
    git clone -q --depth 1 https://github.com/emscripten-core/emsdk.git
    emsdk/emsdk install $EMSDK_VERSION
    emsdk/emsdk activate $EMSDK_VERSION
fi
set +u; source emsdk/emsdk_env.sh; set -u

get core https://github.com/EmulatorJS/pcsx_rearmed.git $CORE
git -C core submodule update -q --init --depth 1
git -C core checkout -q -f . && git -C core clean -fdxq
git -C core apply "$here/widescreen.patch"
embuilder build zlib
emmake make -C core -j"$jobs" -f Makefile.libretro platform=emscripten

get frontend https://github.com/EmulatorJS/RetroArch.git $FRONTEND
git -C frontend clean -fdxq
cp core/pcsx_rearmed_libretro_emscripten.bc frontend/libretro_emscripten.a
cp core/pcsx_rearmed_libretro_emscripten.bc frontend/libretro_emscripten.bc
# The settings of emulatorjs/build-emulatorjs.sh for this core.
emmake make -C frontend -j"$jobs" -f Makefile.emulatorjs HAVE_7ZIP=1 HAVE_CHD=0 \
    HAVE_THREADS=0 PTHREAD_POOL_SIZE=0 ASYNC=1 HAVE_OPENGLES3=1 STACK_SIZE=4194304 \
    INITIAL_HEAP=536870912 TARGET=pcsx_rearmed_libretro.js

# The other files in the package come from EmulatorJS's own.
rm -rf pack && mkdir pack && cd pack
bsdtar -xf "$here/../vendor/4.2.3/cores/pcsx_rearmed-wasm.data" build.json core.json license.txt
cp ../frontend/pcsx_rearmed_libretro.{js,wasm} .
bsdtar --format 7zip --options compression-level=9 -cf "$here/pcsx_rearmed-wide.data" \
    pcsx_rearmed_libretro.js pcsx_rearmed_libretro.wasm build.json core.json license.txt
ls -l "$here/pcsx_rearmed-wide.data"
