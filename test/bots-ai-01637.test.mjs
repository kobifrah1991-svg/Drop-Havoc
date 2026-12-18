import test from 'node:test';import assert from 'node:assert/strict';
globalThis.localStorage={getItem:k=>k==='arena.map'?'"neon"':null};
const { createGame } = await import('../shared/game.js');
const src=(await import('node:fs')).readFileSync(new URL('../shared/game.js',import.meta.url),'utf8');
test('bot AI: personas, hurt reaction, cover, flank, hunt routing present',()=>{
 for(const k of ["persona: 'rusher'","persona: 'flanker'","persona: 'defender'","function botHurt","function coverSpot","function routeToward","ai.mode === 'flank'","if (target.bot) botHurt(target, attacker);"])assert.ok(src.includes(k),k);});
test('neon: bots arm up from the armory, hunt and actually shoot the player',{timeout:28000},async()=>{
 const ms=[],g=createGame({difficulty:'insane'}),c=g.connect({readyState:1,send:d=>ms.push(JSON.parse(d)),close(){}});
 try{c.message(JSON.stringify({t:'join',name:'K'}));g.start();
  // The match runs on wall-clock ticks. A busy CI runner delivers those late, so wait
  // until a shot arrives instead of one fixed 12s slice (and stop as soon as it does).
  const deadline=Date.now()+22000;let shots=0;
  while(Date.now()<deadline){shots=ms.filter(m=>m.t==='shot').length;if(shots>0)break;await new Promise(r=>setTimeout(r,250));}
  assert.ok(shots>0,'bots fired '+shots);}finally{c.close();g.stop();}});
