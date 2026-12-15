// Usage: node load-test/local-audience.cjs [audience=300] [seconds=60] [shows=5]
// Only a new loopback listener and a throwaway SQLite store are used.
const {fork} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: wait} = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {io} = require('../client/node_modules/socket.io-client');
const {applyCueDelta, viewerSocketOptions, viewerStartDelay} = require('../client/src/lib/cue-delta.js');

async function serve(showCount) {
  // Start only the application's HTTP and socket handlers, without reading
  // credentials or loading the operator's persistent store.
  const Module = require('node:module');
  const filename = require.resolve('../server/src/server');
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const source = fs.readFileSync(filename, 'utf8');
  if (!/startServer\(\);\s*$/.test(source)) throw new Error('Unexpected application entry point');
  mod._compile(source.replace(/startServer\(\);\s*$/, `
    module.exports = async (showCount, key) => {
      const owner = {id:'local-test', username:'test', role:USER_ROLES.OPERATOR};
      users.set(owner.id, owner);
      const tokenHash = hashToken(key);
      authSessions.set(tokenHash,{tokenHash,userId:owner.id,expiresAt:Date.now()+86400000});
      let show;
      for (let j=0; j<showCount; j++) {
        show = createSessionRecord(owner.id);
        show.languages.push({id:'en',name:'English',code:'en'});
        show.cells[0].lines = Array.from({length:1000}, (_, i) => createLineRecord({
          id:'cue'+i, role:i%2?'阿美':'小明', text:'我昨天晚上一直在等你，你怎麼現在才來？'+i,
          translations:{en:'I waited for you all evening. Why did you only just arrive? '+i},
        }));
        syncSelectedCellLines(show);
        for (let k=1; k<3; k++) show.cells.push(createCellDefinition({name:'場次'+k,lines:show.lines},k));
        sessions.set(show.id, ensureSessionStructure(show));
      }
      await persistApplicationStore({throwOnError:true});
      server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port, cookie:AUTH_COOKIE_NAME+'='+key,
        sessionId:show.id, cellId:show.selectedCellId, viewerToken:show.cells[0].viewerToken, projectorToken:show.projectorToken}));
    };
  `), filename);
  process.on('disconnect', () => process.exit());
  await mod.exports(showCount, require('node:crypto').randomUUID());
}

function summarize(times) {
  times.sort((a,b) => a-b);
  const at = p => times[Math.ceil(p * times.length)-1] ?? null;
  return {count:times.length, medianMs:at(.5), p95Ms:at(.95), maxMs:at(1)};
}

async function simulate({port,cookie,sessionId,cellId,viewerToken,projectorToken}, count, seconds) {
  const base = 'http://127.0.0.1:' + port;
  const control = io(base, {forceNew:true, extraHeaders:{Cookie:cookie}});
  const projector = io(base, {forceNew:true});
  const ready = Promise.all([once(control,'control:update'),once(projector,'projector:update')]);
  control.on('connect', () => control.emit('join',{sessionId,role:'control',controlPositionPatches:true}));
  projector.on('connect', () => projector.emit('join',{projectorToken,role:'projector'}));
  await ready;
  const deliveries = [], samples = [];
  const viewers = Array.from({length:count}, () => ({}));
  let disconnects = 0, invalid = 0, expired = 0, failures = 0, sent = 0, totalBytes = 0;
  control.on('control:load', report => samples.push(report));
  const stop = viewer => {
    clearInterval(viewer.timer);
    clearTimeout(viewer.expiry);
    viewer.socket?.removeAllListeners();
    viewer.socket?.disconnect();
  };
  function connect(viewer, recovering) {
    stop(viewer);
    const started = Date.now();
    const socket = viewer.socket = io(base, {...viewerSocketOptions,forceNew:true});
    return new Promise(resolve => {
      let previous;
      const renew = at => {
        clearTimeout(viewer.expiry);
        viewer.expiry = setTimeout(() => { expired++; }, Math.max(0, at+15000-Date.now()));
      };
      const check = () => {
        if (!socket.connected) return;
        const at = Date.now();
        socket.timeout(5000).emit('public:check',(error,result) => {
          if (viewer.socket === socket && !error && result?.active) renew(at);
        });
      };
      renew(started);
      viewer.timer = setInterval(check,5000);
      socket.on('connect', () => {
        socket.emit('join',{role:'prompter',viewerToken,followOnly:true,cueDeltas:true});
        socket.emit('viewer:live-language',{languageCode:'source'});
        check();
      });
      socket.on('disconnect', () => {disconnects++;});
      function receive(payload) {
        if (!payload?.cueWindow || payload.line?.id !== 'cue'+payload.currentIndex) { invalid++; return; }
        previous = payload;
        resolve(Date.now()-started);
        if (viewer.expected === payload.currentIndex) {
          deliveries.push(Date.now()-viewer.at);
          viewer.expected = null;
        }
      }
      socket.on('prompter:update', receive);
      socket.on('prompter:delta', patch => {
        const frame = applyCueDelta(previous, patch);
        totalBytes += Buffer.byteLength(JSON.stringify(patch));
        receive(frame);
      });
      setTimeout(() => socket.connect(), viewerStartDelay(recovering));
    });
  }
  const enter = async recovering => summarize(await Promise.all(viewers.map(v => connect(v,recovering))));
  const initial = await enter(false);
  console.log({initial});
  for (let i=0; i<seconds; i++) {
    const index = 1 + (i % 999);
    const at = Date.now();
    for (const v of viewers) {v.at = at; v.expected = index;}
    sent++;
    control.timeout(2000).emit('setCurrentIndex',{sessionId,cellId,index,lineId:'cue'+index,connectionId:control.id},
      (error, result) => {if (error || !result?.ok) failures++;});
    await wait(1000);
    if (sent%30===0) console.log({sent, received:deliveries.length, disconnects, expired, load:samples.at(-1)});
  }
  await wait(1200);
  const reconnect = await enter(true);
  viewers.forEach(stop);
  control.disconnect();
  projector.disconnect();
  console.log({reconnect, expected:sent*count, received:summarize(deliveries), totalDeltaBytes:totalBytes,
    invalid, expired, disconnects, failures, warnings:samples.filter(sample => sample.warning).length});
  if (invalid || expired || disconnects || failures || deliveries.length !== sent*count) process.exitCode = 1;
}

async function main() {
  const [count=300,seconds=60,shows=5] = process.argv.slice(2).map(Number);
  if (![count,seconds,shows].every(x => Number.isSafeInteger(x) && x>0) || count>500 || shows>10 || seconds>14400)
    throw new Error('Expected 1–500 viewers, 1–14400 seconds, 1–10 shows');
  if (process.send) return serve(shows);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'subtitle-local-audience-'));
  const child = fork(__filename,process.argv.slice(2),{env:{SUBTITLE_MACHINE_DATA_DIR:tmp,NODE_ENV:'test',PATH:process.env.PATH}});
  const timeout = setTimeout(() => {console.error('Test timeout'); child.kill(); process.exit(1);},(seconds+90)*1000);
  try {
    const [config] = await once(child,'message');
    await simulate(config,count,seconds);
  } finally {
    clearTimeout(timeout);
    child.disconnect();
    await once(child,'exit');
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
main().catch(error => {console.error(error);process.exit(1);});
