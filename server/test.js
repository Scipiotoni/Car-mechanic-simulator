'use strict';
// End-to-end check of the online server with two (and then three) clients: lobby, chat, a pink-slip room,
// a race with position updates, the result and the car changing hands, a late result after reconnecting,
// and the refusals (wrong origin, oversized frames). Run: node test.js
process.env.PORT = process.env.PORT || '18089';
const assert = require('assert'), net = require('net'), crypto = require('crypto');
const server = require('./server.js');
const URL0 = 'ws://127.0.0.1:' + process.env.PORT;

function client(name, origin) {
  const ws = new WebSocket(URL0, origin ? { headers: { origin } } : undefined), inbox = [], waiters = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); inbox.push(m); for (const w of [...waiters]) if (w.f(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } };
  const c = {
    ws, inbox, name,
    send: o => ws.send(JSON.stringify(o)),
    wait: (f, ms = 3000) => new Promise((res, rej) => { const hit = inbox.find(f); if (hit) { inbox.splice(inbox.indexOf(hit), 1); return res(hit); } const w = { f, res: m => { inbox.splice(inbox.indexOf(m), 1); clearTimeout(w.t); res(m); } }; w.t = setTimeout(() => rej(new Error(name + ': timed out waiting for ' + f + ' · inbox ' + JSON.stringify(inbox.map(m => m.t)))), ms); waiters.push(w); }),
    open: () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    close: () => new Promise(res => { ws.onclose = res; ws.close(); })
  };
  return c;
}
const car = (m, extra = 0) => ({ m, eng: 'i4_12', parts: { block: { t: 'block', tier: 0, c: 0.9 } }, col: '#ff0000', pad: 'x'.repeat(extra) });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => server.listening ? r() : server.on('listening', r));
  // two players come online
  const a = client('Ana'), b = client('Bo'); await a.open(); await b.open();
  a.send({ t: 'hello', name: 'Ana <script>' }); const wa = await a.wait(m => m.t === 'welcome');
  assert.strictEqual(wa.name, 'Ana script'); // no markup in names
  b.send({ t: 'hello', name: 'Bo' }); const wb = await b.wait(m => m.t === 'welcome');
  // clocks: ping and pong
  a.send({ t: 'ping', c: 123 }); const pg = await a.wait(m => m.t === 'pong'); assert.strictEqual(pg.c, 123); assert.ok(pg.s > 0);
  // chat reaches everyone
  b.send({ t: 'chat', text: 'hi all' }); const ch = await a.wait(m => m.t === 'chat' && m.text === 'hi all'); assert.strictEqual(ch.name, 'Bo');
  // a pink-slip room: two seats
  a.send({ t: 'create', track: 'downtown', laps: 2, wager: { kind: 'pink' } }); const ra = await a.wait(m => m.t === 'room' && m.room);
  assert.strictEqual(ra.room.max, 2); assert.strictEqual(ra.room.wager.kind, 'pink');
  const lst = await b.wait(m => m.t === 'rooms' && m.rooms.length === 1); const rid = lst.rooms[0].id;
  b.send({ t: 'join', id: rid }); await b.wait(m => m.t === 'room' && m.room && m.room.players.length === 2);
  // a third driver can't get in
  const x = client('Cy'); await x.open(); x.send({ t: 'hello', name: 'Cy' }); await x.wait(m => m.t === 'welcome');
  x.send({ t: 'join', id: rid }); assert.match((await x.wait(m => m.t === 'err')).msg, /full/);
  // start refused until both are ready; a big car (40 KB, sent in several frames by the client library) gets through
  a.send({ t: 'start' }); assert.match((await a.wait(m => m.t === 'err')).msg, /ready/);
  a.send({ t: 'ready', on: true, car: car('kosmo'), info: { n: 'Kosmo 1200', hp: 60 } });
  b.send({ t: 'ready', on: true, car: car('lynx', 40000), info: { n: 'Lynx', hp: 90 } });
  await a.wait(m => m.t === 'room' && m.room && m.room.players.every(p => p.ready));
  b.send({ t: 'start' }); await sleep(100); assert.ok(!a.inbox.some(m => m.t === 'race.start'), 'only the host starts');
  a.send({ t: 'start' });
  const sa = await a.wait(m => m.t === 'race.start'), sb = await b.wait(m => m.t === 'race.start');
  assert.strictEqual(sa.id, sb.id); assert.strictEqual(sa.grid.length, 2); assert.ok(sa.at > Date.now() + 3000);
  assert.strictEqual(sa.grid.find(g => g.id === wb.id).car.m, 'lynx');
  // positions go to the other driver only
  a.send({ t: 'st', x: 10, z: 2, h: 0.5, v: 20, st: 0.1, cr: 1, f: 30 });
  const st = await b.wait(m => m.t === 'st'); assert.strictEqual(st.id, wa.id); assert.strictEqual(st.x, 10);
  // finishing before the start is ignored; then Bo crosses the line first
  b.send({ t: 'fin', time: 1 }); await sleep(100); assert.ok(!a.inbox.some(m => m.t === 'fin'));
  // move the race clock on (the test can't wait 5 s for the lights)
  for (const r of server._rooms.values()) if (r.race) r.race.at -= 11000;
  b.send({ t: 'fin', time: 61.2 }); await a.wait(m => m.t === 'fin' && m.id === wb.id);
  // Ana's connection drops before she finishes: she is out, and the result is settled
  await a.close();
  const res = await b.wait(m => m.t === 'race.result');
  assert.strictEqual(res.order[0].id, wb.id); assert.strictEqual(res.order[1].time, null);
  assert.ok(res.pink && res.pink.win === wb.id && res.pink.lose === wa.id && res.pink.car.m === 'kosmo', 'the winner gets the loser\'s car');
  // Ana comes back: she learns the result she missed; an unknown race is reported as such
  const a2 = client('Ana again'); await a2.open(); a2.send({ t: 'hello', name: 'Ana', pend: [sa.id, 'r-nope'] });
  const late = await a2.wait(m => m.t === 'race.result'); assert.ok(late.late); assert.strictEqual(late.pink.lose, wa.id);
  await a2.wait(m => m.t === 'race.unknown' && m.id === 'r-nope');
  // pink slips only between the same game version: an older page would not know a newer car
  const d1 = client('Dee'), d2 = client('Eve'); await d1.open(); await d2.open();
  d1.send({ t: 'hello', name: 'Dee', v: 2 }); await d1.wait(m => m.t === 'welcome'); d2.send({ t: 'hello', name: 'Eve' }); await d2.wait(m => m.t === 'welcome');
  d1.send({ t: 'create', track: 'harbour', laps: 1, wager: { kind: 'pink' } }); const rd = await d1.wait(m => m.t === 'room' && m.room);
  d2.send({ t: 'join', id: rd.room.id }); await d1.wait(m => m.t === 'room' && m.room && m.room.players.length === 2);
  d1.send({ t: 'ready', on: true, car: car('c964'), info: { n: 'Porsche 911 Carrera (964)', hp: 250 } }); d2.send({ t: 'ready', on: true, car: car('kosmo'), info: { n: 'Lada 1200', hp: 60 } });
  await d1.wait(m => m.t === 'room' && m.room && m.room.players.every(p => p.ready));
  d1.send({ t: 'start' }); assert.match((await d2.wait(m => m.t === 'err')).msg, /older version/); await sleep(100); assert.ok(!d1.inbox.some(m => m.t === 'race.start'), 'no pink-slip race across versions');
  await d1.close(); await d2.close();
  // a page from another site may not connect
  const evil = client('evil', 'https://evil.example'); await assert.rejects(evil.open());
  // a frame that claims to be enormous gets the connection closed
  await new Promise((res, rej) => {
    const s = net.connect(+process.env.PORT, '127.0.0.1', () => s.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    let up = false; s.on('data', d => { if (!up && String(d).startsWith('HTTP/1.1 101')) { up = true; const h = Buffer.alloc(14); h[0] = 0x81; h[1] = 0x80 | 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(50 * 1024 * 1024, 6); s.write(h); } });
    s.on('close', () => up ? res() : rej(new Error('no upgrade'))); setTimeout(() => rej(new Error('not closed')), 3000);
  });
  // the http side: health check and the redirect to the game
  const hz = await (await fetch('http://127.0.0.1:' + process.env.PORT + '/health')).json(); assert.ok(hz.ok);
  const home = await fetch('http://127.0.0.1:' + process.env.PORT + '/', { redirect: 'manual' }); assert.strictEqual(home.status, 302); assert.match(home.headers.get('location'), /github\.io/);
  await b.close(); await x.close(); await a2.close();
  console.log('server test: all passed');
  server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
