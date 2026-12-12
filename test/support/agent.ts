import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { saveConfig } from '../../src/config.js';
import { shareSource, type ShareTiming } from '../../src/share.js';
import type { SharedSource, SourceInput } from '../../src/source.js';

export async function fixture(options:{interactive?:boolean;closeError?:boolean;timing?:Partial<ShareTiming>;start?:()=>Promise<void>}={}) {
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
 const done=(options.start?options.start():shareSource(source,options.timing)).catch(error=>error as Error);
 const until=async<T>(read:()=>T|undefined,timeout=2500)=>{
  const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=read();if(value!==undefined)return value;await setTimeout(10);}throw new Error('Agent operation timed out');
 };
 const peer=async(index=0)=>until(()=>peers[index],8000);
 const next=async(p:typeof peers[number],type:string,predicate=(value:any)=>true)=>until(()=>{
  const i=p.messages.findIndex(m=>m.type===type&&predicate(m));if(i>=0)return p.messages.splice(i,1)[0];
 });
 const send=(p:typeof peers[number],message:object)=>p.socket.send(JSON.stringify(message));
 const ready=async(index=0,hello:object={})=>{const p=await peer(index);const auth=await next(p,'auth');assert.match(auth.instance,/^[0-9a-f-]{36}$/);assert.deepEqual(auth,{type:'auth',role:'agent',token:'test-device-token',instance:auth.instance});send(p,{type:'ready',...hello});const {sources}=await next(p,'sources');return Object.assign(p,{auth,sources});};
 async function cleanup(){
  process.emit('SIGINT');await done;
  for(const p of peers)p.socket.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));
  for(const signal of ['SIGINT','SIGTERM'] as const)for(const listener of process.listeners(signal))if(!listeners[signal].includes(listener))process.removeListener(signal,listener);
  if(before===undefined)delete process.env.REMOTE_CODE_CONFIG;else process.env.REMOTE_CODE_CONFIG=before;
  await rm(directory,{recursive:true,force:true});
 }
 return {source,inputs,done,peer,next,send,ready,cleanup,listeners,get closes(){return closes;},get captures(){return captures;}};
}
