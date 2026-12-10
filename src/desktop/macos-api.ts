import koffi from 'koffi';

export function macosApi() {
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const cg = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
  const point = koffi.struct({ x: 'double', y: 'double' });
  const release = cf.func('void CFRelease(void *)');
  const string = cf.func('void *CFStringCreateWithCString(void *, str, uint32_t)');
  const dictionary = cf.func('void *CFDictionaryGetValue(void *, void *)');
  const number = cf.func('bool CFNumberGetValue(void *, int, _Out_ double *)');
  const copyAttribute = cg.func('int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)');
  const setAttribute = cg.func('int AXUIElementSetAttributeValue(void *, void *, void *)');
  const action = cg.func('int AXUIElementPerformAction(void *, void *)');
  function withString<T>(name: string, operation: (key: bigint) => T) {
    const key = string(null, name, 0x08000100) as bigint;
    try { return operation(key); } finally { release(key); }
  }
  return {
    release,
    count: cf.func('long CFArrayGetCount(void *)'),
    item: cf.func('void *CFArrayGetValueAtIndex(void *, long)'),
    windows: cg.func('void *CGWindowListCopyWindowInfo(uint32_t, uint32_t)'),
    trusted: cg.func('bool AXIsProcessTrusted()'),
    application: cg.func('void *AXUIElementCreateApplication(int)'),
    windowId: cg.func('int _AXUIElementGetWindow(void *, _Out_ uint32_t *)'),
    get(object: bigint, name: string) { return withString(name, key => dictionary(object, key)) as bigint; },
    number(value: bigint) {
      const result = [0];
      if (!value || !number(value, 6, result)) throw new Error('Cannot read macOS window metadata');
      return result[0];
    },
    attribute(object: bigint, name: string) {
      const output = [null];
      const status = withString(name, key => copyAttribute(object, key, output));
      if (status !== 0) throw new Error(`macOS Accessibility could not read ${name} (${status})`);
      return output[0] as unknown as bigint;
    },
    set(object: bigint, name: string, value: bigint) { return withString(name, key => setAttribute(object, key, value)); },
    raise(object: bigint) { return withString('AXRaise', key => action(object, key)); },
    trueValue: koffi.decode(cf.symbol('kCFBooleanTrue'), 'void *') as bigint,
    mouse: cg.func('CGEventCreateMouseEvent', 'void *', ['void *', 'uint32_t', point, 'uint32_t']),
    scroll: cg.func('void *CGEventCreateScrollWheelEvent(void *, uint32_t, uint32_t, int32_t, ...)'),
    location: cg.func('CGEventSetLocation', 'void', ['void *', point]),
    keyboard: cg.func('void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)'),
    unicode: cg.func('void CGEventKeyboardSetUnicodeString(void *, long, const uint16_t *)'),
    flags: cg.func('void CGEventSetFlags(void *, uint64_t)'),
    post: cg.func('void CGEventPost(uint32_t, void *)'),
    integer: cg.func('void CGEventSetIntegerValueField(void *, uint32_t, int64_t)'),
    warp: cg.func('CGWarpMouseCursorPosition', 'int', [point]),
  };
}
