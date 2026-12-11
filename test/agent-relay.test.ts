import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { saveConfig } from '../src/config.js';
import { shareSource } from '../src/share.js';
import type { SharedSource, SourceInput } from '../src/source.js';

async function fixture(options:{interactive?:boolean;closeError?:boolean}={}) {
 const directory=await mkdtemp(join(tmpdir(),'remote-code-relay-'));
 const before=process.env.REMOTE_CODE_CONFIG;process.env.REMOTE_CODE_CONFIG=join(directory,'device.json');
 const listeners={SIGINT:process.listeners('SIGINT'),SIGTERM:process.listeners('SIGTERM')};
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 const port=(server.address() as {port:number}).port;
 await saveConfig({server:`http://127.0.0.1:${port}`,token:'test-device-token',device:{id:'test-device',name:'Test'}});
 const peers:{socket:WebSocket;messages:any[];closed:Promise<any>}[]=[];
 server.on('connection',socket=>{
  const peer={socket,messages:[] as any[],closed:once(socket,'close')};peers.push(peer);
  socket.on('message',raw=>peer.messages.push(JSON.parse(String(raw))));
 });
 const inputs:SourceInput[]=[];let closes=0;let captures=0;
 const source:SharedSource={info:{id:'selected',name:'Test source',kind:'window',interactive:options.interactive??true},
  capture:async()=>({type:'frame',sourceId:'selected',frameId:++captures,width:800,height:600,jpeg:'/9j/2Q=='}),
  input:async message=>{inputs.push(message);},close:async()=>{closes++;if(options.closeError)throw new Error('Cleanup failed');}};
 const done=shareSource(source).catch(error=>error as Error);
 const until=async<T>(read:()=>T|undefined,timeout=2500)=>{
  const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=read();if(value!==undefined)return value;await setTimeout(10);}throw new Error('Agent operation timed out');
 };
 const peer=async(index=0)=>until(()=>peers[index],8000);
 const next=async(p:typeof peers[number],type:string,predicate=(value:any)=>true)=>until(()=>{
  const i=p.messages.findIndex(m=>m.type===type&&predicate(m));if(i>=0)return p.messages.splice(i,1)[0];
 });
 const send=(p:typeof peers[number],message:object)=>p.socket.send(JSON.stringify(message));
 const ready=async()=>{const p=await peer();const auth=await next(p,'auth');assert.deepEqual(auth,{type:'auth',role:'agent',token:'test-device-token'});send(p,{type:'ready'});await next(p,'sources');return p;};
 async function cleanup(){
  process.emit('SIGINT');await done;
  for(const p of peers)p.socket.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));
  for(const signal of ['SIGINT','SIGTERM'] as const)for(const listener of process.listeners(signal))if(!listeners[signal].includes(listener))process.removeListener(signal,listener);
  if(before===undefined)delete process.env.REMOTE_CODE_CONFIG;else process.env.REMOTE_CODE_CONFIG=before;
  await rm(directory,{recursive:true,force:true});
 }
 return {source,inputs,done,peer,next,send,ready,cleanup,listeners,get closes(){return closes;},get captures(){return captures;}};
}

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
  assert.match(String(await f.done),/revoked/);assert.equal(f.closes,1);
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
  const second=await f.peer(1);assert.equal((await f.next(second,'auth')).token,'test-device-token');
  f.send(second,{type:'ready'});await f.next(second,'sources');await f.next(second,'frame');
  assert.equal(f.inputs.length,1);
 }finally{await f.cleanup();}
});

test('AGENT-HANDSHAKE duplicate ready messages close the connection without leaking capture timers',async t=>{
 const timers:ReturnType<typeof setInterval>[]=[];const native=globalThis.setInterval;
 t.mock.method(globalThis,'setInterval',(callback:()=>void,delay?:number)=>{const timer=native(callback,delay);timers.push(timer);return timer;});
 const f=await fixture();try{
  const p=await f.ready();f.send(p,{type:'ready'});
  await Promise.race([p.closed,setTimeout(1500).then(()=>{throw new Error('Duplicate handshake was accepted');})]);
  assert.equal(timers.length,1);
 }finally{await f.cleanup();for(const timer of timers)clearInterval(timer);}
});
