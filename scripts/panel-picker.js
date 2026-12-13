const picture = document.querySelector('#picture');
const image = document.querySelector('#image');
const selection = document.querySelector('#selection');
const share = document.querySelector('#share');
let source, start, region;
window.panelPicker.image().then(frame => { source = frame; image.src = 'data:image/jpeg;base64,' + frame.jpeg; });
function point(event) {
  const box = image.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
    y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
}
picture.onpointerdown = event => {
  if (!source || event.button !== 0) return;
  start = point(event);
  picture.setPointerCapture(event.pointerId);
  share.disabled = true;
};
picture.onpointermove = event => {
  if (!start) return;
  const end = point(event);
  const x = Math.round(Math.min(start.x, end.x) * source.width);
  const y = Math.round(Math.min(start.y, end.y) * source.height);
  const right = Math.round(Math.max(start.x, end.x) * source.width);
  const bottom = Math.round(Math.max(start.y, end.y) * source.height);
  region = { x, y, width: right - x, height: bottom - y };
  Object.assign(selection.style, { display: 'block', left: 100*x/source.width+'%', top: 100*y/source.height+'%',
    width: 100*region.width/source.width+'%', height: 100*region.height/source.height+'%' });
};
picture.onpointerup = event => {
  if (!start) return;
  picture.onpointermove(event);
  start = null;
  share.disabled = region.width < 32 || region.height < 32;
  document.querySelector('#status').textContent = share.disabled ? 'Select a larger panel.' : 'Only the selected area will be sent.';
};
picture.onpointercancel = () => { start = null; region = undefined; share.disabled = true; selection.style.display = 'none'; };
document.querySelector('#cancel').onclick = () => window.close();
share.onclick = () => { if (region && !share.disabled) window.panelPicker.select(region); };
