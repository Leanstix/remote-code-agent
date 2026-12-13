import os
import sys
import unittest
from gi.repository import GLib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../scripts/wayland'))
from awake import KeepUnlocked


class Connection:
    def __init__(self, *services):
        self.services, self.calls = services, []

    def call_sync(self, name, path, _interface, method, args, *_rest):
        if name not in self.services:
            raise GLib.Error('not provided')
        self.calls.append((name, path, method, args.unpack()))
        return GLib.Variant('(u)', (len(self.calls) + 40,))


class KeepUnlockedTests(unittest.TestCase):
    def test_gnome_is_kept_from_going_idle_until_released(self):
        connection = Connection('org.gnome.SessionManager', 'org.freedesktop.ScreenSaver')
        awake = KeepUnlocked(connection)
        awake.set(True)
        awake.set(True)
        self.assertEqual([call[:3] for call in connection.calls], [('org.gnome.SessionManager', '/org/gnome/SessionManager', 'Inhibit')])
        application, window, reason, flags = connection.calls[0][3]
        # Only idleness: locking by hand, closing the lid and suspending still work.
        self.assertEqual((application, window, flags), ('remote-code', 0, 8))
        self.assertTrue(reason)
        awake.set(False)
        awake.set(False)
        self.assertEqual(connection.calls[1:], [('org.gnome.SessionManager', '/org/gnome/SessionManager', 'Uninhibit', (41,))])
        awake.set(True)
        self.assertEqual(len(connection.calls), 3)

    def test_other_desktops_use_the_common_screen_saver_service(self):
        connection = Connection('org.freedesktop.ScreenSaver')
        awake = KeepUnlocked(connection)
        awake.set(True)
        awake.set(False)
        self.assertEqual([call[2] for call in connection.calls], ['Inhibit', 'UnInhibit'])
        self.assertEqual(connection.calls[1][3], (41,))

    def test_desktop_without_the_service(self):
        awake = KeepUnlocked(Connection())
        with self.assertRaisesRegex(RuntimeError, 'does not let applications'): awake.set(True)
        awake.set(False)


if __name__ == '__main__':
    unittest.main()
