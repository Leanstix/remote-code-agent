#!/usr/bin/env bash
set -euo pipefail
export XDG_RUNTIME_DIR="$(mktemp -d)"
chmod 700 "$XDG_RUNTIME_DIR"
export XDG_CONFIG_HOME="$XDG_RUNTIME_DIR/config"
export XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=remote-code-test
if [[ "${REMOTE_CODE_TEST_DESKTOP:-kde}" == gnome ]]; then
  export XDG_CURRENT_DESKTOP=GNOME
  export XDG_DATA_HOME="$XDG_RUNTIME_DIR/data"
else
  export XDG_CURRENT_DESKTOP=KDE
fi
export QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 QT_ACCESSIBILITY=1 GDK_BACKEND=wayland
export KWIN_COMPOSE=O2 KWIN_DRM_NO_AMS=1 LIBGL_ALWAYS_SOFTWARE=1 QT_QUICK_BACKEND=software
mkdir -p test-results
export REMOTE_CODE_TEST_RESULTS="$PWD/test-results"
pids=()
cleanup() {
  result=$?
  kill "${pids[@]}" 2>/dev/null || true
  fusermount3 -uz "$XDG_RUNTIME_DIR/doc" 2>/dev/null || true
  fusermount3 -uz "$XDG_RUNTIME_DIR/gvfs" 2>/dev/null || true
  rm -rf "$XDG_RUNTIME_DIR" || true
  exit "$result"
}
trap cleanup EXIT
dbus-update-activation-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE XDG_RUNTIME_DIR XDG_CONFIG_HOME QT_LINUX_ACCESSIBILITY_ALWAYS_ON QT_ACCESSIBILITY GDK_BACKEND
pipewire >test-results/pipewire.log 2>&1 & pids+=($!)
for attempt in {1..100}; do
  [[ -S "$XDG_RUNTIME_DIR/pipewire-0" ]] && break
  sleep .1
done
[[ -S "$XDG_RUNTIME_DIR/pipewire-0" ]] || { echo "The isolated PipeWire socket did not start" >&2; exit 1; }
wireplumber >test-results/wireplumber.log 2>&1 & pids+=($!)
if [[ "$XDG_CURRENT_DESKTOP" == GNOME ]]; then
  extension_dir="$XDG_DATA_HOME/gnome-shell/extensions/remote-code-picker-test@local"
  mkdir -p "$extension_dir"
  cp test/wayland/gnome-picker/* "$extension_dir/"
  mkdir -p "$XDG_DATA_HOME/gnome-shell/extensions/remote-code@remotecode.dev"
  cp scripts/gnome/* "$XDG_DATA_HOME/gnome-shell/extensions/remote-code@remotecode.dev/"
  gsettings set org.gnome.desktop.interface enable-animations false
  gsettings set org.gnome.desktop.interface enable-hot-corners false
  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.shell enabled-extensions "['remote-code-picker-test@local', 'remote-code@remotecode.dev']"
  gnome-shell --wayland --headless --virtual-monitor 1280x1000 --wayland-display "$WAYLAND_DISPLAY" >test-results/compositor.log 2>&1 & pids+=($!)
else
  kwin_wayland --virtual --socket "$WAYLAND_DISPLAY" --width 1280 --height 1000 --no-lockscreen >test-results/compositor.log 2>&1 & pids+=($!)
fi
for attempt in {1..100}; do [[ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]] && break; sleep .1; done
if [[ "$XDG_CURRENT_DESKTOP" == GNOME ]]; then
  gdbus wait --session --timeout 30 org.remote_code.TestPicker
  gdbus wait --session --timeout 30 dev.remotecode.Windows
fi
if [[ "$XDG_CURRENT_DESKTOP" == KDE ]]; then
  backend="$(dpkg -L xdg-desktop-portal-kde | sed -n '/\/xdg-desktop-portal-kde$/p' | head -1)"
else
  backend="$(dpkg -L xdg-desktop-portal-gnome | sed -n '/\/xdg-desktop-portal-gnome$/p' | head -1)"
fi
if [[ "$XDG_CURRENT_DESKTOP" == GNOME ]]; then
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.StartServiceByName org.freedesktop.impl.portal.desktop.gnome 0 >test-results/backend.log
else
  "$backend" >test-results/backend.log 2>&1 & pids+=($!)
fi
/usr/libexec/xdg-desktop-portal >test-results/portal.log 2>&1 & pids+=($!)
/usr/bin/python3 test/wayland/picker.py >test-results/picker.log 2>&1 & pids+=($!)
timeout 150s env REMOTE_CODE_WAYLAND_TESTS=1 node --test test/wayland/native.test.mjs
