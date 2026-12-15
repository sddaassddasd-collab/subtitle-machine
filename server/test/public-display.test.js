const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const http = require('node:http');
const {Readable, Duplex} = require('node:stream');
process.env.DATABASE_URL = '';
process.env.SUBTITLE_MACHINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitle-public-test-'));
process.env.DEEPGRAM_API_KEY = '';
process.env.OPENAI_API_KEY = '';

// Real server payloads, HTTP authorization and socket handlers; no startup,
// operator store, listening port, recording processing or provider calls.
function fixture() {
  const filename = require.resolve('../src/server');
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(fs.readFileSync(filename, 'utf8').replace(/startServer\(\);\s*$/, `
    module.exports = () => {
      const session = createSessionRecord('public-display-owner');
      users.set(session.ownerUserId,{id:session.ownerUserId,role:USER_ROLES.OPERATOR});
      const tokenHash=hashToken('display-test');
      authSessions.set(tokenHash,{tokenHash,userId:session.ownerUserId,expiresAt:Date.now()+60000});
      session.cells[0].lines = Array.from({length:1000}, (_,i) => createLineRecord({id:'cue-'+i,text:'台詞'+i,
        role:'說書人', music:i===5, musicText:'演奏開始', type:i===4?'direction':'dialogue', translations:{en:'Line '+i}}));
      session.languages.push({id:'en',name:'English',code:'en'});
      syncSelectedCellLines(session); sessions.set(session.id,session);
      ensureSessionStructure(session);
      session.currentIndex=5;
      const other = createCellDefinition({id:'second-scene',lines:session.lines},1); session.cells.push(other);
      persistSession=()=>{};scheduleViewerDemandBroadcast=()=>{};
      const broadcasts=[], acknowledgements=[];
      emitLatestRoomState=(room,event,payload)=>broadcasts.push({room,event,payload});
      handleAutoFollowDisplayAck=(...args)=>acknowledgements.push(args);
      function connect(id='public-socket') {
        const handlers=new Map(), events=[];
        const socket={id,data:{},client:{writeToEngine(){}},handshake:{headers:{}},on:(name,handler)=>handlers.set(name,handler),emit:(name,payload)=>events.push({name,payload}),
          join(room){let members=io.sockets.adapter.rooms.get(room);if(!members)io.sockets.adapter.rooms.set(room,members=new Set());members.add(id);},
          leave(room){io.sockets.adapter.rooms.get(room)?.delete(id);}};
        io.sockets.sockets.set(id,socket);io.listeners('connection')[0](socket);
        return {socket,events,send:(name,payload)=>handlers.get(name)(payload)};
      }
      return {app,session,other,connect,broadcasts,acknowledgements,
        cookie:AUTH_COOKIE_NAME+'=display-test',snapshot:()=>pushSessionHistory(session),
        stored:()=>ensureSessionStructure(serializeSessionForStorage(session)),
        hasRoom:(room,id)=>io.sockets.adapter.rooms.get(room)?.has(id) || false,
        payload:(cellId,options)=>getViewerPayload(session,cellId,options),
        broadcast:()=>broadcastViewerState(session.id),
        live:stream=>{transcriptionStreams.set(session.id,stream);return broadcastLiveTranscriptionState(session.id,stream);},
        dispose(){referenceRuntime.dispose();for(const timer of latestRoomStateKeyframes.values())clearTimeout(timer);}};
    };
  `),filename);
  return loaded.exports();
}
async function request(app,route,{cookie='',body,method=body?'POST':'GET'}={}) {
  const bytesIn=body ? Buffer.from(JSON.stringify(body)) : null;
  const req=Readable.from(bytesIn ? [bytesIn] : []);
  const headers={cookie,'content-type':'application/json','content-length':String(bytesIn?.length || 0)};
  Object.assign(req,{method,url:route,originalUrl:route,headers,httpVersion:'1.0',httpVersionMajor:1,httpVersionMinor:0});
  const chunks=[],socket=new Duplex({read(){},write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});
  socket.remoteAddress='127.0.0.1';req.socket=socket;req.connection=socket;
  const res=new http.ServerResponse(req);res.assignSocket(socket);
  const done=new Promise((resolve,reject)=>{res.on('finish',resolve);res.on('error',reject);});
  app.handle(req,res);await done;
  const bytes=Buffer.concat(chunks);return {status:res.statusCode,cache:res.getHeader('cache-control'),payload:JSON.parse(bytes.subarray(bytes.indexOf('\r\n\r\n')+4).toString())};
}

