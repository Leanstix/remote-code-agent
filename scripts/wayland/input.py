import time

KEYS = {
    'Enter': 0xff0d, 'Escape': 0xff1b, 'Up': 0xff52, 'Down': 0xff54,
    'Left': 0xff51, 'Right': 0xff53, 'Tab': 0xff09, 'Space': 0x20,
    'Backspace': 0xff08, 'Delete': 0xffff, 'Insert': 0xff63, 'Home': 0xff50,
    'End': 0xff57, 'PageUp': 0xff55, 'PageDown': 0xff56,
    **{'F' + str(index): 0xffbd + index for index in range(1, 13)},
}
MODIFIERS = {'Control': 0xffe3, 'Primary': 0xffe3, 'Alt': 0xffe9, 'Shift': 0xffe1, 'Meta': 0xffeb}


class PortalInput:
    def __init__(self, session):
        self.session = session

    def key(self, value, down):
        self.session.notify('NotifyKeyboardKeysym', '(oa{sv}iu)', value, int(down))

    def shortcut(self, key, modifiers):
        if key == 'C-c':
            key, modifiers = 'C', ['Control']
        value = KEYS.get(key)
        if value is None:
            if len(key) != 1 or key not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789':
                raise ValueError('Unsupported keyboard key')
            value = ord(key.lower())
        pressed = []
        try:
            for modifier in dict.fromkeys(MODIFIERS[name] for name in modifiers):
                self.key(modifier, True)
                pressed.append(modifier)
            self.key(value, True)
            self.key(value, False)
        finally:
            for modifier in reversed(pressed):
                self.key(modifier, False)

    def type(self, text):
        for char in text:
            self.key(ord(char), True)
            self.key(ord(char), False)

    def move(self, point):
        x, y = point['x'], point['y']
        if not (0 <= x <= 1 and 0 <= y <= 1):
            raise ValueError('Point is outside the selected window')
        width, height = self.session.logical_size
        left, top = getattr(self.session, 'origin', (0, 0))
        self.session.notify('NotifyPointerMotionAbsolute', '(oa{sv}udd)',
                            self.session.stream, left + x * max(0, width - 1), top + y * max(0, height - 1))

    def button(self, button, down):
        self.session.notify('NotifyPointerButton', '(oa{sv}iu)', 273 if button == 'right' else 272, int(down))

    def handle(self, message):
        kind = message['type']
        if kind == 'input':
            text = message['text'].replace('\r\n', '\n').replace('\r', '\n')
            if not text or len(text) > 8000 or any((ord(char) < 32 and char not in '\n\t') or ord(char) == 127 for char in text):
                raise ValueError('Unsupported input text')
            # Live typing arrives as short runs without Enter. Real key presses also work in terminals,
            # where Ctrl+V does not paste, and leave the workstation clipboard alone.
            plain = len(text) <= 500 and all(32 <= ord(char) < 127 for char in text)
            if plain and not message.get('enter'):
                self.type(text)
                return
            clipboard = getattr(self.session, 'clipboard', None)
            if clipboard is None:
                raise RuntimeError('The desktop clipboard portal is unavailable for literal text input')
            if not clipboard.paste(text, lambda: self.shortcut('V', ['Primary'])):
                # Terminals ignore Ctrl+V. The clipboard is withdrawn by now, so this cannot repeat the text.
                if plain:
                    self.type(text)
                elif not clipboard.paste(text, lambda: self.shortcut('V', ['Primary', 'Shift'])):
                    raise RuntimeError('Nothing in the window accepted the text. Click a text field first.')
            if message.get('enter'):
                self.shortcut('Enter', [])
        elif kind == 'key':
            self.shortcut(message['key'], message.get('modifiers', []))
        elif kind == 'pointer':
            self.move(message)
            try:
                self.button(message.get('button'), True)
            finally:
                self.button(message.get('button'), False)
        elif kind == 'scroll':
            self.move(message)
            for axis, field in [(0, 'deltaY'), (1, 'deltaX')]:
                value = message.get(field, 0)
                if not isinstance(value, int) or abs(value) > 20:
                    raise ValueError('Invalid scroll amount')
                if value:
                    self.session.notify('NotifyPointerAxisDiscrete', '(oa{sv}ui)', axis, value)
        elif kind == 'drag':
            points = message['points']
            duration = message.get('durationMs', 500)
            if not 2 <= len(points) <= 64 or not 100 <= duration <= 3000:
                raise ValueError('Invalid drag path')
            for point in points:
                if not (0 <= point['x'] <= 1 and 0 <= point['y'] <= 1):
                    raise ValueError('Drag leaves the selected window')
            self.move(points[0])
            try:
                self.button(message.get('button'), True)
                for point in points[1:]:
                    time.sleep(duration / 1000 / (len(points) - 1))
                    self.move(point)
            finally:
                self.button(message.get('button'), False)
        else:
            raise ValueError('Unsupported input action')
