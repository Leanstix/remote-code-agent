import os
import uuid
from gi.repository import Gio, GLib
from clipboard import PortalClipboard

SERVICE = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
SCREENCAST = 'org.freedesktop.portal.ScreenCast'
REMOTE = 'org.freedesktop.portal.RemoteDesktop'


class PortalSession:
    def __init__(self, interactive):
        self.connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.interactive = interactive
        self.path = None
        self.fd = -1
        self.stream = None
        self.closed = False
        self.logical_size = (0, 0)
        self.origin = (0, 0)
        self.clipboard = None

    def call(self, interface, method, signature, args, path=PATH):
        return self.connection.call_sync(SERVICE, path, interface, method,
                                         GLib.Variant(signature, args), None,
                                         Gio.DBusCallFlags.NONE, 10000, None)

    def request(self, interface, method, signature, args, options):
        token = 'remote_code_' + uuid.uuid4().hex
        options = dict(options, handle_token=GLib.Variant('s', token))
        sender = self.connection.get_unique_name()[1:].replace('.', '_')
        path = PATH + '/request/' + sender + '/' + token
        loop = GLib.MainLoop()
        response = {}

        def received(_connection, _sender, _path, _interface, _signal, parameters):
            response['value'] = parameters.unpack()
            loop.quit()

        subscription = self.connection.signal_subscribe(
            SERVICE, 'org.freedesktop.portal.Request', 'Response', path,
            None, Gio.DBusSignalFlags.NONE, received)
        timeout = GLib.timeout_add_seconds(180, lambda: (loop.quit(), False)[1])
        try:
            self.call(interface, method, signature, (*args, options))
            if 'value' not in response:
                loop.run()
            if 'value' not in response:
                try:
                    self.call('org.freedesktop.portal.Request', 'Close', '()', (), path)
                except GLib.Error:
                    pass
                raise RuntimeError('The system window picker timed out')
            status, result = response['value']
            if status != 0:
                raise RuntimeError('Window sharing was cancelled or denied in the system picker')
            return result
        finally:
            self.connection.signal_unsubscribe(subscription)
            if GLib.MainContext.default().find_source_by_id(timeout):
                GLib.source_remove(timeout)

    def open(self):
        interface = REMOTE if self.interactive else SCREENCAST
        created = self.request(interface, 'CreateSession', '(a{sv})', (), {
            'session_handle_token': GLib.Variant('s', 'remote_code_' + uuid.uuid4().hex),
        })
        self.path = created['session_handle']
        if self.interactive:
            self.request(REMOTE, 'SelectDevices', '(oa{sv})', (self.path,), {
                'types': GLib.Variant('u', 3),
            })
        self.request(SCREENCAST, 'SelectSources', '(oa{sv})', (self.path,), {
            'types': GLib.Variant('u', 2),
            'multiple': GLib.Variant('b', False),
            'cursor_mode': GLib.Variant('u', 2),
        })
        if self.interactive:
            self.clipboard = PortalClipboard(self)
            self.clipboard.request()
        started = self.request(interface, 'Start', '(osa{sv})', (self.path, ''), {})
        if self.clipboard:
            self.clipboard.started(started)
        streams = started.get('streams', [])
        if len(streams) != 1 or streams[0][1].get('source_type', 2) != 2:
            raise RuntimeError('The portal must provide exactly one application window. This backend may not support interactive window sharing. Try view-only sharing or an X11 session.')
        if self.interactive and started.get('devices', 0) & 3 != 3:
            raise RuntimeError('Clicks and typing were not allowed. Share again and turn on "Allow Remote Interaction" in the picker, or share the window for viewing only')
        self.stream, properties = streams[0]
        self.logical_size = tuple(properties.get('size', (0, 0)))
        result, descriptors = self.connection.call_with_unix_fd_list_sync(
            SERVICE, PATH, SCREENCAST, 'OpenPipeWireRemote',
            GLib.Variant('(oa{sv})', (self.path, {})), None,
            Gio.DBusCallFlags.NONE, 10000, None, None)
        self.fd = descriptors.get(result.unpack()[0])
        if self.interactive:
            # Mutter creates a virtual keyboard on its first key press. Give
            # Wayland clients time to bind that keyboard before accepting input.
            self.notify('NotifyKeyboardKeysym', '(oa{sv}iu)', 0xffe1, 1)
            ready = GLib.MainLoop()
            try:
                GLib.timeout_add(150, lambda: (ready.quit(), False)[1])
                ready.run()
            finally:
                self.notify('NotifyKeyboardKeysym', '(oa{sv}iu)', 0xffe1, 0)
        return self.fd, self.stream

    def notify(self, method, signature, *args, options=None):
        if self.closed or not self.interactive:
            raise RuntimeError('The system sharing session is closed or view only')
        self.call(REMOTE, method, signature, (self.path, options or {}, *args))

    def close(self):
        if self.closed:
            return
        self.closed = True
        if self.clipboard:
            self.clipboard.close()
        if self.path:
            try:
                self.call('org.freedesktop.portal.Session', 'Close', '()', (), self.path)
            except GLib.Error:
                pass
        if self.fd >= 0:
            os.close(self.fd)
            self.fd = -1
