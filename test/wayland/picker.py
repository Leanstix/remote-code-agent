"""Approve only the fixture window in the isolated CI desktop's native picker."""
import time
import os
import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, Gio, GLib
connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)

def native_click(item):
    bounds = item.get_component_iface().get_extents(Atspi.CoordType.WINDOW)
    x, y = bounds.x + bounds.width / 2, bounds.y + bounds.height / 2
    connection.call_sync("org.remote_code.TestPicker", "/org/remote_code/TestPicker", "org.remote_code.TestPicker", "Click",
        GLib.Variant("(dd)", (x, y)), None, Gio.DBusCallFlags.NONE, 5000, None)
selected = False
attempted_at = 0
interaction_enabled = False

def visit(item, depth=0, portal=False):
    global selected, attempted_at, interaction_enabled
    if item is None or depth > 35:
        return
    try:
        name, role = item.get_name() or '', item.get_role_name()
        portal = portal or ('portal' in name.lower()) or name == 'gnome-shell'
        if name or role in ('frame', 'dialog', 'push button', 'toggle button', 'radio button', 'list item'):
            print(' ' * depth, role, repr(name), flush=True)
        if portal and not interaction_enabled and role in ('check box', 'switch') and name == 'Allow Remote Interaction':
            if item.get_state_set().contains(Atspi.StateType.CHECKED):
                interaction_enabled = True
            else:
                action = item.get_action_iface()
                if action and action.get_n_actions() and action.do_action(0):
                    interaction_enabled = True
                    print('Enabled test input permission', flush=True)
        if portal and not selected and name == 'Remote Code native controls' and role in ('list item', 'table cell', 'check box', 'radio button'):
            if item.get_state_set().contains(Atspi.StateType.SELECTED):
                selected = True
                print('Selected test application window', flush=True)
            elif time.monotonic() - attempted_at > 3:
                attempted_at = time.monotonic()
                action = item.get_action_iface()
                if action and action.get_n_actions():
                    if action.do_action(0) and os.environ.get('REMOTE_CODE_TEST_DESKTOP') != 'gnome':
                        selected = True
                elif os.environ.get('REMOTE_CODE_TEST_DESKTOP') == 'gnome':
                    native_click(item)
        if portal and selected and time.monotonic() - attempted_at > .5 and role in ('push button', 'button') and name.lower() in ('share', 'allow', 'start sharing'):
            action = item.get_action_iface()
            if item.get_state_set().contains(Atspi.StateType.SENSITIVE) and action and action.get_n_actions() and action.do_action(0):
                print('Approved selected test application', flush=True)
        for index in range(item.get_child_count()):
            visit(item.get_child_at_index(index), depth + 1, portal)
    except (NotImplementedError, RuntimeError, AttributeError, GLib.Error) as error:
        print('Picker accessibility operation', str(error), flush=True)

for attempt in range(60):
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        if app is not None and 'portal' in (app.get_name() or '').lower():
            visit(app)
    time.sleep(1)
