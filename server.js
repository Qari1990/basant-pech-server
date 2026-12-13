'use strict';
// Basant pech server: rooms of up to 6 rooftops, authoritative kite fights (pech), bots fill empty roofs.
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const TICK = 1 / 15;
const SLOTS = [[0, 0, 10], [-38, -12, 12], [38, -12, 11], [-70, -36, 13], [70, -36, 12], [0, -52, 15]];
const ANCH = SLOTS.map(([x, z, h]) => ({ x: x + .55, y: h + 1.6, z: z - .9 }));
const DORS = { saada: { hp: 100, cut: 1, spd: 1, len: 110 }, mazboot: { hp: 140, cut: .9, spd: .85, len: 100 }, halki: { hp: 78, cut: 1.28, spd: 1.18, len: 125 } };
const NAMES = ['Bhati Gate', 'Mochi Gate', 'Shah Alami', 'Gawalmandi', 'Anarkali', 'Ichhra', 'Mozang', 'Lohari Gate', 'Taxali Gate', 'Delhi Gate', 'Rang Mahal', 'Shadbagh'];
const PATS = ['halves', 'eye', 'moon', 'stripes', 'checks', 'chevron', 'tukkal'];
const COLS = ['#ffd21f', '#e8336d', '#1f8a4c', '#1e6fd9', '#ff7a1a', '#7b2fbf', '#ffffff', '#141414', '#18b6b0', '#c8102e'];
const TARGET_KITES = 4;

const rand = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => v < a ? a : v > b ? b : v, pick = a => a[(Math.random() * a.length) | 0];
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const num = (v, a, b, d) => (typeof v === 'number' && isFinite(v)) ? clamp(v, a, b) : d;
const clean = s => String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 14) || 'Khilari';

let nextId = 1, roomNo = 1;
const rooms = new Map();

function pos(k) { const a = ANCH[k.slot], c = Math.cos(k.ph); return { x: a.x + k.L * Math.sin(k.th) * c, y: a.y + k.L * Math.sin(k.ph), z: a.z - k.L * Math.cos(k.th) * c }; }
function segDist(p1, q1, p2, q2) {
  const d1 = { x: q1.x - p1.x, y: q1.y - p1.y, z: q1.z - p1.z }, d2 = { x: q2.x - p2.x, y: q2.y - p2.y, z: q2.z - p2.z }, r = { x: p1.x - p2.x, y: p1.y - p2.y, z: p1.z - p2.z };
  const dot = (u, v) => u.x * v.x + u.y * v.y + u.z * v.z;
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), c = dot(d1, r), b = dot(d1, d2), den = a * e - b * b;
  let s = den > 1e-6 ? clamp((b * f - c * e) / den, 0, 1) : 0, t = (b * s + f) / e;
  if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
  const P = { x: p1.x + d1.x * s, y: p1.y + d1.y * s, z: p1.z + d1.z * s }, Q = { x: p2.x + d2.x * t, y: p2.y + d2.y * t, z: p2.z + d2.z * t };
  return Math.hypot(P.x - Q.x, P.y - Q.y, P.z - Q.z);
}

function mkKite(o) {
  const d = DORS[o.dor] || DORS.saada;
  return Object.assign({ th: rand(-.3, .3), ph: .6, L: 26, al: 0, pull: false, hp: d.hp, maxhp: d.hp, alive: true, score: 0, pech: 0, respawn: 0, spin: pick([-1, 1]) * rand(1.1, 1.7), mode: 'wander', tt: rand(1, 3), tTh: 0, tPh: .7, tL: 40, aim: .7, target: 0 }, o);
}
const kitesOf = r => [...r.kites.values()];
const humans = r => kitesOf(r).filter(k => !k.bot);
function freeSlot(r) { for (let i = 0; i < 6; i++) if (!kitesOf(r).some(k => k.slot === i)) return i; return -1; }

function addBot(r) {
  const s = freeSlot(r); if (s < 0) return;
  const used = kitesOf(r).map(k => k.name), names = NAMES.filter(n => !used.includes(n));
  const k = mkKite({ id: nextId++, slot: s, bot: true, name: pick(names.length ? names : NAMES), pat: pick(PATS), c1: pick(COLS), c2: pick(COLS), dor: 'saada' });
  k.L = rand(30, 50); k.ph = rand(.5, .9); r.kites.set(k.id, k);
}
function balance(r) {
  const h = humans(r).length;
  let bots = kitesOf(r).filter(k => k.bot);
  while (bots.length && h + bots.length > TARGET_KITES) { const b = bots.pop(); r.kites.delete(b.id); }
  while (h + kitesOf(r).filter(k => k.bot).length < TARGET_KITES && freeSlot(r) >= 0) addBot(r);
}
function roster(r) {
  send(r, { t: 'roster', p: kitesOf(r).map(k => ({ id: k.id, slot: k.slot, name: k.name, bot: !!k.bot, pat: k.pat, c1: k.c1, c2: k.c2, dor: k.dor, score: k.score })) });
}
function send(r, m) { const s = JSON.stringify(m); for (const k of humans(r)) if (k.ws.readyState === 1) k.ws.send(s); }