test('public HTTP prompter uses the scene token, exposes bounded context and shares music with viewer',async t=>{
  const f=fixture();t.after(()=>f.dispose());
  const route='/api/viewer/'+f.session.cells[0].viewerToken;
  const viewer=await request(f.app,route),prompter=await request(f.app,route+'?followOnly=1&includeLines=1');
  assert.equal(prompter.status,200);assert.equal(viewer.status,200);
  assert.equal(viewer.payload.lines,undefined);assert.equal(viewer.payload.cueWindow,undefined);
  assert.equal(prompter.payload.lines,undefined);assert.equal(prompter.payload.currentIndex,5);
  assert.deepEqual(prompter.payload.cueWindow.lines.map(l=>l.id),['cue-3','cue-4','cue-5','cue-6','cue-7','cue-8','cue-9','cue-10','cue-11']);
  assert.equal(prompter.payload.line.id,viewer.payload.line.id);
  assert.equal(prompter.payload.musicActive,true);assert.equal(prompter.payload.musicText,'演奏開始');
  assert.equal(prompter.payload.musicActive,viewer.payload.musicActive);
  assert.equal(prompter.payload.cueWindow.lines[1].type,'direction');
  assert.equal(f.payload(null,{followOnly:true}).lines,undefined);
  assert.equal((await request(f.app,route+'?includeLines=1')).payload.lines.length,1000);
  assert.equal((await request(f.app,'/api/session/'+f.session.id)).status,401);
});

test('hidden, inactive and live states expose no nearby script; edges of the script are bounded',t=>{
  const f=fixture();t.after(()=>f.dispose());
  const options={followOnly:true};
  const waiting=f.payload(f.other.id,options);assert.equal(waiting.source,'waiting');assert.equal(waiting.line,null);assert.equal(waiting.cueWindow,undefined);assert.equal(waiting.lines,undefined);
  f.session.displayEnabled=false;
  const hidden=f.payload(null,options);assert.equal(hidden.musicActive,false);assert.equal(hidden.cueWindow,undefined);assert.equal(hidden.line,null);
  f.session.displayEnabled=true;f.session.captionMode='live';
  const live=f.payload(null,options);assert.equal(live.source,'transcription');assert.equal(live.cueWindow,undefined);assert.equal(live.musicActive,false);
  f.session.captionMode='script';f.session.musicEffectEnabled=false;assert.equal(f.payload(null,options).musicActive,false);
  f.session.currentIndex=0;assert.deepEqual(f.payload(null,options).cueWindow.lines.map(l=>l.id),['cue-0','cue-1','cue-2','cue-3','cue-4','cue-5','cue-6']);
  f.session.currentIndex=999;assert.deepEqual(f.payload(null,options).cueWindow.lines.map(l=>l.id),['cue-997','cue-998','cue-999']);
});

