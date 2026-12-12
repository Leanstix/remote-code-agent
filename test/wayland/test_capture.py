import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../scripts/wayland'))
from capture import Capture


class Value:
    def __init__(self, **values):
        self.values = values

    def get_value(self, name):
        return self.values[name]

    def get_structure(self, _index):
        return self

    def get_caps(self):
        return self

    get_current_caps = get_caps

    def get_static_pad(self, _name):
        return self


class Sample(Value):
    def __init__(self, size):
        super().__init__(width=1440, height=1000)
        self.size = size

    def get_buffer(self):
        return self

    def get_size(self):
        return self.size

    def extract_dup(self, _start, size):
        return b'x' * size


class Encoder:
    quality = 70

    def get_property(self, _name):
        return self.quality

    def set_property(self, _name, value):
        self.quality = value


class CaptureQuality(unittest.TestCase):
    def capture(self, sizes):
        item = Capture.__new__(Capture)
        item.frames = []
        item.emit = item.frames.append
        item.frame_id = item.version = 0
        item.physical_size = item.scale = None
        item.encoder = Encoder()
        item.source = Value(width=1440, height=1000)
        item.session = type('Session', (), {'logical_size': (1440, 1000)})()
        samples = [Sample(size) for size in sizes]
        item.sink = type('Sink', (), {'emit': lambda _self, *_args: samples.pop(0) if samples else None})()
        return item

    def test_ordinary_images_keep_full_quality(self):
        item = self.capture([1000])
        self.assertTrue(item.frame())
        self.assertEqual((len(item.frames), item.encoder.quality), (1, 70))

    def test_oversized_image_is_skipped_and_retried_at_lower_quality(self):
        item = self.capture([900_000, 1000])
        self.assertTrue(item.frame())
        self.assertEqual((item.frames, item.encoder.quality), ([], 55))
        self.assertTrue(item.frame())
        self.assertEqual([frame['frameId'] for frame in item.frames], [1])

    def test_image_too_large_at_minimum_quality_fails(self):
        item = self.capture([900_000] * 10)
        with self.assertRaisesRegex(RuntimeError, 'exceeds'):
            for _attempt in range(10):
                item.frame()
        self.assertEqual((item.frames, item.encoder.quality), ([], 20))


if __name__ == '__main__':
    unittest.main()
