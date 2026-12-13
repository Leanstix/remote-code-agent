import json
import signal
import sys


def emit(message):
    print('REMOTE_CODE:' + json.dumps(message, separators=(',', ':')), flush=True)


try:
    from gi.repository import Gio, GLib
    from portal import PortalSession
    from input import PortalInput
    from capture import Capture
    from focus import WindowFocus
    from awake import KeepUnlocked
except (ImportError, ValueError) as error:
    emit({'type': 'error', 'error': 'Install python3-gi, GStreamer introspection, gstreamer1.0-pipewire, '
          'gstreamer1.0-plugins-good, and a ScreenCast/RemoteDesktop portal backend. ' + str(error)})
    sys.exit(1)

if '--list-windows' in sys.argv:
    locator = WindowFocus(Gio.bus_get_sync(Gio.BusType.SESSION, None))
    windows = locator.windows()
    if not locator.helped:
        sys.exit(1)
    print(json.dumps(windows))
    sys.exit()

expected_window = int(sys.argv[sys.argv.index('--focus-window') + 1]) if '--focus-window' in sys.argv else None
session = PortalSession('--interactive' in sys.argv)
capture = None
focus = None
awake = None
loop = GLib.MainLoop()


def stop(*_args):
    if capture:
        capture.close()
    session.close()
    loop.quit()
    return False


def failed(message):
    emit({'type': 'error', 'error': message})
    stop()


def input_ready(channel, condition):
    if condition & GLib.IO_HUP:
        return stop()
    line = channel.readline()
    if not line:
        return stop()
    message = json.loads(line)
    if 'choose' in message:
        focus.window = message['choose']
        return True
    try:
        if 'keepUnlocked' in message:
            if message['keepUnlocked'] and focus.locked():
                raise RuntimeError('Your computer is already locked. Unlock it there first.')
            awake.set(message['keepUnlocked'])
        else:
            focus.ensure()
            PortalInput(session).handle(message['input'])
        emit({'type': 'result', 'requestId': message['requestId'], 'ok': True})
    except Exception as error:
        emit({'type': 'result', 'requestId': message['requestId'], 'ok': False, 'error': str(error)[:200]})
    return True


def shared(message):
    # Before the first picture, work out which window the person picked.
    if message['type'] == 'frame' and (session.interactive or expected_window is not None) and not shared.identified:
        shared.identified = True
        size = capture.physical_size[2:]
        found = focus.candidates(size) if expected_window is None else focus.confirm(size, expected_window)
        if len(found) == 1:
            focus.window = found[0]['id']
        emit({'type': 'choices', 'helped': focus.helped, 'windows': [
            {'id': window['id'], 'title': window['title'][:160]} for window in found]})
    emit(message)


shared.identified = False

try:
    session.open()
    focus = WindowFocus(session.connection)
    awake = KeepUnlocked(session.connection)
    session.connection.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Session',
        'Closed', session.path, None, Gio.DBusSignalFlags.NONE,
        lambda *_args: failed('The system sharing session closed'))
    capture = Capture(session, shared, failed)
    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, input_ready)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, stop)

    def frame():
        try:
            return capture.frame()
        except Exception as error:
            failed(str(error))
            return False

    GLib.timeout_add(200, frame)
    loop.run()
except Exception as error:
    emit({'type': 'error', 'error': str(error)})
    sys.exit(1)
finally:
    stop()
