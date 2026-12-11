import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {saveConfig} from '../../dist/config.js';
import {shareWindow} from '../../dist/windows.js';

export async function verifySharedWindowFrames({application,page,window,sourceId,point}) {
 const directory=await mkdtemp(join(tmpdir(),'remote-code-native-relay-'));
 const previous=process.env.REMOTE_CODE_CONFIG;process.env.REMOTE_CODE_CONFIG=join(directory,'device.json');
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 await saveConfig({server:`http://127.0.0.1:${server.address().port}`,token:'native-test-token',device:{id:'native-test',name:'Native test'}});
 let socket;const messages=[];
 server.on('connection',peer=>{socket=peer;peer.on('message',raw=>{
  const message=JSON.parse(String(raw));messages.push(message);
  if(message.type==='auth'){assert.equal(message.token,'native-test-token');peer.send(JSON.stringify({type:'ready',protocolVersion:1}));}
 });});
 const priorSignals=new Set(process.listeners('SIGINT'));
 const sharing=shareWindow(sourceId,true).catch(error=>error);
 // Stop only this sharing session; Playwright has its own process signal handler.
 const stop=()=>{for(const listener of process.listeners('SIGINT'))if(!priorSignals.has(listener))listener();};
 async function next(type,predicate=()=>true){
  for(let i=0;i<150;i++){
   const index=messages.findIndex(m=>m.type===type&&predicate(m));
   if(index>=0)return messages.splice(index,1)[0];
   await setTimeout(100);
  }
  throw new Error(`Missing native relay ${type}`);
 }
 try {
  const published=await next('sources',m=>m.sources.length===1);const source=published.sources[0];
  assert.equal(source.kind,'window');assert.equal(source.interactive,true);
  const first=await next('frame');
  await page.locator('#answer').evaluate(button=>{button.textContent='Answer question';});
  await setTimeout(5200);
  const pointer=await point('#answer');
  const input=(requestId,frameId)=>socket.send(JSON.stringify({type:'pointer',requestId,sourceId:source.id,frameId,...pointer,button:'left'}));
  input('expired',first.frameId);const expired=await next('result',m=>m.requestId==='expired');
  assert.equal(expired.ok,false);assert.match(expired.error,/changed or expired/);
  assert.equal(await page.locator('#answer').textContent(),'Answer question');
  const recent=messages.filter(m=>m.type==='frame').at(-1)??await next('frame');
  messages.length=0;
  await application.evaluate(({BrowserWindow},bounds)=>BrowserWindow.getAllWindows()[0].setBounds({...bounds,width:bounds.width+140}),window.bounds);
  await next('frame',frame=>frame.width!==recent.width||frame.height!==recent.height);
  input('resized',recent.frameId);assert.equal((await next('result',m=>m.requestId==='resized')).ok,false);
  input('unknown',Number.MAX_SAFE_INTEGER);assert.equal((await next('result',m=>m.requestId==='unknown')).ok,false);
  assert.equal(await page.locator('#answer').textContent(),'Answer question');
  stop();assert.equal(await sharing,undefined);
 } finally {
  stop();await sharing;
  for(const client of server.clients)client.terminate();await new Promise(resolve=>server.close(resolve));
  await application.evaluate(({BrowserWindow},bounds)=>BrowserWindow.getAllWindows()[0]?.setBounds(bounds),window.bounds).catch(()=>{});
  if(previous===undefined)delete process.env.REMOTE_CODE_CONFIG;else process.env.REMOTE_CODE_CONFIG=previous;
  await rm(directory,{recursive:true,force:true});
 }
}
