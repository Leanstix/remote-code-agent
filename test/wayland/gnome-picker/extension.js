import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
const xml = '<node><interface name="org.remote_code.TestPicker"><method name="Click"><arg type="d" direction="in"/><arg type="d" direction="in"/></method></interface></node>';
export default class PickerTest extends Extension {
  enable() {
    this.pointer = Clutter.get_default_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    this.exported = Gio.DBusExportedObject.wrapJSObject(xml, this);
    this.exported.export(Gio.DBus.session, '/org/remote_code/TestPicker');
    this.owner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.remote_code.TestPicker', Gio.BusNameOwnerFlags.NONE, null, null);
  }
  Click(x, y) {
    const window = global.get_window_actors().map(actor => actor.meta_window).find(window => window.get_title() === 'Remote Desktop');
    if (!window) throw new Error('The isolated portal picker is unavailable');
    const bounds = window.get_buffer_rect();
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) throw new Error('Point leaves the picker');
    Main.overview.hide();
    Main.activateWindow(window);
    console.log('Native picker click', JSON.stringify({x, y, windowX:bounds.x, windowY:bounds.y, width:bounds.width, height:bounds.height}));
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
      console.log('Native picker pointer', JSON.stringify(global.get_pointer()), global.display.get_focus_window()?.get_title(), Main.overview.visible);
      return GLib.SOURCE_REMOVE;
    });
    this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), bounds.x + x, bounds.y + y);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
      this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
      return GLib.SOURCE_REMOVE;
    });
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
      const path = GLib.build_filenamev([GLib.getenv('REMOTE_CODE_TEST_RESULTS'), 'picker-native.png']);
      const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
      const shot = new Shell.Screenshot();
      shot.screenshot_area(bounds.x, bounds.y, bounds.width, bounds.height, stream, (object, result) => {
        try { object.screenshot_area_finish(result); } catch(error) { console.error(error); }
        stream.close(null);
      });
      return GLib.SOURCE_REMOVE;
    });
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
      this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
      return GLib.SOURCE_REMOVE;
    });
  }
  disable() {
    this.exported?.unexport();
    if (this.owner) Gio.bus_unown_name(this.owner);
    this.pointer = null;
  }
}
