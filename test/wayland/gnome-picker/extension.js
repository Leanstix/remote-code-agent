import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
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
    Main.overview.hide();
    Main.activateWindow(window);
    const until = GLib.get_monotonic_time() + 2_000_000;
    let pressed = false;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      if (!this.pointer) return GLib.SOURCE_REMOVE;
      if (pressed) {
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        return GLib.SOURCE_REMOVE;
      }
      if (GLib.get_monotonic_time() >= until) return GLib.SOURCE_REMOVE;
      if (Main.overview.visible || global.display.get_focus_window() !== window) return GLib.SOURCE_CONTINUE;
      const bounds = window.get_frame_rect();
      if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return GLib.SOURCE_REMOVE;
      const [pointerX, pointerY] = global.get_pointer();
      const targetX = Math.round(bounds.x + x), targetY = Math.round(bounds.y + y);
      if (pointerX !== targetX || pointerY !== targetY) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), targetX, targetY);
        return GLib.SOURCE_CONTINUE;
      }
      this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
      pressed = true;
      return GLib.SOURCE_CONTINUE;
    });
  }
  disable() {
    this.exported?.unexport();
    if (this.owner) Gio.bus_unown_name(this.owner);
    this.pointer = null;
  }
}
