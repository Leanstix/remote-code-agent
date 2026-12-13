import importlib.util
import os
import pathlib
import unittest
import unittest.mock
from gi.repository import GLib

path = pathlib.Path(__file__).parents[2] / 'scripts/wayland/clipboard.py'
spec = importlib.util.spec_from_file_location('portal_clipboard', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Connection:
    def __init__(self, fd): self.fd = fd
    def signal_subscribe(self, *args): return 42
    def signal_unsubscribe(self, subscription): self.unsubscribed = subscription
    def call_with_unix_fd_list_sync(self, *args):
        self.arguments = args
        return GLib.Variant('(h)', (0,)), self
    def get(self, _index):
        self.duplicate = os.dup(self.fd)
        return self.duplicate


class ClipboardTests(unittest.TestCase):
    def setUp(self):
        self.reader, self.writer = os.pipe()
        self.session = type('Session', (), {'path':'/test/session'})()
        self.session.connection = Connection(self.writer)
        self.calls = []
        self.session.call = lambda *args: self.calls.append(args)
        self.clipboard = module.PortalClipboard(self.session)

    def tearDown(self):
        self.clipboard.close()
        os.close(self.reader)
        os.close(self.writer)

    def transfer(self):
        self.clipboard.transfer(None, None, None, None, None,
            GLib.Variant('(osu)', (self.session.path, 'text/plain;charset=utf-8', 9)))

    def test_utf8_newlines_tabs_and_owned_descriptor_cleanup(self):
        self.clipboard.request()
        self.clipboard.started({'clipboard_enabled':True})
        text = 'First\n\tSecond café 😀'
        self.assertTrue(self.clipboard.paste(text, self.transfer))
        self.assertEqual(os.read(self.reader, 4096), text.encode('utf-8'))
        self.assertEqual(self.calls[-1][1:], ('SelectionWriteDone', '(oub)', (self.session.path,9,True)))
        with self.assertRaises(OSError): os.fstat(self.session.connection.duplicate)
        self.assertFalse(any(call[1] == 'SelectionRead' for call in self.calls))
        self.clipboard.close()
        self.assertIsNone(self.clipboard.data)
        self.assertEqual(self.session.connection.unsubscribed,42)

    def test_permission_refusal_never_publishes_or_pastes_text(self):
        with self.assertRaisesRegex(RuntimeError, 'clipboard permission'):
            self.clipboard.paste('Private instruction', lambda *_args: self.fail('Must not send a paste key'))
        self.assertFalse(self.calls)
        self.assertIsNone(self.clipboard.data)

    def desktop_copies(self):
        # GNOME reads everything copied at once to keep it after the program closes.
        call = self.session.call
        def keep(*args):
            call(*args)
            if args[1] == 'SetSelection': self.transfer()
        self.session.call = keep

    def test_the_desktop_keeping_a_copy_is_not_a_paste(self):
        self.desktop_copies()
        self.clipboard.started({'clipboard_enabled':True})
        self.assertFalse(self.clipboard.paste('Private', lambda: None))
        self.assertEqual(os.read(self.reader, 4096), b'Private')
        self.assertIsNone(self.clipboard.data)

    def test_the_application_still_gets_the_text_after_the_desktop(self):
        self.desktop_copies()
        self.clipboard.started({'clipboard_enabled':True})
        self.assertTrue(self.clipboard.paste('Text', self.transfer))
        self.assertEqual(os.read(self.reader, 4096), b'TextText')

    def test_text_is_withdrawn_when_nothing_asks_for_it(self):
        self.clipboard.started({'clipboard_enabled':True})
        self.assertFalse(self.clipboard.paste('Late', lambda: None))
        self.transfer()  # Too late: pasting now would repeat text that was typed instead.
        self.assertEqual(self.calls[-1][1:], ('SelectionWriteDone', '(oub)', (self.session.path,9,False)))

    def test_refused_transfer_is_reported(self):
        self.clipboard.started({'clipboard_enabled':True})
        self.session.connection.call_with_unix_fd_list_sync = unittest.mock.Mock(side_effect=RuntimeError('portal closed'))
        with self.assertRaisesRegex(RuntimeError, 'portal closed'): self.clipboard.paste('Text', self.transfer)
        self.assertIsNone(self.clipboard.data)

if __name__ == '__main__': unittest.main()