test('the same public socket switches rooms and roles without controlling the cue; broadcasts follow the selected mode',t=>{
  const f=fixture();t.after(()=>f.dispose());const client=f.connect();
  const join=role=>client.send('join',{role,viewerToken:f.session.cells[0].viewerToken,followOnly:true});
  join('viewer');const viewerRoom=client.socket.data.viewerRoom;
  assert.equal(client.events.at(-1).name,'viewer:update');assert.equal(client.events.at(-1).payload.cueWindow,undefined);
  join('prompter');const prompterRoom=client.socket.data.viewerRoom;
  assert.notEqual(prompterRoom,viewerRoom);assert.match(prompterRoom,/^prompter-follow:/);
  assert.equal(client.socket.data.publicRole,'prompter');assert.equal(client.events.at(-1).payload.lines,undefined);
  assert.equal(client.events.at(-1).payload.cueWindow.currentIndex,5);
  client.send('auto-follow:displayed',{decisionId:'test-cue'});
  assert.deepEqual(f.acknowledgements.at(-1),[f.session.id,'prompter','test-cue',f.session.cells[0].id]);
  f.session.currentIndex=6;f.broadcast();
  assert.equal(f.broadcasts.some(b=>b.room===viewerRoom),false);
  assert.equal(f.broadcasts.find(b=>b.room===prompterRoom).payload.cueWindow.currentIndex,6);
  client.send('viewer:live-language',{languageCode:'en'});
  assert.equal(client.events.at(-1).name,'prompter:update');assert.equal(client.events.at(-1).payload.lines,undefined);
  assert.equal(client.socket.data.liveTranslationLanguage,'en');
  join('viewer');assert.equal(client.socket.data.liveTranslationLanguage,'source');
  assert.equal(client.socket.data.viewerRoom,viewerRoom);assert.equal(f.session.currentIndex,6);
  client.send('join',{role:'control',sessionId:f.session.id});
  assert.equal(client.events.at(-1).name,'transcription:error');
  assert.equal(client.socket.data.publicRole,'viewer');
});

test('legacy prompter subscriptions still receive full lines while new ones receive bounded updates and live patches',t=>{
  const f=fixture();t.after(()=>f.dispose());const legacy=f.connect('old'),modern=f.connect('new');
  legacy.send('join',{role:'prompter',viewerToken:f.session.cells[0].viewerToken});
  modern.send('join',{role:'prompter',viewerToken:f.session.cells[0].viewerToken,followOnly:true});
  assert.equal(legacy.events.at(-1).payload.lines.length,1000);assert.equal(modern.events.at(-1).payload.lines,undefined);
  f.broadcast();
  assert.equal(f.broadcasts.find(b=>b.room===legacy.socket.data.viewerRoom).payload.lines.length,1000);
  assert.equal(f.broadcasts.find(b=>b.room===modern.socket.data.viewerRoom).payload.cueWindow.lines.length,9);
  f.session.captionMode='live';
  f.live({liveTranslationStreamId:'test-live',liveTranscriptionRevision:1,language:'zh-TW',completedFragments:[],draftByItemId:new Map(),mergedLineOverrides:new Map()});
  assert.ok(f.broadcasts.some(b=>b.room===modern.socket.data.viewerRoom&&b.event==='prompter:live-update'));
});

test('public browsing reads bounded cue pages from the active visible scene only', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const cell = f.session.cells[0];
  const url = '/api/viewer/' + cell.viewerToken + '/cues';
  const query = start => `?cellId=${encodeURIComponent(cell.id)}&start=${start}`;
  assert.equal((await request(f.app, url + query(-5))).status, 400);
  assert.equal((await request(f.app, url + '?cellId=other&start=10')).status, 409);
  const first = await request(f.app, url + query(0));
  assert.equal(first.status, 200);
  assert.equal(first.payload.cellId, cell.id);
  assert.equal(first.payload.total, 1000);
  assert.equal(first.payload.lines.length, 24);
  assert.equal(first.payload.lines[4].type, 'direction');
  assert.equal(first.payload.lines[5].music, true);
  assert.equal(first.payload.lines[5].translations.en, 'Line 5');
  const last = await request(f.app, url + query(990));
  assert.equal(last.payload.lines.length, 10);
  assert.equal(last.payload.lines.at(-1).id, 'cue-999');
  f.session.displayEnabled = false;
  assert.equal((await request(f.app, url + query(0))).status, 409);
  f.session.displayEnabled = true;
  f.session.captionMode = 'live';
  assert.equal((await request(f.app, url + query(0))).status, 409);
  f.session.captionMode = 'script';
  f.session.selectedCellId = f.other.id;
  assert.equal((await request(f.app, url + query(0))).status, 409);
});

