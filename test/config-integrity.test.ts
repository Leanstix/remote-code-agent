import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig,saveConfig,serverUrl} from '../src/config.js';

for(const value of ['http://remote.example','http://localhost.evil.example','ftp://localhost','file:///tmp/key',
 'https://user:password@relay.example','https://relay.example/path','https://relay.example/?token=secret','https://relay.example/#fragment','not a URL']) {
 test(`CONFIG-ORIGIN rejects unsafe origin ${value.split('?')[0]}`,()=>{assert.throws(()=>serverUrl(value));});
}
for(const value of ['https://relay.example','http://localhost:3001','http://127.0.0.1:3001','http://[::1]:3001']){
 test(`CONFIG-ORIGIN accepts explicit supported origin ${value}`,()=>{assert.equal(serverUrl(value),value);});
}

test('CONFIG-ATOMIC replaces credentials atomically and leaves no temporary files',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'remote-code-config-'));const previous=process.env.REMOTE_CODE_CONFIG;
 process.env.REMOTE_CODE_CONFIG=join(directory,'private','device.json');
 const config={server:'https://relay.example',token:'first-secret',device:{id:'device',name:'Office'}};
 try{
  await saveConfig(config);assert.deepEqual(await loadConfig(),config);
  await saveConfig({...config,token:'replacement-secret'});assert.equal((await loadConfig()).token,'replacement-secret');
  assert.deepEqual(await readdir(join(directory,'private')),['device.json']);
  const contents=await readFile(process.env.REMOTE_CODE_CONFIG,'utf8');assert.equal(contents.includes('first-secret'),false);
  if(process.platform!=='win32'){
   assert.equal((await stat(process.env.REMOTE_CODE_CONFIG)).mode&0o777,0o600);
   assert.equal((await stat(join(directory,'private'))).mode&0o777,0o700);
  }
 }finally{if(previous===undefined)delete process.env.REMOTE_CODE_CONFIG;else process.env.REMOTE_CODE_CONFIG=previous;await rm(directory,{recursive:true,force:true});}
});

for(const [name,value] of [['invalid JSON','{bad'],['empty document','{}'],['null','null'],
 ['missing token',JSON.stringify({server:'https://relay.example',device:{id:'d',name:'Office'}})],
 ['insecure origin',JSON.stringify({server:'http://remote.example',token:'secret',device:{id:'d',name:'Office'}})],
 ['invalid token',JSON.stringify({server:'https://relay.example',token:'secret with spaces',device:{id:'d',name:'Office'}})],
 ['missing device',JSON.stringify({server:'https://relay.example',token:'secret'})]]) {
 test(`CONFIG-RECOVERY rejects ${name} with pairing guidance`,async()=>{
  const directory=await mkdtemp(join(tmpdir(),'remote-code-bad-config-'));const previous=process.env.REMOTE_CODE_CONFIG;process.env.REMOTE_CODE_CONFIG=join(directory,'device.json');
  try{await writeFile(process.env.REMOTE_CODE_CONFIG,value);await assert.rejects(loadConfig(),/Pair this workstation first/);}
  finally{if(previous===undefined)delete process.env.REMOTE_CODE_CONFIG;else process.env.REMOTE_CODE_CONFIG=previous;await rm(directory,{recursive:true,force:true});}
 });
}
