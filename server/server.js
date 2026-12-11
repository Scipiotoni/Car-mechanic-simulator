'use strict';
// Blueprint Garage — the online server. Everyone connects to this one server: a lobby with chat, rooms, and live races.
// It never serves the game itself (the game stays on GitHub Pages, so saves stay where they are); a visit to / is sent there.
// No dependencies: Node's http server plus a small WebSocket implementation (RFC 6455, text frames only).
const http = require('http'), crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const GAME_URL = process.env.GAME_URL || 'https://scipiotoni.github.io/Car-mechanic-simulator/';
// browsers send an Origin header: only pages from these places may connect ("*" allows any)
const ORIGINS = (process.env.ORIGINS || 'https://scipiotoni.github.io,http://localhost,http://127.0.0.1').split(',').map(s => s.trim()).filter(Boolean);
const MAX_MSG = 96 * 1024, MAX_ROOM = 6, KEEP_RESULTS = 6 * 3600e3, MAX_CLIENTS = +process.env.MAX_CLIENTS || 400;

const clients = new Map(), rooms = new Map(), results = new Map(), chat = [];
let seq = 1;
const uid = p => p + (seq++).toString(36) + crypto.randomBytes(3).toString('hex');
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi, d = 0) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

// ---------------- WebSocket plumbing ----------------
function frame(op, payload) {
  const len = payload.length; let h;
  if (len < 126) h = Buffer.from([0x80 | op, len]);
  else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(len, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(len, 6); }
  return Buffer.concat([h, payload]);
}
function raw(c, op, payload) { if (!c.dead && c.socket.writable) c.socket.write(frame(op, payload)); }
function send(c, obj) {
  if (c.dead) return;
  if (c.socket.writableLength > 2 * 1024 * 1024) { kill(c); return; } // hopelessly behind: drop them
  raw(c, 1, Buffer.from(JSON.stringify(obj)));
}
function kill(c, code = 1000) {
  if (c.dead) return; c.dead = true;
  try { const b = Buffer.alloc(2); b.writeUInt16BE(code, 0); c.socket.write(frame(8, b)); } catch (e) { }
  try { c.socket.end(); setTimeout(() => c.socket.destroy(), 1000); } catch (e) { }
  gone(c);
}
function onData(c, d) {
  c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
  while (c.buf.length >= 2 && !c.dead) {
    const b0 = c.buf[0], b1 = c.buf[1], fin = b0 & 0x80, op = b0 & 0x0f;
    if (!(b1 & 0x80)) return kill(c, 1002); // a client must mask its frames
    let len = b1 & 0x7f, off = 2;
    if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (c.buf.length < 10) return; if (c.buf.readUInt32BE(2)) return kill(c, 1009); len = c.buf.readUInt32BE(6); off = 10; }
    if (len > MAX_MSG) return kill(c, 1009);
    if (c.buf.length < off + 4 + len) return; // wait for the rest
    const mask = c.buf.subarray(off, off + 4), data = Buffer.from(c.buf.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
    c.buf = c.buf.subarray(off + 4 + len);
    if (op === 8) return kill(c);
    if (op === 9) { raw(c, 10, data); continue; }
    if (op === 10) { c.alive = true; continue; }
    if (op === 0) { if (!c.frag) return kill(c, 1002); c.frag.push(data); c.fragN += len; if (c.fragN > MAX_MSG) return kill(c, 1009); if (fin) { const all = Buffer.concat(c.frag); c.frag = null; onText(c, all.toString('utf8')); } continue; }
    if (op === 1) { if (fin) onText(c, data.toString('utf8')); else { c.frag = [data]; c.fragN = len; } continue; }
    if (op === 2) continue; // binary: not used
    return kill(c, 1002);
  }
}
function originOk(o) {
  if (ORIGINS.includes('*')) return true;
  if (!o) return true; // not a browser (tests, tools): nothing to protect against
  return ORIGINS.some(a => o === a || o.startsWith(a + ':') || o.startsWith(a + '/'));
}

// ---------------- the lobby ----------------
const pub = c => ({ id: c.id, name: c.name, room: c.room || null });
const playerList = () => [...clients.values()].filter(c => c.name).map(pub);
const wagerTxt = w => w.kind === 'cash' ? 'cash' : w.kind === 'pink' ? 'pink' : 'none';
function roomPub(r) {
  return { id: r.id, host: r.host, track: r.track, laps: r.laps, wager: r.wager, max: r.max, state: r.state,
    players: r.players.map(id => { const c = clients.get(id); return { id, name: c ? c.name : '?', ready: !!r.ready[id], car: r.info[id] || null }; }) };
}
const roomList = () => [...rooms.values()].map(roomPub);
function everyone(obj) { for (const c of clients.values()) if (c.name) send(c, obj); }
function members(r, obj, except) { for (const id of r.players) { const c = clients.get(id); if (c && c.id !== except) send(c, obj); } }
function lobbyChanged() { everyone({ t: 'rooms', rooms: roomList() }); }
function roomChanged(r) { members(r, { t: 'room', room: roomPub(r) }); lobbyChanged(); }
function say(text, from) { const m = { t: 'chat', name: from ? from.name : null, text, at: Date.now() }; chat.push(m); if (chat.length > 40) chat.shift(); everyone(m); }