test('ending stops every public channel, preserves content and prevents undo or reconnect from restoring access',async t=>{
  const f=fixture(); t.after(()=>f.dispose());
  const {session,cookie}=f;
  const root='/api/session/'+session.id;
  const post=(path,body={})=>request(f.app,root+path,{cookie,body});
  session.viewerAlias='show-night';
  const cell=session.cells[0], url='/api/viewer/'+cell.viewerToken;
  const clients=['viewer','prompter','legacy','waiting','projector'].map(name=>{
    const c=f.connect(name);
    const role=name==='projector'?'projector':name==='viewer'?'viewer':'prompter';
    const join=()=>c.send('join',{role,viewerToken:name==='waiting'?f.other.viewerToken:cell.viewerToken,
      projectorToken:session.projectorToken,followOnly:name==='prompter'});
    join();
    c.send('public:check',reply=>assert.equal(reply.active,true));
    return {...c,join,room:c.socket.data.viewerRoom || 'projector:'+session.id};
  });
  clients[0].send('viewer:live-language',{languageCode:'en'});
  const translationRoom='viewer-live:'+session.id+':en';
  assert.ok(f.hasRoom(translationRoom,'viewer'));
  assert.equal((await request(f.app,url)).cache,'no-store');
  assert.equal((await request(f.app,root+'/end',{body:{}})).status,401);
  f.snapshot();
  assert.equal((await post('/end')).status,200);
  assert.equal(session.status,'ended');
  assert.equal(f.stored().status,'ended');
  assert.equal(f.stored().lines[5].text,'台詞5');
  assert.equal(f.hasRoom(translationRoom,'viewer'),false);
  for(const c of clients) {
    assert.equal(c.events.at(-1).payload.reason,'ended');
    assert.equal(f.hasRoom(c.room,c.socket.id),false);
    c.send('public:check',reply=>assert.equal(reply.active,false));
    c.join();
    assert.equal(c.events.at(-1).payload.reason,'ended');
    assert.equal(c.events.at(-1).payload.lines,undefined);
  }
  assert.equal((await post('/display',{displayEnabled:true})).status,409);
  assert.equal((await post('/undo')).status,200);
  assert.equal(session.status,'ended');
  assert.equal(session.displayEnabled,false);
  for(const route of [url,url+'?includeLines=1',url+'?followOnly=1',url+'/cues?cellId='+cell.id+'&start=0',
    '/api/viewer/'+f.other.viewerToken,'/api/viewer/'+session.viewerToken,
    '/api/viewer-entry/show-night','/api/projector/'+session.projectorToken]) {
    const result=await request(f.app,route);
    assert.equal(result.status,410,route);
    assert.equal(result.cache,'no-store');
    assert.equal(result.payload.reason,'ended');
    assert.doesNotMatch(JSON.stringify(result.payload),/台詞/);
  }
  assert.equal((await post('/reopen')).status,400);
  assert.equal((await post('/reopen',{links:'reuse'})).status,200);
  assert.equal((await request(f.app,url)).payload.line.text,'台詞5');
  assert.equal((await request(f.app,'/api/viewer-entry/show-night')).status,200);
  assert.equal((await post('/reopen',{links:'rotate'})).status,409);
});

test('rotation invalidates every public link even after undo and requires valid tokens for new subscriptions',async t=>{
  const f=fixture(); t.after(()=>f.dispose());
  const {session,cookie}=f;
  const post=(path,body={})=>request(f.app,'/api/session/'+session.id+path,{cookie,body});
  session.viewerAlias='show-night';
  const old=[session.viewerToken,...session.cells.map(c=>c.viewerToken)];
  const projectorToken=session.projectorToken;
  f.snapshot();
  assert.equal((await post('/end')).status,200);
  assert.equal((await post('/reopen',{links:'rotate'})).status,200);
  const newToken=session.cells[0].viewerToken;
  assert.equal((await post('/undo')).status,200);
  assert.equal(f.stored().cells[0].viewerToken,newToken);
  for(const token of old) assert.equal((await request(f.app,'/api/viewer/'+token)).status,410);
  assert.equal((await request(f.app,'/api/projector/'+projectorToken)).status,410);
  assert.equal((await request(f.app,'/api/viewer-entry/show-night')).status,410);
  assert.equal((await request(f.app,'/api/viewer/'+newToken)).status,200);
  const c=f.connect();
  for(const role of ['viewer','prompter','projector']) {
    c.send('join',{role,sessionId:session.id});
    assert.match(c.events.at(-1).name,/:expired$/);
    c.send('join',{role,sessionId:session.id,viewerToken:old[1],projectorToken});
    assert.match(c.events.at(-1).name,/:expired$/);
  }
});

