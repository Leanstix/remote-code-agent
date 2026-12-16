import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fixture } from './support/agent.js';

test('AGENT-HANDSHAKE authenticates once, advertises the selected source, and streams bounded frames',async()=>{
 const f=await fixture();try{const p=await f.ready();const frame=await f.next(p,'frame');assert.equal(frame.sourceId,'selected');assert.equal(frame.frameId,1);assert.equal(f.inputs.length,0);}finally{await f.cleanup();}assert.equal(f.closes,1);
});
for(const scenario of ['before ready','view only','wrong source'] as const){
 test(`AGENT-ACCESS rejects input ${scenario}`,async()=>{
  const f=await fixture({interactive:scenario!=='view only'});try{
   const p=scenario==='before ready'?await f.peer():await f.ready();
   f.send(p,{type:'key',sourceId:scenario==='wrong source'?'other':'selected',requestId:'attempt',key:'Enter'});
   const result=await f.next(p,'result');assert.equal(result.ok,false);assert.equal(result.requestId,'attempt');assert.equal(f.inputs.length,0);
  }finally{await f.cleanup();}
 });
}

test('AGENT-SERIALIZE rejects overlapping input while acknowledging the original exactly once',async()=>{
 const f=await fixture();let release!:()=>void;
 f.source.input=async message=>{f.inputs.push(message);await new Promise<void>(resolve=>{release=resolve;});};
 try {
  const p=await f.ready();f.send(p,{type:'key',sourceId:'selected',requestId:'first',key:'Enter'});
  for(let i=0;i<100&&!release;i++)await setTimeout(10);
  assert.ok(release);f.send(p,{type:'key',sourceId:'selected',requestId:'second',key:'Enter'});
  assert.equal((await f.next(p,'result',m=>m.requestId==='second')).ok,false);
  release();assert.equal((await f.next(p,'result',m=>m.requestId==='first')).ok,true);assert.equal(f.inputs.length,1);
 }finally{release?.();await f.cleanup();}
});

test('AGENT-ERROR returns a bounded failure message and continues serving input',async()=>{
 const f=await fixture();try {
  const p=await f.ready();f.source.input=async()=>{throw new Error('x'.repeat(500));};
  f.send(p,{type:'key',sourceId:'selected',requestId:'failed',key:'Enter'});
  const failure=await f.next(p,'result');assert.equal(failure.ok,false);assert.ok(failure.error.length<=200);
  f.source.input=async message=>{f.inputs.push(message);};
  f.send(p,{type:'key',sourceId:'selected',requestId:'next',key:'Escape'});
  assert.equal((await f.next(p,'result')).ok,true);
 }finally{await f.cleanup();}
});

test('AGENT-REVOKE policy closure stops reconnecting and releases the source',async()=>{
 const f=await fixture();try{
  const p=await f.ready();p.socket.close(1008,'Device revoked');
  assert.match(String(await f.done),/Device revoked/);assert.equal(f.closes,1);
  assert.equal(process.listenerCount('SIGINT'),f.listeners.SIGINT.length);
  assert.equal(process.listenerCount('SIGTERM'),f.listeners.SIGTERM.length);
 }finally{await f.cleanup();}
});

test('AGENT-CAPTURE capture failure withdraws the source and shuts down cleanly',async()=>{
 const f=await fixture();f.source.capture=async()=>{throw new Error('Selected window closed');};
 try{const p=await f.ready();assert.deepEqual((await f.next(p,'sources',m=>m.sources.length===0)).sources,[]);await f.done;assert.equal(f.closes,1);}finally{await f.cleanup();}
});

test('AGENT-CLEANUP cleanup failures still remove process signal handlers',async()=>{
 const f=await fixture({closeError:true});try{
  await f.ready();process.emit('SIGINT');assert.match(String(await f.done),/Cleanup failed/);
  assert.equal(process.listenerCount('SIGINT'),f.listeners.SIGINT.length);
  assert.equal(process.listenerCount('SIGTERM'),f.listeners.SIGTERM.length);
 }finally{await f.cleanup();}
});

test('AGENT-RECONNECT reauthenticates and republishes media without replaying input', {timeout:12_000},async()=>{
 const f=await fixture();try{
  const first=await f.ready();await f.next(first,'frame');
  f.send(first,{type:'key',sourceId:'selected',requestId:'once',key:'Enter'});await f.next(first,'result');
  first.socket.close(1011,'Relay restarted');
  const second=await f.ready(1);await f.next(second,'frame');
  assert.equal(second.auth.instance,first.auth.instance,'A reconnect must replace only this process');
  assert.equal(f.inputs.length,1);
 }finally{await f.cleanup();}
});

test('AGENT-HANDSHAKE duplicate ready messages close the connection without leaking capture timers',async t=>{
 const timers:ReturnType<typeof setInterval>[]=[];const native=globalThis.setInterval;
 t.mock.method(globalThis,'setInterval',(callback:()=>void,delay?:number)=>{const timer=native(callback,delay);if(delay!==2000)timers.push(timer);return timer;}); // Every 2 seconds it looks at its own addresses.
 const f=await fixture();try{
  const p=await f.ready();f.send(p,{type:'ready'});
  await Promise.race([p.closed,setTimeout(1500).then(()=>{throw new Error('Duplicate handshake was accepted');})]);
  assert.equal(timers.length,1);
 }finally{await f.cleanup();for(const timer of timers)clearInterval(timer);}
});

test('AGENT-PROMPT the result of input is shown before the next regular picture', async()=>{
 const f=await fixture();
 try{
  const peer=await f.ready();await f.next(peer,'frame');
  // Wait for the tick after the first picture, so a regular one is almost a second away.
  const regular=await f.next(peer,'frame');const at=Date.now();
  f.send(peer,{type:'key',sourceId:'selected',requestId:'key',key:'Enter'});
  await f.next(peer,'result');
  await f.next(peer,'frame',value=>value.frameId===regular.frameId+1);
  assert.ok(Date.now()-at<800,'Took '+(Date.now()-at)+' ms');
  await f.next(peer,'frame',value=>value.frameId===regular.frameId+2);
  assert.ok(Date.now()-at<950,'Took '+(Date.now()-at)+' ms');
 }finally{await f.cleanup();}
});

test('UNLOCKED sources without the choice and malformed requests are refused and sharing continues', async()=>{
 const f=await fixture();
 try{
  const peer=await f.ready();assert.equal('keepUnlocked' in peer.sources[0],false);
  const ask=async(on:unknown)=>{f.send(peer,{type:'keepUnlocked',sourceId:'selected',requestId:'switch',on});return f.next(peer,'result');};
  assert.match((await ask(true)).error,/cannot keep the computer unlocked/);
  const changes:boolean[]=[];f.source.keepUnlocked=async on=>{changes.push(on);};
  assert.equal((await ask('yes')).ok,false);assert.deepEqual(changes,[]);
  assert.equal((await ask(true)).ok,true);assert.deepEqual(changes,[true]);
  assert.deepEqual(f.inputs,[]);
 }finally{await f.cleanup();}
});
