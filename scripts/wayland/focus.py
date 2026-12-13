"""Makes sure input reaches the shared window and not whatever happens to be in front of it."""
import json
from gi.repository import Gio, GLib

NAME = 'dev.remotecode.Windows'
PATH = '/dev/remotecode/Windows'


class WindowFocus:
    def __init__(self, connection):
        self.connection = connection
        self.window = None
        self.helped = False

    def call(self, name, path, interface, method, args=None, timeout=3000):
        return self.connection.call_sync(name, path, interface, method, args, None,
                                         Gio.DBusCallFlags.NO_AUTO_START, timeout, None).unpack()

    def windows(self):
        try:
            found = json.loads(self.call(NAME, PATH, NAME, 'List')[0])
            self.helped = True
            return found
        except (GLib.Error, ValueError):
            return []

    def candidates(self, size, exact=False):
        """Windows that could be the shared one: the picker never tells which was chosen."""
        found = self.windows()
        same = [window for window in found if any(
            abs(window['width'] * scale - size[0]) <= 2 and abs(window['height'] * scale - size[1]) <= 2
            for scale in (1, 1.25, 1.5, 1.75, 2, 2.5, 3))]
        return same if exact else same or found

    def confirm(self, size, expected):
        found = self.candidates(size, exact=True)
        if len(found) != 1 or found[0]['id'] != expected:
            raise RuntimeError('GNOME could not match the selected image to the detached AI chat window. Select that chat in the picker, or resize it if another window has the same size.')
        return found

    def locked(self):
        for name, path in (('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver'),
                           ('org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver')):
            try:
                return bool(self.call(name, path, name, 'GetActive')[0])
            except GLib.Error:
                continue
        return False

    def ensure(self):
        # Anything typed now would go to the password field of the lock screen.
        if self.locked():
            raise RuntimeError('Your computer is locked, so nothing was sent. Unlock it there to use this window. Shared terminals still work.')
        if self.window is None:
            return
        try:
            front = self.call(NAME, PATH, NAME, 'Activate', GLib.Variant('(t)', (self.window,)))[0]
        except GLib.Error:
            front = False
        if not front:
            raise RuntimeError('The shared window could not be brought to the front, so nothing was sent.')
