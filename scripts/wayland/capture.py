import base64
import ctypes
import gi
gi.require_version('Gst', '1.0')
from gi.repository import GObject, Gst


class CropMeta(ctypes.Structure):
    # GstVideoCropMeta. The bindings expose the record but not its fields.
    _fields_ = [('flags', ctypes.c_int), ('info', ctypes.c_void_p)] + [
        (name, ctypes.c_uint) for name in ('x', 'y', 'width', 'height')]


def visible_area(buffer, width, height):
    """Newer desktops send a screen-sized picture and say which part of it is the window."""
    try:
        record = buffer.get_meta(GObject.type_from_name('GstVideoCropMetaAPI'))
    except RuntimeError:  # Nothing has ever used the type, so no picture can carry it.
        record = None
    if record is not None:
        crop = CropMeta.from_address(hash(record))
        if 0 < crop.width <= width - crop.x and 0 < crop.height <= height - crop.y:
            return crop.x, crop.y, crop.width, crop.height
    return 0, 0, width, height


class Capture:
    def __init__(self, session, emit, failed):
        Gst.init(None)
        self.session, self.emit = session, emit
        self.frame_id = 0
        self.version = 0
        self.physical_size = None
        self.scale = None
        self.area = None
        self.pipeline = Gst.parse_launch(
            f'pipewiresrc name=capture fd={session.fd} path={session.stream} do-timestamp=true ! '
            'queue leaky=downstream max-size-buffers=1 ! videocrop name=crop ! videoconvert ! videoscale ! '
            'video/x-raw,format=I420,width=(int)[1,1440],height=(int)[1,1000],pixel-aspect-ratio=(fraction)1/1,colorimetry=(string)1:4:0:0 ! '
            'jpegenc name=encoder quality=70 ! appsink name=frames drop=true max-buffers=1 sync=false')
        self.sink = self.pipeline.get_by_name('frames')
        self.source = self.pipeline.get_by_name('capture')
        self.encoder = self.pipeline.get_by_name('encoder')
        self.crop = self.pipeline.get_by_name('crop')
        self.source.get_static_pad('src').add_probe(Gst.PadProbeType.BUFFER, self.measure)
        bus = self.pipeline.get_bus()
        if self.pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            message = bus.timed_pop_filtered(200 * Gst.MSECOND, Gst.MessageType.ERROR)
            detail = f': {message.parse_error()[0].message}' if message else ''
            raise RuntimeError(f'PipeWire could not start the selected window stream{detail}')
        bus.add_signal_watch()
        bus.connect('message::error', lambda _bus, message: failed(str(message.parse_error()[0])))
        bus.connect('message::eos', lambda *_args: failed('The selected Wayland application closed'))

    def measure(self, pad, info):
        caps = pad.get_current_caps().get_structure(0)
        width, height = caps.get_value('width'), caps.get_value('height')
        area = visible_area(info.get_buffer(), width, height)
        if area != self.area:
            x, y, shown_width, shown_height = self.area = area
            for name, value in (('left', x), ('top', y), ('right', width - x - shown_width), ('bottom', height - y - shown_height)):
                self.crop.set_property(name, value)
        return Gst.PadProbeReturn.OK

    def frame(self):
        sample = self.sink.emit('try-pull-sample', 0)
        if sample is None:
            return True
        caps = sample.get_caps().get_structure(0)
        source_caps = self.source.get_static_pad('src').get_current_caps()
        original = source_caps.get_structure(0) if source_caps else caps
        size = (original.get_value('width'), original.get_value('height'))
        if self.scale is None:
            logical = self.session.logical_size
            self.scale = (size[0] / (logical[0] or size[0]), size[1] / (logical[1] or size[1]))
        area = self.area or (0, 0, *size)
        if area != self.physical_size:
            self.version += 1
            self.physical_size = area
            self.session.origin = (area[0] / self.scale[0], area[1] / self.scale[1])
            self.session.logical_size = (area[2] / self.scale[0], area[3] / self.scale[1])
        buffer = sample.get_buffer()
        jpeg = base64.b64encode(buffer.extract_dup(0, buffer.get_size())).decode('ascii')
        if len(jpeg) > 1000000:
            # Detailed windows stay visible at a lower quality instead of ending the session.
            quality = self.encoder.get_property('quality')
            if quality <= 20:
                raise RuntimeError('The selected window image exceeds the supported frame size')
            self.encoder.set_property('quality', max(20, quality - 15))
            return True
        self.frame_id += 1
        self.emit({'type': 'frame', 'frameId': self.frame_id, 'width': caps.get_value('width'),
                   'height': caps.get_value('height'), 'geometryVersion': self.version, 'jpeg': jpeg})
        return True

    def close(self):
        self.pipeline.set_state(Gst.State.NULL)
