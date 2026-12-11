import {spawn} from 'node:child_process';

// Text stays on stdin, never in a shell command or the process argument list.
export async function writeClipboard(program: string, args: string[], text: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, {stdio:['pipe','ignore','ignore'],env:{...process.env,LANG:process.platform==='darwin'?'en_US.UTF-8':'C.UTF-8',LC_ALL:process.platform==='darwin'?'en_US.UTF-8':'C.UTF-8'}});
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.stdin.on('error', () => {});
    child.on('error', error => {clearTimeout(timer);reject(new Error(`Clipboard access failed. Check that ${program} is installed and the graphical session is available.`,{cause:error}));});
    child.on('exit', code => {clearTimeout(timer);if(code===0)resolve();else reject(new Error(`Clipboard access failed (${program}); text was not pasted.`));});
    child.stdin.end(text);
  });
}
