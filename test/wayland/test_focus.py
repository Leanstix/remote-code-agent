import json
import os
import sys
import unittest
from gi.repository import GLib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../scripts/wayland'))
from focus import NAME, WindowFocus


class Connection:
    """Answers the desktop's D-Bus calls. A missing answer is a service that does not exist."""
    def __init__(self, **answers):
        self.answers, self.calls = answers, []

    def call_sync(self, name, _path, _interface, method, args, *_rest):
        self.calls.append((name, method, args and args.unpack()))
        answer = self.answers.get(method)
        if answer is None or (method == 'GetActive' and name != self.answers.get('service', name)):
            raise GLib.Error('not provided')
        return GLib.Variant(*answer)


def desktop(*windows, **answers):
    listed = [{'id': index + 1, 'title': title, 'width': width, 'height': height}
              for index, (title, width, height) in enumerate(windows)]
    return Connection(List=('(s)', (json.dumps(listed),)), **answers)


class FocusTests(unittest.TestCase):
    def titles(self, focus, size):
        return [window['title'] for window in focus.candidates(size)]

    def test_window_is_recognised_by_its_size(self):
        focus = WindowFocus(desktop(('Editor', 800, 600), ('Browser', 1200, 800)))
        self.assertEqual(self.titles(focus, (1200, 800)), ['Browser'])
        self.assertTrue(focus.helped)

    def test_window_is_recognised_on_scaled_screens(self):
        focus = WindowFocus(desktop(('Editor', 800, 600), ('Browser', 1200, 800)))
        self.assertEqual(self.titles(focus, (1600, 1200)), ['Editor'])
        self.assertEqual(self.titles(focus, (1499, 1001)), ['Browser'])

    def test_all_windows_are_offered_when_none_matches(self):
        focus = WindowFocus(desktop(('Editor', 800, 600), ('Browser', 1200, 800)))
        self.assertEqual(self.titles(focus, (333, 444)), ['Editor', 'Browser'])
        self.assertEqual(focus.candidates((333, 444), exact=True), [])

    def test_desktop_without_the_add_on(self):
        focus = WindowFocus(Connection())
        self.assertEqual(focus.candidates((800, 600)), [])
        self.assertFalse(focus.helped)
        focus.ensure()

    def test_chat_window_requires_the_expected_unique_match(self):
        focus = WindowFocus(desktop(('Chat', 800, 600), ('Editor', 1200, 800)))
        self.assertEqual(focus.confirm((800, 600), 1)[0]['title'], 'Chat')
        with self.assertRaisesRegex(RuntimeError, 'detached AI chat window'):
            focus.confirm((1200, 800), 1)
        ambiguous = WindowFocus(desktop(('Chat', 800, 600), ('Editor', 800, 600)))
        with self.assertRaisesRegex(RuntimeError, 'detached AI chat window'):
            ambiguous.confirm((800, 600), 1)

    def test_shared_window_is_brought_forward_before_input(self):
        connection = desktop(('Editor', 800, 600), Activate=('(b)', (True,)))
        focus = WindowFocus(connection)
        focus.window = 4294967297
        focus.ensure()
        self.assertEqual(connection.calls[-1], (NAME, 'Activate', (4294967297,)))

    def test_input_is_refused_when_the_window_stays_behind(self):
        for answers in ({'Activate': ('(b)', (False,))}, {}):
            focus = WindowFocus(Connection(**answers))
            focus.window = 1
            with self.assertRaisesRegex(RuntimeError, 'nothing was sent'): focus.ensure()

    def test_nothing_is_typed_into_the_lock_screen(self):
        for service in ('org.gnome.ScreenSaver', 'org.freedesktop.ScreenSaver'):
            connection = Connection(GetActive=('(b)', (True,)), Activate=('(b)', (True,)), service=service)
            focus = WindowFocus(connection)
            focus.window = 1
            with self.assertRaisesRegex(RuntimeError, 'computer is locked'): focus.ensure()
            self.assertNotIn('Activate', [call[1] for call in connection.calls])

    def test_unlocked_computer_accepts_input(self):
        WindowFocus(Connection(GetActive=('(b)', (False,)))).ensure()


if __name__ == '__main__':
    unittest.main()
