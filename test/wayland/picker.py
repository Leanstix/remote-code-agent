"""Approve only the fixture window in the isolated CI desktop's native picker."""
import time
import pyatspi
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
        if portal and not selected and name == 'Remote Code native controls' and role in ('list item', 'table cell', 'check box', 'radio button'):
            action = item.queryAction()
            names = [action.getName(index) for index in range(action.nActions)]
            print('Fixture selection actions', names, flush=True)
            if action.nActions:
                selected = bool(action.doAction(0))
                selected_at = time.monotonic()
                print('Selected test application window', selected, flush=True)
        if portal and selected and time.monotonic() - selected_at > .5 and role in ('push button', 'button') and name.lower() in ('share', 'allow', 'start sharing'):
            states = item.getState()
            if states.contains(pyatspi.STATE_SENSITIVE) and states.contains(pyatspi.STATE_ENABLED):
                accepted = item.queryAction().doAction(0)
                print('Approved selected test application', accepted, flush=True)
        for child in item:
            visit(child, depth + 1, portal)
    except (NotImplementedError, RuntimeError, AttributeError):
        pass

for attempt in range(60):
    for app in pyatspi.Registry.getDesktop(0):
        if app is not None and 'portal' in (app.name or '').lower():
            visit(app)
    time.sleep(1)