function findRoom() {
  let best = null;
  for (const r of rooms.values()) { const h = humans(r).length; if (h < 6 && (!best || h > humans(best).length)) best = r; }
  if (best) return best;
  const r = { id: 'Mohalla ' + (roomNo++), kites: new Map(), wind: { s: 1, x: .3, base: 1 }, windT: 0, t: 0 };
  rooms.set(r.id, r); return r;
}

function botThink(r, k, dt) {
  k.tt -= dt;
  if (k.tt <= 0) {
    k.tt = rand(3, 6);
    const others = kitesOf(r).filter(o => o !== k && o.alive);
    const hs = others.filter(o => !o.bot);
    k.mode = others.length && Math.random() < .5 ? 'attack' : 'wander';
    k.target = k.mode === 'attack' ? pick(hs.length && Math.random() < .75 ? hs : others).id : 0;
    if (k.mode === 'wander') { k.tTh = rand(-.9, .9); k.tPh = rand(.45, 1.05); k.tL = rand(32, 62); k.aim = rand(.5, .85); }
  }
  if (k.pech) { k.mode = 'attack'; k.target = k.pech; }
  const t = k.mode === 'attack' ? r.kites.get(k.target) : null;
  if (t && t.alive) {
    const a = ANCH[t.slot], p = pos(t), me = ANCH[k.slot];
    const v = { x: a.x + (p.x - a.x) * k.aim - me.x, y: a.y + (p.y - a.y) * k.aim - me.y, z: a.z + (p.z - a.z) * k.aim - me.z };
    const l = Math.hypot(v.x, v.y, v.z); k.tL = clamp(l, 15, 95); k.tPh = Math.asin(clamp(v.y / l, -1, 1)); k.tTh = Math.atan2(v.x, -v.z);
  }
  k.L += clamp(k.tL - k.L, -6 * dt, 6 * dt);
  const c = Math.cos(k.ph), dx = (k.tTh - k.th) * k.L * c, dy = (k.tPh - k.ph) * k.L, diff = wrap(Math.atan2(dx, dy) - k.al);
  if (Math.hypot(dx, dy) < 1.5) k.pull = false; else { k.pull = Math.abs(diff) < .5; if (k.pull) k.al += clamp(diff, -2.5 * dt, 2.5 * dt); }
  if (k.ph < .3 && Math.cos(k.al) < .2) k.pull = false;
  k.dheel = !!k.pech && !k.pull && Math.floor(r.t * .7 + k.id) % 2 === 0;
  const W = r.wind.s, sp = (k.pull ? 15 : 3) * W;
  if (!k.pull) k.al = wrap(k.al + k.spin * dt);
  const cc = Math.max(.25, Math.cos(k.ph));
  k.th = clamp(k.th + sp * Math.sin(k.al) * dt / (k.L * cc), -1.25, 1.25);
  k.ph = Math.min(1.35, k.ph + sp * Math.cos(k.al) * dt / k.L);
  if (!k.pull) k.ph += (.6 - k.ph) * .12 * dt;
  if (k.ph < .05) cut(r, k, null);
}

function cut(r, v, by) {
  v.alive = false; v.pech = 0; v.respawn = v.bot ? 4 : 0;
  if (by) { by.score++; by.pech = 0; }
  send(r, { t: 'cut', v: v.id, by: by ? by.id : 0 });
  roster(r);
}

function tick(r, dt) {
  r.t += dt; r.windT -= dt;
  if (r.windT <= 0) { r.windT = 60; r.wind.base = rand(.85, 1.3); r.wind.x = rand(-1, 1); }
  r.wind.s = r.wind.base * (1 + Math.sin(r.t * .37) * .12 + Math.sin(r.t * 1.9) * .04);
  const ks = kitesOf(r);
  for (const k of ks) {
    if (k.bot) {
      if (!k.alive) { if ((k.respawn -= dt) <= 0) Object.assign(k, { alive: true, hp: k.maxhp, th: rand(-.4, .4), ph: .6, L: 26, al: 0 }); continue; }
      botThink(r, k, dt);
    }
  }
  const alive = ks.filter(k => k.alive);
  const P = new Map(alive.map(k => [k.id, pos(k)]));
  for (const k of alive) if (k.pech) { const o = r.kites.get(k.pech); if (!o || !o.alive || segDist(ANCH[k.slot], P.get(k.id), ANCH[o.slot], P.get(o.id)) > 4.5) k.pech = 0; }
  for (let i = 0; i < alive.length; i++) for (let j = i + 1; j < alive.length; j++) {
    const a = alive[i], b = alive[j];
    if (a.pech || b.pech) continue;
    if (segDist(ANCH[a.slot], P.get(a.id), ANCH[b.slot], P.get(b.id)) < 1.6) { a.pech = b.id; b.pech = a.id; }
  }
  for (const a of alive) {
    if (!a.pech || a.id > a.pech || !a.alive) continue;
    const b = r.kites.get(a.pech); if (!b || !b.alive) continue;
    const da = DORS[a.dor] || DORS.saada, db = DORS[b.dor] || DORS.saada;
    const hit = (X, Y, dY) => dt * 14 * dY.cut * (Y.pull ? 1.5 : 1) * (Y.dheel && X.pull ? 1.45 : 1) * (X.pull ? 1.15 : X.dheel ? .7 : .85) * rand(.75, 1.25);
    const hb = hit(b, a, da), ha = hit(a, b, db); b.hp -= hb; a.hp -= ha;
    if (b.hp <= 0) cut(r, b, a); else if (a.hp <= 0) cut(r, a, b);
  }
  const r3 = v => Math.round(v * 1000) / 1000;
  send(r, { t: 'w', w: [r3(r.wind.s), r3(r.wind.x)], k: ks.map(k => [k.id, r3(k.th), r3(k.ph), r3(k.L), r3(k.al), k.pull ? 1 : 0, Math.max(0, Math.round(k.hp)), k.maxhp, k.alive ? 1 : 0, k.pech || 0]) });
}

