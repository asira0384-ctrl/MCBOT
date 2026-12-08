'use strict';
require('./app/env').loadLocalEnv();
require('./diagnostics/join-journal').install(require('node:path').resolve(process.env.DATA_DIR||process.env.RAILWAY_VOLUME_MOUNT_PATH||'data')); 
const http=require('node:http');const path=require('node:path');const {Store}=require('../data/store');const {Manager}=require('./app/manager');const {startInvites}=require('../discord/bot/device-invites');
const {DeviceAccess}=require('./auth/device-access');
async function main(){const directory=require('../data/store').dataDirectory();const store=new Store(directory);console.log('データ保存先: '+directory);const manager=new Manager(store);manager.desktopOnly=true;manager.web=new(require('../web/server/web').WebControl)(manager);manager.web.deviceAccess=new DeviceAccess(directory);
 const discord=process.env.ASIRA_INVITE_DISCORD_TOKEN ? await startInvites(manager.web.deviceAccess) : null;
 manager.web.ready=()=>!discord||discord.isReady();
 const server=http.createServer((req,res)=>manager.web.handle(req,res));server.listen(830,'0.0.0.0',()=>manager.connectionKeeper.restore());
 let closing=false;const shutdown=async()=>{if(closing)return;closing=true;try{manager.web.close();await manager.shutdown();}finally{discord?.destroy();server.close();setTimeout(()=>process.exit(0),500).unref();}};process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
}
main().catch(e=>{console.error(e.message);process.exit(1);});
