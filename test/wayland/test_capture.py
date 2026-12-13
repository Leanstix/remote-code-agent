import ctypes
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../scripts/wayland'))
from capture import Capture, CropMeta, Gst, visible_area


class CaptureStartup(unittest.TestCase):
    def test_startup_failure_reports_the_native_error(self):
        pipeline = Mock()
        pipeline.set_state.return_value = Gst.StateChangeReturn.FAILURE
        pipeline.get_bus.return_value.timed_pop_filtered.return_value.parse_error.return_value = (
            SimpleNamespace(message='stream format negotiation failed'), None)
        with patch.object(Gst, 'parse_launch', return_value=pipeline):
            with self.assertRaisesRegex(RuntimeError, 'stream format negotiation failed'):
                Capture(SimpleNamespace(fd=1, stream=2), Mock(), Mock())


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
        super().__init__(width=1440, height=1000, buffer=None)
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
        item.physical_size = item.scale = item.area = None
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


class WindowArea(unittest.TestCase):
    """Newer GNOME sends a screen-sized picture with the window somewhere in it."""
    def setUp(self):
        Gst.init(None)
        video = ctypes.CDLL('libgstvideo-1.0.so.0')
        video.gst_video_crop_meta_get_info()
        self.buffer = Gst.Buffer.new_allocate(None, 16, None)

    def mark(self, *area):
        record = self.buffer.add_meta(Gst.meta_get_info('GstVideoCropMeta'), None)
        crop = CropMeta.from_address(hash(record))
        crop.x, crop.y, crop.width, crop.height = area

    def test_whole_picture_without_a_marked_area(self):
        self.assertEqual(visible_area(self.buffer, 1920, 1080), (0, 0, 1920, 1080))

    def test_marked_area_is_the_window(self):
        self.mark(40, 30, 800, 600)
        self.assertEqual(visible_area(self.buffer, 1920, 1080), (40, 30, 800, 600))

    def test_nonsense_areas_are_ignored(self):
        for area in [(0, 0, 0, 0), (1900, 0, 800, 600), (0, 1000, 800, 600), (5000, 0, 10, 10)]:
            self.setUp()
            self.mark(*area)
            self.assertEqual(visible_area(self.buffer, 1920, 1080), (0, 0, 1920, 1080), area)

    def test_clicks_follow_the_area(self):
        item = CaptureQuality().capture([1000, 1000, 1000])
        item.frame()
        self.assertEqual((item.version, item.session.origin, item.session.logical_size), (1, (0, 0), (1440, 1000)))
        item.area = (40, 30, 800, 600)
        item.frame()
        self.assertEqual((item.version, item.session.origin, item.session.logical_size), (2, (40, 30), (800, 600)))
        item.frame()
        self.assertEqual(item.version, 2)

    def test_crop_is_applied_before_the_picture_is_scaled(self):
        item = CaptureQuality().capture([])
        applied = {}
        item.crop = type('Crop', (), {'set_property': lambda _self, name, value: applied.update({name: value})})()
        self.mark(40, 30, 800, 600)
        info = type('Info', (), {'get_buffer': lambda _self: self.buffer})()
        self.assertEqual(item.measure(Value(width=1920, height=1080), info), Gst.PadProbeReturn.OK)
        self.assertEqual(applied, {'left': 40, 'top': 30, 'right': 1080, 'bottom': 450})


if __name__ == '__main__':
    unittest.main()
