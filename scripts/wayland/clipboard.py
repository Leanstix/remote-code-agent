"""Literal text transfer through the clipboard permission of a remote desktop session."""
import os
import select
import time
from gi.repository import Gio, GLib

INTERFACE = 'org.freedesktop.portal.Clipboard'
SERVICE = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'


class PortalClipboard:
    def __init__(self, session):
        self.session = session
        self.available = False
        self.data = None
        self.loop = None
        self.completed = False
        self.error = None
        self.subscription = session.connection.signal_subscribe(
            SERVICE, INTERFACE, 'SelectionTransfer', PATH, None,
            Gio.DBusSignalFlags.NONE, self.transfer)

    def request(self):
        try:
            self.session.call(INTERFACE, 'RequestClipboard', '(oa{sv})', (self.session.path, {}))
        except GLib.Error:
            pass  # Older backends can still provide viewing, pointer input, and shortcuts.

    def started(self, result):
        self.available = bool(result.get('clipboard_enabled', False))

    def transfer(self, _connection, _sender, _path, _interface, _signal, parameters):
        path, mime, serial = parameters.unpack()
        if path != self.session.path:
            return
        success = False
        fd = -1
        try:
            if self.data is None or mime not in ('text/plain;charset=utf-8', 'text/plain'):
                raise RuntimeError('Unsupported clipboard transfer')
            result, descriptors = self.session.connection.call_with_unix_fd_list_sync(
                SERVICE, PATH, INTERFACE, 'SelectionWrite', GLib.Variant('(ou)', (path, serial)),
                None, Gio.DBusCallFlags.NONE, 5000, None, None)
            fd = descriptors.get(result.unpack()[0])
            os.set_blocking(fd, False)
            remaining = memoryview(self.data)
            deadline = time.monotonic() + 3
            while remaining:
                timeout = deadline - time.monotonic()
                if timeout <= 0 or not select.select([], [fd], [], timeout)[1]:
                    raise RuntimeError('The application did not consume clipboard text')
                try:
                    remaining = remaining[os.write(fd, remaining):]
                except BlockingIOError:
                    continue
            success = True
        except Exception as error:
            self.error = str(error)
        finally:
            if fd >= 0:
                os.close(fd)
            try:
                self.session.call(INTERFACE, 'SelectionWriteDone', '(oub)', (path, serial, success))
            except GLib.Error as error:
                self.error = str(error)
            self.completed = True
            if self.loop:
                self.loop.quit()

    def wait(self, milliseconds):
        """Waits for a program to ask for the text and returns whether one did."""
        if not self.completed:
            self.loop = GLib.MainLoop()
            timeout = GLib.timeout_add(milliseconds, lambda: (self.loop.quit(), False)[1])
            try:
                self.loop.run()
            finally:
                if GLib.MainContext.default().find_source_by_id(timeout):
                    GLib.source_remove(timeout)
                self.loop = None
        return self.completed

    def paste(self, text, shortcut):
        """Returns whether the application asked for the text. If not, it can no longer get it."""
        if not self.available:
            raise RuntimeError('This desktop portal did not grant clipboard permission for literal text input. Enable clipboard access or use a compatible portal backend.')
        self.data = text.encode('utf-8')
        self.completed, self.error = False, None
        claimed = False
        try:
            self.session.call(INTERFACE, 'SetSelection', '(oa{sv})', (self.session.path, {
                'mime_types': GLib.Variant('as', ['text/plain;charset=utf-8', 'text/plain']),
            }))
            # The desktop keeps a copy of everything copied and reads it at once.
            # That must not be mistaken for the application pasting.
            self.wait(300)
            self.completed, self.error = False, None
            shortcut()
            self.wait(2500)
            if self.error:
                raise RuntimeError(self.error)
            claimed = self.completed
            return claimed
        finally:
            if not claimed:
                self.data = None

    def close(self):
        self.available = False
        self.data = None
        self.error = 'Desktop sharing stopped'
        if self.loop:
            self.loop.quit()
        self.session.connection.signal_unsubscribe(self.subscription)
