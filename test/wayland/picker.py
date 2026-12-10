"""Approve only the fixture window in the isolated CI desktop's native picker."""
import time
import os
import pyatspi
from gi.repository import Gio, GLib
connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
keyboard = None

def press_key(value):
    global keyboard
    service = "org.gnome.Mutter.RemoteDesktop"
    interface = service + ".Session"
    if keyboard is None:
        keyboard = connection.call_sync(service, "/org/gnome/Mutter/RemoteDesktop", service, "CreateSession",
            GLib.Variant("()", ()), None, Gio.DBusCallFlags.NONE, 5000, None).unpack()[0]
        connection.call_sync(service, keyboard, interface, "Start", GLib.Variant("()", ()), None, Gio.DBusCallFlags.NONE, 5000, None)
    time.sleep(.15)
    for down in (True, False):
        connection.call_sync(service, keyboard, interface, "NotifyKeyboardKeysym", GLib.Variant("(ub)", (value, down)),
            None, Gio.DBusCallFlags.NONE, 5000, None)
selected = False
selected_at = 0

def visit(item, depth=0, portal=False):
    global selected, selected_at
    if item is None or depth > 35:
        return
    try:
        name, role = item.name or '', item.getRoleName()
        portal = portal or ('portal' in name.lower()) or name == 'gnome-shell'
        if name or role in ('frame', 'dialog', 'push button', 'toggle button', 'radio button', 'list item'):
            print(' ' * depth, role, repr(name), flush=True)
        if portal and role == 'check box' and name == 'Allow Remote Interaction' and not item.getState().contains(pyatspi.STATE_CHECKED):
            action = item.queryAction()
            if action.nActions:
                print('Enabled test input permission', action.doAction(0), flush=True)
        if portal and not selected and name == 'Remote Code native controls' and role in ('list item', 'table cell', 'check box', 'radio button'):
            action = item.queryAction()
            names = [action.getName(index) for index in range(action.nActions)]
            print('Fixture selection actions', names, flush=True)
            if action.nActions:
                selected = bool(action.doAction(0))
                selected_at = time.monotonic()
                print('Selected test application window', selected, flush=True)
            elif os.environ.get('REMOTE_CODE_TEST_DESKTOP') == 'gnome':
                try:
                    focused = item.queryComponent().grabFocus()
                except (NotImplementedError, RuntimeError):
                    focused = False
                for attempt in range(12):
                    if focused or item.getState().contains(pyatspi.STATE_FOCUSED):
                        press_key(0xff0d)
                        selected = True
                        selected_at = time.monotonic()
                        print('Activated fixture picker row with the isolated compositor test keyboard', flush=True)
                        break
                    press_key(0xff09)
                    time.sleep(.1)
        if portal and selected and time.monotonic() - selected_at > .5 and role in ('push button', 'button') and name.lower() in ('share', 'allow', 'start sharing'):
            states = item.getState()
            if states.contains(pyatspi.STATE_SENSITIVE) and states.contains(pyatspi.STATE_ENABLED):
                accepted = item.queryAction().doAction(0)
                print('Approved selected test application', accepted, flush=True)
        for child in item:
            visit(child, depth + 1, portal)
    except (NotImplementedError, RuntimeError, AttributeError) as error:
        print('Picker accessibility operation', str(error), flush=True)

for attempt in range(60):
    for app in pyatspi.Registry.getDesktop(0):
        if app is not None and 'portal' in (app.name or '').lower():
            visit(app)
    time.sleep(1)