function leave(c) {
  const r = c.room && rooms.get(c.room); c.room = null; if (!r) return;
  r.players = r.players.filter(id => id !== c.id); delete r.ready[c.id]; delete r.info[c.id];
  if (r.state === 'race' && r.race && !r.race.done[c.id]) { r.race.done[c.id] = { dnf: true }; members(r, { t: 'fin', id: c.id, dnf: true }); checkEnd(r); }
  if (!r.players.length) { clearTimeout(r.race && r.race.timer); clearTimeout(r.race && r.race.late); rooms.delete(r.id); lobbyChanged(); return; }
  if (r.host === c.id) r.host = r.players[0];
  roomChanged(r);
}
function gone(c) {
  if (!clients.has(c.id)) return;
  leave(c); clients.delete(c.id);
  if (c.name) everyone({ t: 'players', players: playerList() });
}

// ---------------- races ----------------
function startRace(r) {
  const id = uid('r'), grid = [...r.players].sort(() => Math.random() - 0.5);
  r.state = 'race'; r.race = { id, at: Date.now() + 5000, grid, done: {}, cars: {} };
  for (const pid of grid) r.race.cars[pid] = r.cars[pid];
  const msg = { t: 'race.start', id, at: r.race.at, track: r.track, laps: r.laps, wager: r.wager, grid: grid.map(pid => { const c = clients.get(pid); return { id: pid, name: c ? c.name : '?', car: r.cars[pid] }; }) };
  members(r, msg);
  r.race.timer = setTimeout(() => endRace(r), (r.laps * 5 + 3) * 60e3); // nobody drives for ever
  lobbyChanged();
}
function checkEnd(r) {
  const R = r.race; if (!R || R.over) return;
  const live = R.grid.filter(pid => clients.has(pid) && r.players.includes(pid));
  if (live.every(pid => R.done[pid])) return endRace(r);
  if (!R.late && Object.values(R.done).some(d => !d.dnf)) R.late = setTimeout(() => endRace(r), 90e3); // the first car home: the rest have 90 s
}
function endRace(r) {
  const R = r.race; if (!R || R.over) return; R.over = true; clearTimeout(R.timer); clearTimeout(R.late);
  const names = {}; for (const g of R.grid) { const c = clients.get(g); names[g] = c ? c.name : '?'; }
  const fin = R.grid.filter(pid => R.done[pid] && !R.done[pid].dnf).sort((a, b) => R.done[a].at - R.done[b].at);
  const order = [...fin.map(pid => ({ id: pid, name: names[pid], time: R.done[pid].time })), ...R.grid.filter(pid => !fin.includes(pid)).map(pid => ({ id: pid, name: names[pid], time: null }))];
  const res = { t: 'race.result', id: R.id, track: r.track, laps: r.laps, wager: r.wager, n: R.grid.length, order };
  if (r.wager.kind === 'pink' && R.grid.length === 2 && fin.length) { const win = fin[0], lose = R.grid.find(p => p !== win); res.pink = { win, lose, car: R.cars[lose] }; }
  results.set(R.id, { at: Date.now(), res });
  for (const pid of R.grid) { const c = clients.get(pid); if (c) send(c, res); }
  r.state = 'lobby'; r.race = null; r.ready = {};
  if (rooms.has(r.id)) roomChanged(r); else lobbyChanged();
}
setInterval(() => { const now = Date.now(); for (const [k, v] of results) if (now - v.at > KEEP_RESULTS) results.delete(k); }, 10 * 60e3).unref();

