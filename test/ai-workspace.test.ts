import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiWorkspace } from '../src/assistants/workspace.js';
import { shareSources } from '../src/share.js';
import type { SharedSource } from '../src/source.js';
import { fixture } from './support/agent.js';

test('one project share discovers both providers and opens independent conversations over the relay', async () => {
  const opened: {provider:string;id:string;cwd:string;input:string[];closed:boolean}[]=[];
  const collection=aiWorkspace('/project',{
    async list(provider,cwd){assert.equal(cwd,'/project');return [{provider,id:provider+'-old',name:provider+' existing'}];},
    async open(provider,id,cwd){
      const record={provider,id,cwd,input:[] as string[],closed:false};opened.push(record);
      let text='Ready '+provider,previous='';
      const source:SharedSource={info:{id:provider+'-'+opened.length,name:provider,kind:'chat',interactive:true,provider,sessionId:id==='new'?provider+'-new':id},
        async capture(){if(text===previous)return;previous=text;return {type:'screen',sourceId:source.info.id,text};},
        async input(message){record.input.push(message.text!);text='Response '+message.text;},async close(){record.closed=true;}};
      return source;
    },
  });
  const f=await fixture({start:()=>shareSources(collection)});
  try{
    const peer=await f.ready();const manager=peer.sources[0];assert.equal(manager.aiWorkspace,true);
    const catalog=await f.next(peer,'screen',m=>m.sourceId===manager.id);
    assert.deepEqual(catalog.sessions.map((s:any)=>s.provider),['codex','claude']);
    f.send(peer,{type:'input',requestId:'new',sourceId:manager.id,text:'/new claude',enter:true});
    const list=await f.next(peer,'sources',m=>m.sources.length===2);
    const child=list.sources.find((s:any)=>s.provider==='claude');
    assert.equal(child.workspaceId,manager.id);
    assert.equal((await f.next(peer,'result')).openedSourceId,child.id);
    assert.equal((await f.next(peer,'screen',m=>m.sourceId===child.id)).text,'Ready claude');
    f.send(peer,{type:'input',requestId:'prompt',sourceId:child.id,text:'First task',enter:true});
    assert.equal((await f.next(peer,'result')).ok,true);
    await f.next(peer,'screen',m=>m.text==='Response First task');
    f.send(peer,{type:'input',requestId:'open',sourceId:manager.id,text:'/open codex codex-old',enter:true});
    const other=await f.next(peer,'result');assert.equal(other.ok,true);assert.notEqual(other.openedSourceId,child.id);
    assert.deepEqual(opened[0].input,['First task']);assert.deepEqual(opened[1].input,[]);
    f.send(peer,{type:'input',requestId:'again',sourceId:manager.id,text:'/open codex codex-old',enter:true});
    assert.equal((await f.next(peer,'result')).openedSourceId,other.openedSourceId);assert.equal(opened.length,2);
    f.send(peer,{type:'input',requestId:'foreign',sourceId:manager.id,text:'/open claude other-project',enter:true});
    assert.equal((await f.next(peer,'result')).ok,false);assert.equal(opened.length,2);
    f.send(peer,{type:'input',requestId:'close',sourceId:manager.id,text:'/close '+child.id,enter:true});
    assert.equal((await f.next(peer,'result')).ok,true);assert.equal(opened[0].closed,true);assert.equal(opened[1].closed,false);
  }finally{await f.cleanup();}
  assert.equal(opened[1].closed,true);
});

test('an unavailable provider does not prevent starting the other provider',async()=>{
 const collection=aiWorkspace('/project',{
  async list(provider){if(provider==='codex')throw new Error('Offline');return [{provider,id:'claude-old',name:'Claude task'}];},
  async open(){throw new Error('Unused');},
 });
 const screen=await collection.sources()[0].capture();
 assert.match(screen!.text as string,/codex: Offline/);assert.equal((screen!.sessions as any[])[0].provider,'claude');
 await collection.close();
});

test('a workspace lists what is open on the computer first, whichever assistant it is, and sends only changes', async () => {
 let updated=1;
 const collection=aiWorkspace('/project',{
  async list(provider){return provider==='codex'?[{provider,id:'c1',name:'Yesterday',updated:5}]:[{provider,id:'a1',name:'In VS Code',updated:updated++,status:'working',openIn:'VS Code'},{provider,id:'a2',name:'Today',updated:9}];},
  async open(){throw new Error('Unused');},
 });
 const [manager]=collection.sources(),screen=await manager.capture();
 assert.deepEqual(screen!.sessions,[{provider:'claude',id:'a1',name:'In VS Code',status:'working',openIn:'VS Code'},{provider:'claude',id:'a2',name:'Today'},{provider:'codex',id:'c1',name:'Yesterday'}]);
 await manager.input({type:'input',text:'/refresh',enter:true});
 assert.equal(await manager.capture(),undefined);
 await collection.close();
});

test('an assistant that is slow to list its conversations holds up neither the other one nor what is shared', async () => {
 let finish=()=>{};
 const collection=aiWorkspace('/project',{
  async list(provider){if(provider==='codex')await new Promise<void>(resolve=>{finish=resolve;});return [{provider,id:provider+'-old',name:provider+' task'}];},
  async open(provider,id){return {info:{id:'child',name:'Child',kind:'chat',interactive:true,provider,sessionId:id},async capture(){return undefined;},async input(){},async close(){}};},
 });
 const [manager]=collection.sources(),names=(screen:any)=>screen.sessions.map((session:any)=>session.name);
 assert.deepEqual(names(await manager.capture()),['claude task']);
 const before=performance.now();assert.equal(await manager.capture(),undefined);assert.ok(performance.now()-before<500);
 assert.deepEqual(await manager.input({type:'input',text:'/open claude claude-old',enter:true}),{openedSourceId:'child'});
 finish();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(names(await manager.capture()),['codex task','claude task']);
 await collection.close();
});