const PRIVACY = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Basant Patang Baazi - Privacy Policy</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px;color:#1d1405}h1{font-size:28px}</style></head><body>
<h1>Basant Patang Baazi - Privacy Policy</h1><p>Last updated: 14 December 2026</p>
<p>Basant Patang Baazi is a kite-flying game. We do not ask for or collect personal information such as your phone number, email, contacts, location, photos or device identifiers.</p>
<h2>Online mode</h2><p>When you choose "Online pech", the game sends the player name you type, your kite design and your live kite moves to our game server so other players in the same room can see them. This data is kept only in the server's memory while you are connected and is deleted when you leave. It is not sold or shared with anyone.</p>
<h2>Data stored on your phone</h2><p>Your kite design, settings and best score are saved only on your own phone. Uninstalling the game removes them.</p>
<h2>Ads and analytics</h2><p>The game has no ads and no analytics or tracking.</p>
<h2>Children</h2><p>The game does not knowingly collect personal information from anyone, including children.</p>
<h2>Contact</h2><p>Questions: muhammadwaqarazeem1@gmail.com</p></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/privacy')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PRIVACY); return; }
  let players = 0; for (const r of rooms.values()) players += humans(r).length;
  res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ ok: true, game: 'basant-pech', rooms: rooms.size, players }));
});
const wss = new WebSocketServer({ server, maxPayload: 4096 });

wss.on('connection', ws => {
  let me = null, room = null;
  ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', buf => {
    let m; try { m = JSON.parse(buf); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join' && !me) {
      room = findRoom();
      let s = freeSlot(room);
      if (s < 0) { const b = kitesOf(room).find(k => k.bot); if (b) { room.kites.delete(b.id); s = b.slot; } }
      if (s < 0) { ws.close(); return; }
      me = mkKite({ id: nextId++, slot: s, ws, bot: false, name: clean(m.name), pat: PATS.includes(m.pat) ? m.pat : 'halves', c1: COLS.includes(m.c1) ? m.c1 : '#ffd21f', c2: COLS.includes(m.c2) ? m.c2 : '#e8336d', dor: DORS[m.dor] ? m.dor : 'saada' });
      me.th = 0; me.L = 22; me.ph = .7;
      room.kites.set(me.id, me);
      balance(room);
      ws.send(JSON.stringify({ t: 'welcome', id: me.id, slot: me.slot, room: room.id }));
      roster(room);
    } else if (m.t === 'st' && me && me.alive && Array.isArray(m.a)) {
      const d = DORS[me.dor];
      me.th = num(m.a[0], -1.3, 1.3, me.th); me.ph = num(m.a[1], -.2, 1.4, me.ph); me.L = num(m.a[2], 10, d.len + 5, me.L); me.al = num(m.a[3], -50, 50, me.al); me.pull = !!m.a[4]; me.dheel = !me.pull && !!m.a[5];
    } else if (m.t === 'crash' && me && me.alive) {
      cut(room, me, null);
    } else if (m.t === 'spawn' && me && !me.alive) {
      Object.assign(me, { alive: true, hp: me.maxhp, th: 0, ph: .7, L: 22, al: 0, pech: 0 });
    }
  });
  ws.on('close', () => {
    if (!me || !room) return;
    room.kites.delete(me.id);
    for (const k of kitesOf(room)) if (k.pech === me.id) k.pech = 0;
    if (!humans(room).length) rooms.delete(room.id); else { balance(room); roster(room); }
  });
});

setInterval(() => { for (const r of rooms.values()) tick(r, TICK); }, TICK * 1000);
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 20000);
server.listen(PORT, () => console.log('Basant pech server on ' + PORT));