// ---------------- messages ----------------
function carOk(car) {
  if (!car || typeof car !== 'object' || typeof car.m !== 'string' || !car.parts || typeof car.parts !== 'object') return false;
  return JSON.stringify(car).length <= 64 * 1024;
}
function onText(c, s) {
  const now = Date.now();
  if (now - c.win > 1000) { c.win = now; c.n = 0; }
  if (++c.n > 80) return; // more than 80 messages a second: ignore the excess
  let m; try { m = JSON.parse(s); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  if (!c.name && m.t !== 'hello' && m.t !== 'ping') return;
  const r = c.room && rooms.get(c.room);
  switch (m.t) {
    case 'hello': {
      const first = !c.name; c.name = clean(m.name, 20) || 'Driver ' + c.id.slice(-3);
      c.v = Math.round(num(m.v, 1, 99, 1)); // which game version: a car only travels between players whose games know the same cars
      send(c, { t: 'welcome', id: c.id, name: c.name, now: Date.now(), players: playerList(), rooms: roomList(), chat });
      if (Array.isArray(m.pend)) for (const id of m.pend.slice(0, 20)) { const k = results.get(String(id)); send(c, k ? { ...k.res, late: true } : { t: 'race.unknown', id: String(id) }); }
      everyone({ t: 'players', players: playerList() });
      if (first) say(c.name + ' is online');
      break;
    }
    case 'ping': send(c, { t: 'pong', c: m.c, s: Date.now() }); break;
    case 'chat': {
      const text = clean(m.text, 200); if (!text) break;
      if (now - (c.chatAt || 0) < 700) break; c.chatAt = now;
      say(text, c); break;
    }
    case 'create': {
      if (r) leave(c);
      const kind = ['none', 'cash', 'pink'].includes(m.wager && m.wager.kind) ? m.wager.kind : 'none';
      const track = /^[a-z]{2,14}$/.test(m.track) ? m.track : 'harbour';
      const room = { id: uid('m'), host: c.id, track, laps: Math.round(num(m.laps, 1, 5, 2)), wager: { kind, amt: kind === 'cash' ? Math.round(num(m.wager.amt, 10, 1e6, 100)) : 0 }, max: kind === 'pink' ? 2 : MAX_ROOM, state: 'lobby', players: [c.id], ready: {}, info: {}, cars: {} };
      rooms.set(room.id, room); c.room = room.id; roomChanged(room); everyone({ t: 'players', players: playerList() });
      break;
    }
    case 'join': {
      const room = rooms.get(String(m.id));
      if (!room) { send(c, { t: 'err', msg: 'That room has closed' }); break; }
      if (room.state !== 'lobby') { send(c, { t: 'err', msg: 'That race has already started' }); break; }
      if (room.players.length >= room.max) { send(c, { t: 'err', msg: 'That room is full' }); break; }
      if (r) leave(c);
      room.players.push(c.id); c.room = room.id; roomChanged(room); everyone({ t: 'players', players: playerList() });
      break;
    }
    case 'leave': if (r) { leave(c); send(c, { t: 'room', room: null }); everyone({ t: 'players', players: playerList() }); } break;
    case 'ready': {
      if (!r || r.state !== 'lobby') break;
      if (m.on) {
        if (!carOk(m.car)) { send(c, { t: 'err', msg: 'Your car could not be sent' }); break; }
        r.cars[c.id] = m.car; r.info[c.id] = { m: clean(m.car.m, 20), n: clean(m.info && m.info.n, 40), hp: Math.round(num(m.info && m.info.hp, 0, 5000)) }; r.ready[c.id] = true;
      } else { r.ready[c.id] = false; }
      roomChanged(r); break;
    }
    case 'start': {
      if (!r || r.host !== c.id || r.state !== 'lobby') break;
      if (r.players.length < 2) { send(c, { t: 'err', msg: 'You need at least one other driver' }); break; }
      if (!r.players.every(id => r.ready[id])) { send(c, { t: 'err', msg: 'Not everyone is ready' }); break; }
      if (r.wager.kind === 'pink' && new Set(r.players.map(id => (clients.get(id) || {}).v || 1)).size > 1) { members(r, { t: 'err', msg: 'One of you has an older version of the game open. Reload the page, then race for pink slips.' }); break; }
      startRace(r); break;
    }
    case 'st': { // where my car is: passed on to the others in the race
      if (!r || r.state !== 'race' || !r.race) break;
      const o = { t: 'st', id: c.id, x: num(m.x, -1e5, 1e5), z: num(m.z, -1e5, 1e5), y: num(m.y, -50, 50), h: num(m.h, -10, 10), v: num(m.v, -100, 200), st: num(m.st, -2, 2), cr: Math.round(num(m.cr, 0, 99)), f: num(m.f, 0, 1e5) };
      members(r, o, c.id); break;
    }
    case 'fin': case 'retire': {
      if (!r || r.state !== 'race' || !r.race || r.race.done[c.id]) break;
      const R = r.race, dnf = m.t === 'retire', time = num(m.time, 0, 3600, 0), sinceGo = (now - R.at) / 1000;
      if (!dnf && (sinceGo < 5 || time < 5)) break; // too soon to be a real lap: ignore
      R.done[c.id] = dnf ? { dnf: true } : { at: now, time };
      members(r, { t: 'fin', id: c.id, time: dnf ? null : time, dnf }); checkEnd(r); break;
    }
  }
}

// ---------------- http ----------------
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true, players: playerList().length, rooms: rooms.size })); return; }
  res.writeHead(302, { location: GAME_URL }); res.end(); // the game lives on GitHub Pages, with everyone's saves
});
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => { });
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket' || !originOk(req.headers.origin) || clients.size >= MAX_CLIENTS) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = { id: uid('p'), socket, buf: Buffer.alloc(0), frag: null, fragN: 0, name: null, room: null, alive: true, win: 0, n: 0, dead: false };
  clients.set(c.id, c);
  socket.on('data', d => onData(c, d));
  socket.on('close', () => { c.dead = true; gone(c); });
  socket.on('error', () => { c.dead = true; gone(c); });
  if (head && head.length) onData(c, head);
});
// keep connections alive through proxies, and drop the ones that have gone quiet
setInterval(() => { for (const c of clients.values()) { if (!c.alive) { kill(c, 1001); continue; } c.alive = false; raw(c, 9, Buffer.alloc(0)); } }, 25e3).unref();
server.listen(PORT, () => console.log('Blueprint Garage online server on port ' + PORT));
server._rooms = rooms; // for the tests
module.exports = server;
