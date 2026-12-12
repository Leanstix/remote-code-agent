import base64
import gi
gi.require_version('Gst', '1.0')
from gi.repository import Gst


class Capture:
    def __init__(self, session, emit, failed):
        Gst.init(None)
        self.session, self.emit = session, emit
        self.frame_id = 0
        self.version = 0
        self.physical_size = None
        self.scale = None
        self.pipeline = Gst.parse_launch(
            f'pipewiresrc name=capture fd={session.fd} path={session.stream} do-timestamp=true ! '
            'queue leaky=downstream max-size-buffers=1 ! videoconvert ! videoscale ! '
            'video/x-raw,format=I420,width=(int)[1,1440],height=(int)[1,1000],pixel-aspect-ratio=(fraction)1/1 ! '
            'jpegenc name=encoder quality=70 ! appsink name=frames drop=true max-buffers=1 sync=false')
        self.sink = self.pipeline.get_by_name('frames')
        self.source = self.pipeline.get_by_name('capture')
        self.encoder = self.pipeline.get_by_name('encoder')
        bus = self.pipeline.get_bus()
        bus.add_signal_watch()
        bus.connect('message::error', lambda _bus, message: failed(str(message.parse_error()[0])))
        bus.connect('message::eos', lambda *_args: failed('The selected Wayland application closed'))
        if self.pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            raise RuntimeError('PipeWire could not start the selected window stream')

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
        if size != self.physical_size:
            self.version += 1
            self.physical_size = size
            self.session.logical_size = (size[0] / self.scale[0], size[1] / self.scale[1])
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
