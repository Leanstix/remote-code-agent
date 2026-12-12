import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeControls, type NativeDriver } from '../src/desktop/native-controls.js';

function fixture() {
 const events: unknown[][]=[];
 let rectangle={x:-1200,y:-400,width:800,height:600};
 let focus=true;
 const driver:NativeDriver={
  bounds:()=>({...rectangle}),focus:()=>{events.push(['focus']);},
  focused:()=>{if(!focus)throw new Error('Focus lost');},
  move:(point,dragging)=>{events.push(['move',point,!!dragging]);},
  button:(button,down)=>{events.push(['button',button,down]);},
  scroll:(point,x,y)=>{events.push(['scroll',point,x,y]);},
  key:(key,modifiers)=>{events.push(['key',key,modifiers]);},
  text:value=>{events.push(['text',value]);},
 };
 return {driver,events,controls:nativeControls(driver),loseFocus:()=>{focus=false;},resize:(change:Partial<typeof rectangle>)=>{rectangle={...rectangle,...change};}};
}

test('DESKTOP-COORD maps endpoints into windows on negative-coordinate monitors',async()=>{
 const f=fixture();await f.controls.input({type:'pointer',x:1,y:1,button:'right'});
 assert.deepEqual(f.events.slice(1),[['move',{x:-401,y:199},false],['button','right',true],['button','right',false]]);
});
for(const coordinate of [-.01,1.01,NaN,Infinity]) {
 test(`DESKTOP-BOUNDS rejects coordinate ${coordinate} before mouse input`,async()=>{
  const f=fixture();await assert.rejects(f.controls.input({type:'pointer',x:coordinate,y:.5}));
  assert.deepEqual(f.events,[['focus']]);
 });
}

test('DESKTOP-RELEASE releases the pressed button when native mouse-down fails',async()=>{
 const f=fixture();const original=f.driver.button;
 f.driver.button=(button,down)=>{original(button,down);if(down)throw new Error('Native refusal');};
 await assert.rejects(f.controls.input({type:'pointer',x:.5,y:.5}),/Native refusal/);
 assert.deepEqual(f.events.filter(e=>e[0]==='button'),[['button','left',true],['button','left',false]]);
});
for(const change of [{x:10},{y:10},{width:801},{height:601}]) {
 test(`DESKTOP-DRAG aborts and releases the mouse after geometry change ${JSON.stringify(change)}`,async()=>{
  const f=fixture();const original=f.driver.button;
  f.driver.button=(button,down)=>{original(button,down);if(down)f.resize(change);};
  await assert.rejects(f.controls.input({type:'drag',points:[{x:0,y:0},{x:1,y:1}],durationMs:100}),/moved or resized/);
  assert.equal(f.events.filter(e=>e[0]==='move').length,1);
  assert.deepEqual(f.events.at(-1),['button','left',false]);
 });
}

test('DESKTOP-DRAG focus loss cancels movement and releases a right-button drag',async()=>{
 const f=fixture();const original=f.driver.button;
 f.driver.button=(button,down)=>{original(button,down);if(down)f.loseFocus();};
 await assert.rejects(f.controls.input({type:'drag',button:'right',points:[{x:0,y:0},{x:1,y:1}],durationMs:100}),/Focus lost/);
 assert.deepEqual(f.events.at(-1),['button','right',false]);
 assert.equal(f.events.filter(e=>e[0]==='move').length,1);
});

test('DESKTOP-SUBMIT never presses Enter after text delivery loses focus',async()=>{
 const f=fixture();f.driver.text=value=>{f.events.push(['text',value]);f.loseFocus();};
 await assert.rejects(f.controls.input({type:'input',text:'first\r\nsecond',enter:true}),/Focus lost/);
 assert.deepEqual(f.events,[['focus'],['text','first\nsecond']]);
});

test('DESKTOP-VALIDATE a closed native window prevents further operations',async()=>{
 const f=fixture();f.driver.bounds=()=>{throw new Error('Closed window');};
 await assert.rejects(f.controls.validate(),/Closed window/);
 await assert.rejects(f.controls.input({type:'key',key:'Enter'}),/Closed window/);
 assert.equal(f.events.some(e=>e[0]==='key'),false);
});

test('DESKTOP-DRAG invalid paths are rejected before any mouse-down',async()=>{
 const f=fixture();await assert.rejects(f.controls.input({type:'drag',points:[{x:0,y:0},{x:2,y:1}]}));
 assert.deepEqual(f.events,[['focus']]);
});

