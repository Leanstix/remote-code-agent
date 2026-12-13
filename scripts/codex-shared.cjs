import('../dist/assistants/ide-proxy.js').then(module =>
  module.runIdeProxy(process.argv[2], process.argv.slice(3))
).catch(error => { console.error(error.message); process.exitCode = 1; });