test('role colors follow the role across displays, scenes, editing history and backup import', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const {session, cookie} = f;
  const root = '/api/session/' + session.id;
  const change = (path, body, method = 'PUT') => request(f.app, root + path, {cookie, body, method});
  const role = '說書人', color = '#A9CEBA';
  const viewer = f.connect();
  viewer.send('join', {role: 'prompter', viewerToken: session.cells[0].viewerToken, followOnly: true});
  const saved = await change('/role-color', {role, color: color.toLowerCase()});
  assert.equal(saved.status, 200);
  assert.equal(saved.payload.session.roleColors[role], color);
  assert.equal(saved.payload.output.line.roleColor, color);
  assert.equal(f.stored().roleColors[role], color);
  const snapshot = f.broadcasts.at(-1).payload;
  assert.equal(snapshot.line.roleColor, color);
  assert.equal(snapshot.cueWindow.lines[2].roleColor, color);
  assert.equal(snapshot.cueWindow.lines[1].roleColor, undefined);
  assert.equal(snapshot.roleColors, undefined);
  session.selectedCellId = f.other.id;
  assert.equal(f.payload(f.other.id).line.roleColor, color);
  const renamed = await change('/roles/' + encodeURIComponent(role), {name: '旁白'});
  assert.deepEqual(renamed.payload.session.roleColors, {旁白: color});
  assert.equal(renamed.payload.output.line.role, '旁白');
  assert.equal(renamed.payload.output.line.roleColor, color);
  const backup = await request(f.app, root + '/backup', {cookie});
  const restored = await request(f.app, '/api/session/import', {cookie, body: backup.payload});
  assert.equal(restored.status, 201);
  assert.deepEqual(restored.payload.session.roleColors, {旁白: color});
  assert.equal(restored.payload.output.line.roleColor, color);
  const reset = await change('/role-color', {role: '旁白', color: null});
  assert.deepEqual(reset.payload.session.roleColors, {});
  assert.equal(reset.payload.output.line.roleColor, undefined);
  assert.equal((await change('/undo', {}, 'POST')).payload.output.line.roleColor, color);
  assert.equal((await change('/redo', {}, 'POST')).payload.output.line.roleColor, undefined);
  await change('/undo', {}, 'POST');
  const deleted = await change('/roles/' + encodeURIComponent('旁白'), undefined, 'DELETE');
  assert.deepEqual(deleted.payload.session.roleColors, {});
});

test('color changes require ownership, an existing role and a valid hex code or explicit reset', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const root = '/api/session/' + f.session.id;
  const put = (body, cookie = f.cookie) => request(f.app, root + '/role-color', {method: 'PUT', cookie, body});
  const role = '說書人';
  assert.equal((await put({role, color: '#ffee00'}, '')).status, 401);
  assert.equal((await put({role: '無此角色', color: '#ffee00'})).status, 404);
  for (const color of [undefined, '', '#afd', 'red', '#00ff00ff', ['#ffee00']]) {
    assert.equal((await put({role, color})).status, 400);
  }
  await request(f.app, root + '/roles', {cookie: f.cookie, body: {name: '__proto__'}});
  assert.equal((await put({role: '__proto__', color: '#ffee00'})).payload.session.roleColors.__proto__, '#FFEE00');
  const backup = await request(f.app, root + '/backup', {cookie: f.cookie});
  backup.payload.session.roleColors = {[role]: 'invalid', '無此角色': '#112233'};
  const restored = await request(f.app, '/api/session/import', {cookie: f.cookie, body: backup.payload});
  assert.deepEqual(restored.payload.session.roleColors, {});
});

