import time
import pyatspi

def dump(item, depth=0):
    if depth > 10:
        return
    try:
        print(' ' * depth, item.getRoleName(), repr(item.name), flush=True)
        for child in item:
            dump(child, depth + 1)
    except Exception as error:
        print(str(error), flush=True)

for attempt in range(50):
    dump(pyatspi.Registry.getDesktop(0))
    time.sleep(2)
