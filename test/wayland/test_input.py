import importlib.util
import pathlib
import unittest
from unittest.mock import patch
path = pathlib.Path(__file__).parents[2] / 'scripts/wayland/input.py'
spec = importlib.util.spec_from_file_location('portal_input', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Session:
    stream = 42
    logical_size = (1000, 760)
    def __init__(self): self.calls = []
    def notify(self, method, signature, *args): self.calls.append((method, signature, args))

class InputTests(unittest.TestCase):
    def setUp(self):
        self.session = Session()
        self.input = module.PortalInput(self.session)

    def test_multiline_and_unicode(self):
        clipboard = self.session.clipboard = unittest.mock.Mock()
        self.input.handle({'type':'input', 'text':'A\r\n😀', 'enter':False})
        clipboard.paste.assert_called_once()
        self.assertEqual(clipboard.paste.call_args.args[0], 'A\n😀')
        self.assertFalse(self.session.calls)

    def test_reject_control_characters(self):
        for text in ['\x00', '\x1b', '\x7f']:
            with self.assertRaises(ValueError): self.input.handle({'type':'input','text':text})
        self.assertFalse(self.session.calls)

    def test_shortcuts_release_modifiers_after_failed_key(self):
        original = self.session.notify
        def notify(method, signature, *args):
            if args == (ord('a'), 1): raise RuntimeError('closed')
            original(method, signature, *args)
        self.session.notify = notify
        with self.assertRaises(RuntimeError): self.input.shortcut('A',['Primary','Shift'])
        self.assertEqual([call[2] for call in self.session.calls], [(0xffe3,1),(0xffe1,1),(0xffe1,0),(0xffe3,0)])

    def test_scroll_axes_and_normalized_position(self):
        self.input.handle({'type':'scroll','x':1,'y':1,'deltaX':-2,'deltaY':3})
        self.assertEqual(self.session.calls, [
            ('NotifyPointerMotionAbsolute','(oa{sv}udd)',(42,999,759)),
            ('NotifyPointerAxisDiscrete','(oa{sv}ui)',(0,3)),
            ('NotifyPointerAxisDiscrete','(oa{sv}ui)',(1,-2))])

    def test_drag_releases_button_when_movement_fails(self):
        original = self.session.notify
        def notify(method, signature, *args):
            if method == 'NotifyPointerMotionAbsolute' and args[1] > 0: raise RuntimeError('closed')
            original(method, signature, *args)
        self.session.notify = notify
        with patch.object(module.time,'sleep'), self.assertRaises(RuntimeError):
            self.input.handle({'type':'drag','points':[{'x':0,'y':0},{'x':1,'y':1}]})
        self.assertEqual(self.session.calls[-1],('NotifyPointerButton','(oa{sv}iu)',(272,0)))

if __name__ == '__main__': unittest.main()
