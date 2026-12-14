import { app, desktopCapturer, powerSaveBlocker, systemPreferences } from 'electron';
import { setTimeout } from 'node:timers/promises';
import { answerKeepUnlocked } from './awake.js';
import { boundedJpeg } from './jpeg.js';
import { steadySize } from './steady.js';

const emit = (message: object) => process.stdout.write(`REMOTE_CODE:${JSON.stringify(message)}\n`);
const [mode, windowId, parentPid, profile] = process.argv.slice(2);
if (profile) app.setPath('userData', profile);
let stopped = false;
process.on('SIGTERM', () => { stopped = true; app.quit(); });

async function run() {
  try {
    if (process.platform === 'linux' && (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland')) {
      throw new Error('This window adapter requires X11 on Linux. Wayland portal support is pending.');
    }
    await app.whenReady();
    app.dock?.hide();
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
      throw new Error('Allow Screen Recording for the desktop helper in macOS System Settings, then restart sharing.');
    }
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
    if (mode === 'list') {
      emit({ type: 'windows', windows: sources.map(source => ({ id: source.id, name: source.name.trim() || `Application window ${source.id}` })) });
      app.quit();
    } else {
      if (mode !== 'capture' || !sources.some(source => source.id === windowId)) {
        throw new Error('Choose an existing window ID from remote-code windows');
      }
      const parentCheck = setInterval(() => {
        try { process.kill(Number(parentPid), 0); }
        catch { stopped = true; app.quit(); }
      }, 750);
      parentCheck.unref();
      let blocker: number | undefined;
      answerKeepUnlocked(on => {
        if (blocker !== undefined) powerSaveBlocker.stop(blocker);
        blocker = on ? powerSaveBlocker.start('prevent-display-sleep') : undefined;
      }, process.stdin, emit);
      let frameId = 0;
      const capture = steadySize(async () => {
        const available = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1440, height: 1000 } });
        const selected = available.find(source => source.id === windowId);
        if (!selected) throw new Error('The selected application window closed. Select a window again to share it.');
        if (selected.thumbnail.isEmpty()) throw new Error('The selected window is unavailable. Restore it and check capture permissions.');
        return selected.thumbnail;
      }, image => Object.values(image.getSize()).join('x'));
      while (!stopped) {
        const image = await capture();
        const { width, height } = image.getSize();
        const jpeg = boundedJpeg(quality => image.toJPEG(quality));
        emit({ type: 'frame', frameId: ++frameId, width, height, jpeg });
        await setTimeout(200);
      }
    }
  } catch (error) {
    emit({ type: 'error', error: (error as Error).message });
    app.exit(1);
  }
}

void run();
