// Wayland lets no application see or raise another one's windows, so input meant for a
// covered window would reach whatever is in front of it. This answers only two questions
// for programs of the same user: which windows exist, and is this one now in front.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const NAME = 'dev.remotecode.Windows';
const INTERFACE = `<node><interface name="${NAME}">
  <method name="List"><arg type="s" direction="out" name="windows"/></method>
  <method name="Activate"><arg type="t" direction="in" name="id"/><arg type="b" direction="out" name="front"/></method>
</interface></node>`;
const windows = () => global.get_window_actors().map(actor => actor.meta_window).filter(window => window && !window.is_skip_taskbar());
// A dialog of the shared application counts as the application itself.
const inFront = window => {
  const focus = global.display.get_focus_window();
  return !Main.overview.visible && Main.modalCount === 0 && !!focus && (focus === window || window.is_ancestor_of_transient(focus));
};

export default class RemoteCodeExtension extends Extension {
  enable() {
    this._waiting = new Map();
    this._exported = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
    this._exported.export(Gio.DBus.session, '/dev/remotecode/Windows');
    this._owner = Gio.bus_own_name_on_connection(Gio.DBus.session, NAME, Gio.BusNameOwnerFlags.NONE, null, null);
  }

  disable() {
    for (const [timer, invocation] of this._waiting) { GLib.source_remove(timer); invocation.return_value(new GLib.Variant('(b)', [false])); }
    this._waiting.clear();
    Gio.bus_unown_name(this._owner);
    this._exported.unexport();
    this._exported = null;
  }

  List() {
    return JSON.stringify(windows().map(window => {
      const { width, height } = window.get_buffer_rect();
      return { id: window.get_id(), title: window.get_title() ?? '', width, height };
    }));
  }

  ActivateAsync([id], invocation) {
    const answer = front => invocation.return_value(new GLib.Variant('(b)', [front]));
    const window = windows().find(candidate => candidate.get_id() === Number(id));
    if (!window) { answer(false); return; }
    if (inFront(window)) { answer(true); return; }
    Main.activateWindow(window);
    // The application receives focus a moment after it is raised.
    let checks = 0;
    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      const front = inFront(window);
      if (!front && ++checks < 20) return GLib.SOURCE_CONTINUE;
      this._waiting.delete(timer);
      answer(front);
      return GLib.SOURCE_REMOVE;
    });
    this._waiting.set(timer, invocation);
  }
}
