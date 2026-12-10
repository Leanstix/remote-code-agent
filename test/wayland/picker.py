"""Approve only the fixture window in the isolated CI desktop's native picker."""
import time
import pyatspi
selected = False

def visit(item, depth=0, portal=False):
    global selected
    if item is None or depth > 14:
        return
    try:
        name, role = item.name or '', item.getRoleName()
        portal = portal or ('portal' in name.lower()) or name == 'gnome-shell'
        print(' ' * depth, role, repr(name), flush=True)
        if portal and name == 'Remote Code native controls' and role != 'frame':
            action = item.queryAction()
            if action.nActions:
                action.doAction(0)
                selected = True
                print('Selected test application window', flush=True)
            else:
                parent = item.parent
                parent.querySelection().selectChild(item.getIndexInParent())
                selected = True
        if portal and selected and role in ('push button', 'button') and name.lower() in ('share', 'allow', 'start sharing'):
            item.queryAction().doAction(0)
            print('Approved selected test application', flush=True)
        for child in item:
            visit(child, depth + 1, portal)
    except (NotImplementedError, RuntimeError, AttributeError):
        pass

for attempt in range(60):
    visit(pyatspi.Registry.getDesktop(0))
    time.sleep(1)
