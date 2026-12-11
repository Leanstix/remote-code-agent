import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeClipboard} from '../src/desktop/clipboard.js';

test('CLIPBOARD transmits exact UTF-8, whitespace and shell-looking text on stdin',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'remote-code-clipboard-'));const path=join(directory,'stdin.txt');
 const text='First\nSecond café 😀 漢字\t  literal $(false) `false` "quotes";\n'+ 'x'.repeat(7900);
 try{
  await writeClipboard(process.execPath,['-e',"const fs=require('node:fs');fs.writeFileSync(process.argv[1],fs.readFileSync(0));",path],text);
  assert.equal(await readFile(path,'utf8'),text);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('CLIPBOARD missing utility reports an actionable failure',async()=>{
 await assert.rejects(writeClipboard(join(tmpdir(),'remote-code-no-such-clipboard-tool'),[],'never pasted'),/Clipboard access failed.*installed/);
});
test('CLIPBOARD early utility exit rejects without an unhandled stdin error',async()=>{
 await assert.rejects(writeClipboard(process.execPath,['-e','process.exit(42)'],'x'.repeat(8000)),/text was not pasted/);
});
test('CLIPBOARD an unresponsive utility is terminated instead of blocking input forever',{timeout:8000},async()=>{
 await assert.rejects(writeClipboard(process.execPath,['-e','setInterval(()=>{},1000)'],'private text'),/text was not pasted/);
});
