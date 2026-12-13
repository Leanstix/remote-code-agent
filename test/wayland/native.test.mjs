import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { _electron } from 'playwright';
import jpeg from 'jpeg-js';
import { writeFile } from 'node:fs/promises';
import { desktopWorker } from '../../dist/desktop/worker.js';
import { listGnomeWindows } from '../../dist/gnome.js';

test('Wayland native window portal capture and input', {skip: !process.env.REMOTE_CODE_WAYLAND_TESTS, timeout:100_000}, async () => {
 const require = createRequire(import.meta.url);
 const app = await _electron.launch({executablePath:require('electron'), args:['--ozone-platform=wayland',fileURLToPath(new URL('../fixtures/native-app.cjs',import.meta.url))]});
 let worker;
 try {
  const page=await app.firstWindow();
  await page.getByRole('button',{name:'Answer question'}).waitFor();
  let focusWindow;
  if (process.env.REMOTE_CODE_TEST_DESKTOP === 'gnome') {
   const target = (await listGnomeWindows()).find(window => window.name === 'Remote Code native controls');
   assert.ok(target, 'The GNOME add-on must identify the expected window before opening the picker');
   focusWindow = target.id.slice('gnome:'.length);
  }
  worker=desktopWorker('capture','portal:window',{interactive:true,focusWindow});
  if(process.env.REMOTE_CODE_TEST_DESKTOP === 'kde') {
   await assert.rejects(async () => {
    for(let attempt=0;attempt<120;attempt++){worker.read();await setTimeout(100);}
   }, /exactly one application window/);
   console.log('KDE 5.27 monitor fallback rejected before capture or input');
   return;
  }
  let frame, captured;
  for(let i=0;i<180;i++){
   frame=worker.read().frame;
   if(frame){
    captured=jpeg.decode(Buffer.from(frame.jpeg,'base64'));
    const pixels=captured.data;
    let low=255,high=0;
    for(let p=0;p<pixels.length;p+=4){low=Math.min(low,pixels[p]);high=Math.max(high,pixels[p]);}
    if(high-low>100) break;
    frame=undefined;
   }
   await setTimeout(500);
  }
  assert.ok(frame,'A selected Wayland window must produce an image');
  console.log('Wayland captured frame',frame.width,frame.height);
  await writeFile('test-results/wayland-captured.jpg',Buffer.from(frame.jpeg,'base64'));
  if(process.env.REMOTE_CODE_TEST_DESKTOP !== 'kde') {
   assert.equal(await page.evaluate(()=>devicePixelRatio),1,'The isolated Wayland test display must use 1x scaling');
   let count=0,sumX=0,sumY=0;
   for(let p=0;p<captured.data.length;p+=4){
    if(captured.data[p]>180 && captured.data[p+1]<100 && captured.data[p+2]>180){
     sumX+=(p/4)%captured.width;sumY+=Math.floor(p/4/captured.width);count++;
    }
   }
   assert.ok(count>40,'The selected window calibration marker must be visible in the image');
   const marker=await page.locator('#calibration').boundingBox();
   const origin={x:sumX/count-marker.x-marker.width/2,y:sumY/count-marker.y-marker.height/2};
   const point=async selector => {
    const box=await page.locator(selector).boundingBox();
    return {x:(origin.x+box.x+box.width/2)/frame.width,y:(origin.y+box.y+box.height/2)/frame.height};
   };
   await worker.input({type:'pointer',...await point('#answer'),button:'left'});
   await page.getByRole('button',{name:'Answered',exact:true}).waitFor();
   await page.evaluate(() => {
    document.querySelector('#answer').addEventListener('dblclick', () => { document.querySelector('#answer').textContent = 'Opened'; }, {once:true});
   });
   const answer = await point('#answer');
   await worker.input({type:'pointer', ...answer, button:'left'});
   await worker.input({type:'pointer', ...answer, button:'left'});
   await page.getByRole('button',{name:'Opened',exact:true}).waitFor({timeout:5000});
   await worker.input({type:'pointer',...await point('#text'),button:'left'});
   console.log('Wayland text field focus',await page.evaluate(()=>({focused:document.hasFocus(),element:document.activeElement.id})));
   await worker.input({type:'input',text:'First line\nSecond line café 😀',enter:false});
   await page.waitForFunction(()=>document.querySelector('#text').value === 'First line\nSecond line café 😀');
   await worker.input({type:'key',key:'A',modifiers:['Primary']});
   await worker.input({type:'input',text:'Replaced by shortcut',enter:false});
   await page.waitForFunction(()=>document.querySelector('#text').value === 'Replaced by shortcut');
   await worker.input({type:'key',key:'A',modifiers:['Primary']});
   const submitted='Submitted first line\nSubmitted second line café 😀';
   await worker.input({type:'input',text:submitted,enter:true});
   await page.waitForFunction(value=>document.querySelector('#submitted').textContent === value, submitted);
   await worker.input({type:'scroll',...await point('#scroll'),deltaY:3,deltaX:0});
   await page.waitForFunction(()=>document.querySelector('#scroll').scrollTop > 0);
   await worker.input({type:'drag',points:[await point('#drag'),await point('#drop')],durationMs:600});
   await page.getByText('Dropped',{exact:true}).waitFor();

   // Input goes to the window in front, so the shared one must come forward before it is used.
   const {choices}=worker.read();
   const shared=choices.windows.find(window=>window.title==='Remote Code native controls');
   assert.ok(choices.helped && shared,JSON.stringify(choices));
   worker.choose(shared.id);
   const opened=app.waitForEvent('window');
   await app.evaluate(({BrowserWindow})=>{const cover=new BrowserWindow({width:1100,height:800,title:'Cover'});cover.loadURL('data:text/html,<title>Cover</title><textarea autofocus style="width:100%;height:90vh"></textarea>');});
   const cover=await opened;
   await cover.waitForFunction(()=>document.hasFocus() && document.activeElement.tagName==='TEXTAREA');
   await worker.input({type:'pointer',...await point('#text'),button:'left'});
   await worker.input({type:'key',key:'A',modifiers:['Primary']});
   await worker.input({type:'input',text:'Typed into a covered window',enter:false});
   await page.waitForFunction(()=>document.querySelector('#text').value === 'Typed into a covered window');
   assert.equal(await cover.evaluate(()=>document.querySelector('textarea').value),'');
  }
  await page.screenshot({path:'test-results/wayland-app.png'});
 } finally {
  const page=app.windows()[0];
  if(page){
   console.log('Wayland native application state',JSON.stringify(await page.evaluate(()=>({events:window.nativeEvents,text:document.querySelector('#text')?.value,submitted:document.querySelector('#submitted')?.textContent}))));
   await page.screenshot({path:'test-results/wayland-final.png'}).catch(()=>{});
  }
  worker?.close();await app.close();
 }
});