test('ending one scene only expires its audience, including legacy and translation subscriptions', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const {session, cookie} = f;
  const [first, second] = session.cells;
  session.viewerAlias = 'tonight';
  const root = '/api/session/' + session.id;
  const post = (path, body = {}) => request(f.app, root + path, {cookie, body});
  const firstPath = '/cells/' + first.id;
  const firstUrl = '/api/viewer/' + first.viewerToken;
  const secondUrl = '/api/viewer/' + second.viewerToken;
  const subscribe = (id, options) => {
    const c = f.connect(id);
    c.join = () => c.send('join', options);
    c.join();
    c.room = c.socket.data.viewerRoom;
    return c;
  };
  const audience = [
    subscribe('single', {role: 'viewer', viewerToken: first.viewerToken}),
    subscribe('follow', {role: 'prompter', followOnly: true, viewerToken: first.viewerToken}),
    subscribe('legacy', {role: 'prompter', viewerToken: session.viewerToken}),
    subscribe('delta', {role: 'prompter', followOnly: true, cueDeltas: true, viewerToken: first.viewerToken}),
  ];
  audience[1].send('viewer:live-language', {languageCode: 'en'});
  const next = subscribe('next', {role: 'prompter', viewerToken: second.viewerToken});
  const projector = subscribe('projector', {role: 'projector', projectorToken: session.projectorToken});
  assert.equal(next.events.at(-1).payload.source, 'waiting');
  assert.equal(next.events.at(-1).payload.lines, undefined);
  assert.equal((await request(f.app, secondUrl + '?includeLines=1')).payload.lines, undefined);
  assert.equal((await request(f.app, root + firstPath + '/end', {body: {}})).status, 401);
  assert.equal((await post('/cells/missing/end')).status, 404);
  f.snapshot();
  const end = await post(firstPath + '/end');
  assert.equal(end.status, 200);
  assert.equal(end.payload.session.status, 'active');
  assert.ok(end.payload.session.cells[0].endedAt > 0);
  assert.equal(end.payload.session.cells[1].endedAt, null);
  assert.equal(end.payload.session.selectedCellId, first.id);
  assert.equal(end.payload.currentIndex, 5);
  assert.equal(end.payload.output.line.text, '台詞5');
  assert.equal(f.stored().cells[0].endedAt, end.payload.session.cells[0].endedAt);
  assert.equal(f.stored().legacyViewerCellId, first.id);
  assert.equal(f.hasRoom('viewer-live:' + session.id + ':en', 'follow'), false);
  for (const c of audience) {
    assert.equal(c.events.at(-1).name, 'viewer:expired');
    assert.equal(c.events.at(-1).payload.reason, 'ended');
    assert.equal(f.hasRoom(c.room, c.socket.id), false);
    c.send('public:check', reply => assert.equal(reply.active, false));
    c.join();
    assert.equal(c.events.at(-1).payload.reason, 'ended');
    assert.equal(c.socket.data.viewerSessionId, undefined);
  }
  for (const c of [next, projector]) {
    c.send('public:check', reply => assert.equal(reply.active, true));
    assert.ok(!c.events.some(e => e.name.endsWith(':expired')));
  }
  assert.equal((await request(f.app, '/api/projector/' + session.projectorToken)).status, 200);
  assert.equal((await post('/undo')).status, 200);
  assert.equal((await post(firstPath + '/select')).status, 409);
  for (const suffix of ['', '?includeLines=1', '?followOnly=1', '/cues?cellId=' + first.id + '&start=0']) {
    const result = await request(f.app, firstUrl + suffix);
    assert.equal(result.status, 410);
    assert.equal(result.payload.reason, 'ended');
    assert.doesNotMatch(JSON.stringify(result.payload), /台詞/);
  }
  assert.equal((await post('/cells/' + second.id + '/select')).status, 200);
  assert.equal((await request(f.app, secondUrl)).payload.line.text, '台詞0');
  assert.ok(f.broadcasts.some(b => b.room === next.room && b.payload.source === 'script'));
  assert.equal((await request(f.app, firstUrl)).status, 410);
  assert.equal((await request(f.app, '/api/viewer/' + session.viewerToken)).status, 410);
  assert.equal((await request(f.app, '/api/viewer-entry/tonight')).status, 410);
  assert.equal((await post(firstPath + '/reopen')).status, 200);
  assert.equal(session.selectedCellId, second.id);
  assert.equal((await request(f.app, firstUrl)).payload.source, 'waiting');
  assert.equal((await post(firstPath + '/select')).status, 200);
  assert.equal((await request(f.app, firstUrl)).payload.line.text, '台詞5');
  audience[1].join();
  assert.equal(audience[1].events.at(-1).name, 'prompter:update');
});