test('DESKTOP-ORDER awaits asynchronous text completion before Enter and acknowledgment',async()=>{
 const f=fixture();let release!:()=>void;let settled=false;
 f.driver.text=async value=>{f.events.push(['text-start',value]);await new Promise<void>(resolve=>{release=resolve;});f.events.push(['text-done']);};
 const operation=f.controls.input({type:'input',text:'answer',enter:true}).then(()=>{settled=true;});
 await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(release);assert.equal(settled,false);assert.equal(f.events.some(e=>e[0]==='key'),false);
 release();await operation;assert.deepEqual(f.events.slice(1),[['text-start','answer'],['text-done'],['key','Enter',[]]]);
});
test('DESKTOP-ORDER an asynchronous text failure cannot send Enter or acknowledge success',async()=>{
 const f=fixture();f.driver.text=async()=>{await Promise.resolve();throw Error('Native text queue failed');};
 await assert.rejects(f.controls.input({type:'input',text:'answer',enter:true}),/Native text queue failed/);assert.equal(f.events.some(e=>e[0]==='key'),false);
});
test('DESKTOP-ORDER focus is rechecked after delayed text completes',async()=>{
 const f=fixture();f.driver.text=async()=>{await Promise.resolve();f.loseFocus();};
 await assert.rejects(f.controls.input({type:'input',text:'answer',enter:true}),/Focus lost/);assert.equal(f.events.some(e=>e[0]==='key'),false);
});
test('DESKTOP-ORDER keyboard completion is awaited before returning an acknowledgment',async()=>{
 const f=fixture();let release!:()=>void;let settled=false;
 f.driver.key=async()=>{await new Promise<void>(resolve=>{release=resolve;});};
 const operation=f.controls.input({type:'key',key:'A',modifiers:['Primary']}).then(()=>{settled=true;});
 await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(release);assert.equal(settled,false);release();await operation;assert.equal(settled,true);
});

test('DESKTOP-SCROLL moves to the point before scrolling with exact signed steps',async()=>{
 const f=fixture();await f.controls.input({type:'scroll',x:0,y:1,deltaX:-3,deltaY:20});
 assert.deepEqual(f.events,[['focus'],['move',{x:-1200,y:199},false],['scroll',{x:-1200,y:199},-3,20]]);
});
for(const deltas of [{},{deltaX:0,deltaY:0},{deltaX:21},{deltaY:-21},{deltaY:1.5},{deltaX:NaN}]){
 test(`DESKTOP-SCROLL rejects ${JSON.stringify(deltas)} before moving the pointer`,async()=>{
  const f=fixture();await assert.rejects(f.controls.input({type:'scroll',x:.5,y:.5,...deltas}),/nonzero steps/);assert.deepEqual(f.events,[['focus']]);
 });
}
test('DESKTOP-DRAG a complete path is pressed, followed and released in order',async()=>{
 const f=fixture();await f.controls.input({type:'drag',button:'left',durationMs:100,points:[{x:0,y:0},{x:.5,y:.5},{x:1,y:1}]});
 assert.deepEqual(f.events,[['focus'],['move',{x:-1200,y:-400},false],['button','left',true],['move',{x:-800,y:-100},true],['move',{x:-401,y:199},true],['button','left',false]]);
});
for(const durationMs of [99,3001,100.5,NaN]){
 test(`DESKTOP-DRAG rejects duration ${durationMs} before pressing`,async()=>{
  const f=fixture();await assert.rejects(f.controls.input({type:'drag',durationMs,points:[{x:0,y:0},{x:1,y:1}]}),/duration/);assert.equal(f.events.some(event=>event[0]==='button'),false);
 });
}
test('DESKTOP-DEFAULT a tap without a button uses the left button',async()=>{
 const f=fixture();await f.controls.input({type:'pointer',x:0,y:0});assert.deepEqual(f.events.slice(2),[['button','left',true],['button','left',false]]);
});
test('DESKTOP-KEY shortcuts and submitted text reach the driver in order',async()=>{
 const f=fixture();await f.controls.input({type:'key',key:'A',modifiers:['Control','Shift']});await f.controls.input({type:'input',text:'one\r\ntwo',enter:true});
 assert.deepEqual(f.events,[['focus'],['key','A',['Control','Shift']],['focus'],['text','one\ntwo'],['key','Enter',[]]]);
});
