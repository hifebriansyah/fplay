#!/usr/bin/env bash
# Deploy fplay on mf-asus: pull the latest commit of main, build it here, restart.
#
#   ~/fplay/deploy.sh            stop if a disc or save is being transferred
#   ~/fplay/deploy.sh --force    deploy anyway (transfers may be cut off)
#
# From the Mac, after pushing to main:
#   ssh mf@mf-asus.local '~/fplay/deploy.sh'
set -euo pipefail

URL=${FPLAY_URL:-http://127.0.0.1:3003}
BIN=$HOME/.local/bin/fplay
UNITS=$HOME/.config/systemd/user
export PATH="$HOME/.cargo/bin:$PATH"

say() { printf '==> %s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# A transfer keeps a file in roms/ or saves/ open.
check_transfers() {
    [[ $FORCE == --force ]] && return
    local pid busy
    pid=$(systemctl --user show fplay.service -p MainPID --value)
    (( ${pid:-0} > 0 )) || return 0
    busy=$(find "/proc/$pid/fd" \( -lname '*/fplay/roms/*' -o -lname '*/fplay/saves/*' \) | wc -l)
    (( busy == 0 )) || die "$busy file(s) being transferred. Wait, or use --force."
}

answers() {
    for _ in {1..10}; do
        curl -fsS -m 3 -o /dev/null "$URL/api/games" 2>/dev/null && return
        sleep 1
    done
    return 1
}

pull() {
    [[ $(uname) == Linux ]] || die "run this on mf-asus, not here"
    # The server downloads covers to art/, so new files there are normal.
    local changes
    changes=$(git status --short -- . ':!art')
    [[ -z $changes ]] || die "~/fplay has local changes: $changes"
    check_transfers
    say "Pulling the latest commit of main"
    git fetch --quiet --depth 1 origin main
    git reset --quiet --hard FETCH_HEAD
    git log -1 --format='    %h %s'
}

build() {
    say "Checking the EmulatorJS files"
    ./vendor.sh
    say "Testing"
    cargo test --release --locked --quiet
    say "Building"
    cargo build --release --locked --quiet
}

install_and_restart() {
    check_transfers # one may have started during the build
    say "Restarting fplay"
    mkdir -p "$UNITS" "$(dirname "$BIN")"
    cp fplay.service fplay.socket "$UNITS/"
    systemctl --user daemon-reload
    systemctl --user enable --quiet fplay.socket
    [[ -f $BIN ]] && cp -p "$BIN" "$BIN.prev"
    # Rename into place: a running binary cannot be overwritten.
    install -m 755 target/release/fplay "$BIN.new"
    mv -f "$BIN.new" "$BIN"
    systemctl --user stop fplay.service
    systemctl --user restart fplay.socket
    if answers; then
        say "Deployed. fplay is answering at $URL"
        return
    fi
    journalctl --user -u fplay -n 20 --no-pager >&2
    [[ -f $BIN.prev ]] || die "fplay did not come back"
    mv -f "$BIN.prev" "$BIN"
    systemctl --user stop fplay.service
    systemctl --user restart fplay.socket
    die "fplay did not come back, so the previous binary was restored"
}

cd "$(dirname "$(readlink -f "$0")")"
FORCE=${1:-}
[[ -z $FORCE || $FORCE == --force ]] || die "unknown option $FORCE"
# After pulling, start again so the newest version of this script does the rest.
if [[ -z ${FPLAY_PULLED:-} ]]; then
    pull
    FPLAY_PULLED=1 exec ./deploy.sh "$@"
fi
build
install_and_restart
