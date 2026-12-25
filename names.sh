#!/usr/bin/env bash
# Update names/: the names of all covers that libretro-thumbnails has. The server uses
# them to find the cover of a game. Only names are downloaded, no pictures.
# Run it when a new game has no cover, then review and commit the lists.
set -euo pipefail
cd "$(dirname "$0")"

API=https://api.github.com/repos/libretro-thumbnails

list() {
    local tree
    tree=$(curl -fsS --retry 3 "$API/$1/git/trees/master" |
        python3 -c 'import json, sys; print(next(t["url"] for t in json.load(sys.stdin)["tree"] if t["path"] == "Named_Boxarts"))')
    curl -fsS --retry 3 "$tree" | python3 -c '
import json, sys
tree = json.load(sys.stdin)
assert not tree["truncated"]
# Mode 120000 is a link to another cover, which GitHub does not follow.
names = {f["path"][:-4] for f in tree["tree"] if f["mode"] == "100644" and f["path"].endswith(".png")}
print(*sorted(names), sep="\n")' >"names/$2.new"
    mv "names/$2.new" "names/$2"
    echo "names/$2: $(wc -l <"names/$2") covers"
}

list Sony_-_PlayStation ps1.txt
list Sony_-_PlayStation_Portable psp.txt
