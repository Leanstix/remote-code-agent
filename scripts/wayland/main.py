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
except (ImportError, ValueError) as error:
    emit({'type': 'error', 'error': 'Install python3-gi, GStreamer introspection, gstreamer1.0-pipewire, '
          'gstreamer1.0-plugins-good, and a ScreenCast/RemoteDesktop portal backend. ' + str(error)})
    sys.exit(1)

session = PortalSession('--interactive' in sys.argv)
capture = None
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
    try:
        PortalInput(session).handle(message['input'])
        emit({'type': 'result', 'requestId': message['requestId'], 'ok': True})
    except Exception as error:
        emit({'type': 'result', 'requestId': message['requestId'], 'ok': False, 'error': str(error)[:200]})
    return True


try:
    session.open()
    session.connection.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Session',
        'Closed', session.path, None, Gio.DBusSignalFlags.NONE,
        lambda *_args: failed('The system sharing session closed'))
    capture = Capture(session, emit, failed)
    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, input_ready)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, stop)

    def frame():
        try:
            return capture.frame()
        except Exception as error:
            failed(str(error))
            return False

    GLib.timeout_add(500, frame)
    loop.run()
except Exception as error:
    emit({'type': 'error', 'error': str(error)})
    sys.exit(1)
finally:
    stop()
