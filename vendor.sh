#!/usr/bin/env bash
# Download the EmulatorJS files listed in vendor.sha256 into vendor/, so nothing
# is loaded from the internet while playing. Files already there are kept, and
# every file must match its checksum.
#
# To change the version: edit VERSION here and EJS in src/main.rs, run
# ./vendor.sh --update, then review and commit vendor.sha256.
set -euo pipefail
cd "$(dirname "$0")"

VERSION=4.2.3
BASE=https://cdn.emulatorjs.org/$VERSION/data
DIR=vendor/$VERSION
LIST=$PWD/vendor.sha256
if command -v sha256sum >/dev/null; then SHA=(sha256sum); else SHA=(shasum -a 256); fi

while read -r sum file; do
    if [[ -f $DIR/$file && ${1:-} != --update ]] &&
        [[ $("${SHA[@]}" "$DIR/$file") == "$sum "* ]]; then
        continue
    fi
    echo "    $file"
    mkdir -p "$(dirname "$DIR/$file")"
    curl -fsS --retry 3 -o "$DIR/$file.part" "$BASE/$file"
    if [[ ${1:-} != --update && $("${SHA[@]}" "$DIR/$file.part") != "$sum "* ]]; then
        rm -f "$DIR/$file.part"
        echo "Error: $file does not match its checksum" >&2
        exit 1
    fi
    mv "$DIR/$file.part" "$DIR/$file"
done <"$LIST"

if [[ ${1:-} == --update ]]; then
    files=$(awk '{print $2}' "$LIST")
    (cd "$DIR" && "${SHA[@]}" $files) >"$LIST.new"
    mv "$LIST.new" "$LIST"
fi
