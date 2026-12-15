'use strict';
require('./app/env').loadLocalEnv();
const http = require('node:http');
const { Store, dataDirectory } = require('../data/store');
const { Manager } = require('./app/manager');
const { DeviceAccess } = require('./auth/device-access');
const { WebControl } = require('../web/server/web');

async function main() {
 const rawPort = process.env.PORT || '830';
 const port = Number(rawPort);
 if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) throw Error('PORTには1〜65535の整数を設定してください');
 const directory = dataDirectory();
 require('./diagnostics/join-journal').install(directory);
 const store = new Store(directory);
 console.log('データ保存先: ' + directory);
 const manager = new Manager(store);
 manager.desktopOnly = true;
 manager.atlas?.configureRecording(process.env);
 manager.web = new WebControl(manager);
 manager.web.deviceAccess = new DeviceAccess(directory);

 const server = http.createServer((req,res) => manager.web.handle(req,res));
 await new Promise((resolve,reject) => {
  server.once('error',reject);
  server.listen(port,'0.0.0.0',resolve);
 });
 console.log('LumisBot '+require('../package.json').version+' · HTTP listening on ' + port);
 let closing = false;
 async function shutdown() {
  if (closing) return;
  closing = true;
  manager.web.close();
  require('../model/chat/ai/lumis').close();
  server.close();
  try {
   await manager.shutdown();
  } catch (error) {
   console.error(error);
   process.exitCode = 1;
  } finally {
   server.closeAllConnections();
  }
 }
 process.on('SIGTERM',shutdown);
 process.on('SIGINT',shutdown);
 await manager.connectionKeeper.restore();
}
main().catch(error => { console.error(error.message); process.exit(1); });
