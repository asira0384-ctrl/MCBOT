'use strict';

// Hold the hand until dispatch. Independent world updates can arrive out of order.
async function placeBatch(bot, positions, itemName, signal, options) {
 const results = [];
 for (const position of positions) {
  if (signal.aborted || bot.urgentOffhandPending) break;
  const item = bot.find(itemName);
  if (!item) break;
  let dispatched;
  const sent = new Promise(resolve => { dispatched = resolve; });
  const result = Promise.resolve().then(() => bot.place(position, item, signal, {
   timeout: options.timeout, beforeSend: () => options.guard(position), onDispatched: dispatched
  })).then(() => ({position, ok:true}), error => ({position, ok:false, reason:error.message}));
  results.push(result);
  await Promise.race([sent, result]);
 }
 return Promise.all(results);
}
module.exports={placeBatch};
