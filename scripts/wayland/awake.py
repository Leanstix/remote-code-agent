"""Keeps the desktop from locking itself after inactivity, as video players do while playing."""
from gi.repository import Gio, GLib

REASON = 'A shared window is being used from another device'
IDLE = 8
# GNOME's session manager, then the service KDE and most other desktops provide.
SERVICES = (
    ('org.gnome.SessionManager', '/org/gnome/SessionManager', 'Uninhibit',
     GLib.Variant('(susu)', ('remote-code', 0, REASON, IDLE))),
    ('org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver', 'UnInhibit',
     GLib.Variant('(ss)', ('remote-code', REASON))),
)


class KeepUnlocked:
    """The desktop also drops the request when this program ends, however that happens."""
    def __init__(self, connection):
        self.connection = connection
        self.release = None

    def call(self, name, path, method, args):
        return self.connection.call_sync(name, path, name, method, args, None,
                                         Gio.DBusCallFlags.NO_AUTO_START, 3000, None)

    def set(self, on):
        if not on:
            release, self.release = self.release, None
            if release:
                self.call(*release)
            return
        if self.release:
            return
        for name, path, undo, args in SERVICES:
            try:
                cookie = self.call(name, path, 'Inhibit', args).unpack()[0]
            except GLib.Error:
                continue
            self.release = (name, path, undo, GLib.Variant('(u)', (cookie,)))
            return
        raise RuntimeError('This desktop does not let applications keep it unlocked.')
