#!/usr/bin/env bash
set -euo pipefail
export XDG_RUNTIME_DIR="$(mktemp -d)"
chmod 700 "$XDG_RUNTIME_DIR"
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=KDE WAYLAND_DISPLAY=remote-code-test
export QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 QT_ACCESSIBILITY=1
export KWIN_COMPOSE=Q KWIN_DRM_NO_AMS=1 LIBGL_ALWAYS_SOFTWARE=1
mkdir -p test-results
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true; rm -rf "$XDG_RUNTIME_DIR"' EXIT
kwin_wayland --virtual --socket "$WAYLAND_DISPLAY" --width 1280 --height 1000 --no-lockscreen >test-results/kwin.log 2>&1 & pids+=($!)
for attempt in {1..100}; do [[ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]] && break; sleep .1; done
pipewire >test-results/pipewire.log 2>&1 & pids+=($!)
wireplumber >test-results/wireplumber.log 2>&1 & pids+=($!)
dbus-update-activation-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE XDG_RUNTIME_DIR QT_LINUX_ACCESSIBILITY_ALWAYS_ON QT_ACCESSIBILITY
/usr/libexec/xdg-desktop-portal-kde >test-results/portal-kde.log 2>&1 & pids+=($!)
/usr/libexec/xdg-desktop-portal >test-results/portal.log 2>&1 & pids+=($!)
/usr/bin/python3 test/wayland/picker.py >test-results/picker.log 2>&1 & pids+=($!)
REMOTE_CODE_WAYLAND_TESTS=1 node --test test/wayland/native.test.mjs