test('ending a waiting scene keeps the current scene live and survives a whole activity restart', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const {session, cookie} = f;
  const [active, waiting] = session.cells;
  const root = '/api/session/' + session.id;
  const post = (path, body = {}) => request(f.app, root + path, {cookie, body});
  const path = '/cells/' + waiting.id;
  const c = f.connect();
  c.send('join', {role: 'viewer', viewerToken: active.viewerToken});
  assert.equal((await post(path + '/end')).status, 200);
  assert.equal(c.events.at(-1).name, 'viewer:update');
  assert.equal((await request(f.app, '/api/viewer/' + active.viewerToken)).payload.line.text, '台詞5');
  assert.equal((await request(f.app, '/api/viewer/' + session.viewerToken)).status, 200);
  assert.equal((await post('/end')).status, 200);
  assert.equal((await post(path + '/reopen')).status, 409);
  assert.equal((await post('/reopen', {links: 'reuse'})).status, 200);
  assert.equal((await request(f.app, '/api/viewer/' + waiting.viewerToken)).status, 410);
  assert.equal((await post(path + '/reopen')).status, 200);
  assert.equal((await request(f.app, '/api/viewer/' + waiting.viewerToken)).payload.source, 'waiting');
});

test('active audience counts connections once and opening scripts restore as a separate program', async t => {
  const f = fixture(); t.after(() => f.dispose());
  const {session, cookie} = f;
  const root = '/api/session/' + session.id;
  const viewerToken = session.cells[0].viewerToken;
  const one = f.connect('one');
  one.send('join', {role: 'viewer', viewerToken});
  one.send('join', {role: 'prompter', viewerToken, followOnly: true});
  f.connect('two').send('join', {role: 'viewer', viewerToken});
  f.connect('waiting').send('join', {role: 'viewer', viewerToken: f.other.viewerToken});
  const state = (await request(f.app, root, {cookie})).payload;
  assert.equal(state.audienceCount, 2);
  assert.equal(state.showBackups.length, 1);
  assert.equal(state.showBackups[0].script, undefined);
  const url = root + '/show-backups/' + state.showBackups[0].id;
  assert.equal((await request(f.app, url)).status, 401);
  session.lines[0].text = '修改';
  const backup = await request(f.app, url, {cookie});
  assert.equal(backup.status, 200);
  assert.equal(backup.cache, 'no-store');
  assert.equal(backup.payload.session.sharedLines[0].text, '台詞0');
  assert.equal(backup.payload.session.cells[0].viewerToken, undefined);
  const restored = await request(f.app, '/api/session/import', {cookie, body: backup.payload});
  assert.equal(restored.status, 201);
  assert.notEqual(restored.payload.session.id, session.id);
  assert.equal(restored.payload.lines.length, 1000);
  assert.equal(restored.payload.lines[0].translations.en, 'Line 0');
  assert.deepEqual(restored.payload.showBackups, []);
});

test('delta joins share a bounded snapshot, while scene, revision and visibility remain isolated', t => {
  const f = fixture(); t.after(() => f.dispose());
  function subscribe(id, cell = f.session.cells[0]) {
    const client = f.connect(id);
    client.send('join', {role: 'prompter', viewerToken: cell.viewerToken, followOnly: true, cueDeltas: true});
    return client.events.at(-1).payload;
  }
  const lines = f.session.lines;
  const first = subscribe('first');
  assert.equal(first.cueWindow.lines.length, 9);
  assert.equal(first.transcription.transcriptionContext, undefined);
  assert.equal(subscribe('second'), first);
  assert.equal(f.session.lines, lines);
  assert.equal(subscribe('waiting', f.other).cueWindow, undefined);
  f.session.currentIndex++;
  f.broadcast();
  const next = subscribe('later');
  assert.notEqual(next, first);
  assert.equal(next.currentIndex, 6);
  f.session.displayEnabled = false;
  f.broadcast();
  const hidden = subscribe('hidden');
  assert.equal(hidden.source, 'hidden');
  assert.equal(hidden.cueWindow, undefined);
  assert.equal(hidden.lines, undefined);
});
