import('../dist/assistants/claude-bridge.js').then(module =>
  module.runClaudeBridge(process.argv[2], process.argv.slice(3))
).catch(error => { console.error(error.message); process.exitCode = 1; });
