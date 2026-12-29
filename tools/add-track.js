#!/usr/bin/env node
// Puts tracks made in the track editor (editor.html) into the game.
//   node tools/add-track.js my.track.json [more.track.json ...] [--html index.html] [--remove id]
// Each file is what the editor's "File" button saves, or the data of an upload. A track with the
// same id is replaced. A track in "replace" mode takes the place of the game track it was made from.
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const html = opt('--html') || path.join(__dirname, '..', 'index.html'), rm = [];
for (let r; (r = opt('--remove'));) rm.push(r);
let s = fs.readFileSync(html, 'utf8');
const A = s.indexOf('const EDTRACKS = [\n'), B = s.indexOf('\n];', A);
if (A < 0 || B < 0) throw new Error('EDTRACKS not found in ' + html);
const head = s.slice(0, A + 'const EDTRACKS = [\n'.length), tail = s.slice(B + 1);
let lines = s.slice(head.length, B + 1).split('\n').filter(l => l.trim());
const idOf = l => (l.match(/^\s*\{"id":"([a-z_]+)"/) || [])[1];
const drop = id => { lines = lines.filter(l => idOf(l) !== id); };
for (const id of rm) { drop(id); console.log('removed', id); }
for (const f of args) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8')), t = j.format === 'cms-track' ? j.track : j;
  if (!t || !(Array.isArray(t.pts) || t.grid || t.lay)) throw new Error(f + ': not a track file');
  const id = String(t.id || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 14);
  if (id.length < 2) throw new Error(f + ': the track has no id');
  const def = { id, ...t }; def.id = id;
  if (j.mode === 'replace' && j.base) def.replaces = j.base;
  delete def.len;
  drop(id);
  const note = [def.n, j.author ? 'by ' + j.author : '', j.code ? 'upload ' + j.code : '', j.mode === 'replace' ? 'replaces ' + j.base : def.lay ? 'event on ' + def.lay : 'new'].filter(Boolean).join(' · ').replace(/\*\//g, '');
  lines.push('  ' + JSON.stringify(def) + ', // ' + note.replace(/\n/g, ' '));
  console.log('added', id, '(' + note + ')');
}
fs.writeFileSync(html, head + lines.map(l => l + '\n').join('') + tail);
