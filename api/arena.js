// POST /api/arena — o'quvchilar bellashuvi: reyting (hafta / umumiy / biletlar), taxallus va duel (kod bilan).
const L = require('./_lib');
const QN = require('./_questions.json').length;
const DUEL_SIZE = 20, DUEL_MAX = 10, DUEL_TTL = 7 * 86400, DAY_CAP = 1500;
const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const local = () => new Date(Date.now() + 5 * 3600e3);              // Toshkent vaqti
const dayKey = () => local().toISOString().slice(0, 10);
function weekKey() {                                                // ISO hafta: 2026-W52
  const d = local(); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 3 - (d.getUTCDay() + 6) % 7);
  const y = d.getUTCFullYear(), w1 = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d - w1) / 864e5 - 3 + (w1.getUTCDay() + 6) % 7) / 7);
  return y + '-W' + String(w).padStart(2, '0');
}
const BOARD = { week: () => 'arena:w:' + weekKey(), all: () => 'arena:all', tickets: () => 'arena:tickets' };

async function pipe(cmds) {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
  const tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const r = await fetch(url + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds.map(c => c.map(String))) });
  return (await r.json()).map(x => x.result);
}

// standart taxallus: "Aliyev Vali" -> "Vali A."
function defNick(u) {
  if (u.role === 'admin') return 'Ustoz';
  const w = String(u.name || u.login || '').trim().split(/\s+/).filter(Boolean);
  if (w.length >= 2) return w[1] + ' ' + w[0][0].toUpperCase() + '.';
  return w[0] || u.login;
}
function cleanNick(s) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 20) return null;
  if (/https?:|www\.|t\.me|@|<|>/i.test(s)) return null;
  if (!/^[\p{L}\p{N}\p{Extended_Pictographic}\u200d\ufe0f ._'’‘ʻ-]+$/u.test(s)) return null;
  return s;
}
async function nicks(logins) {
  if (!logins.length) return {};
  const v = await L.redis('HMGET', 'arena:nick', ...logins);
  const o = {}, miss = [];
  logins.forEach((l, i) => { if (v[i]) o[l] = v[i]; else miss.push(l); });
  if (miss.length) {
    const us = await L.getUsers(miss.filter(l => l !== L.ADMIN_LOGIN));
    us.forEach(u => { o[u.login] = defNick(u); });
    miss.forEach(l => { if (!o[l]) o[l] = l === L.ADMIN_LOGIN ? 'Ustoz' : l; });
  }
  return o;
}
const ranked = u => u.role !== 'admin';

async function board(u, period) {
  const key = (BOARD[period] || BOARD.week)();
  const [top, myScore, myRank] = await pipe([['ZREVRANGE', key, 0, 19, 'WITHSCORES'], ['ZSCORE', key, u.login], ['ZREVRANK', key, u.login]]);
  const logins = []; const rows = [];
  for (let i = 0; i < (top || []).length; i += 2) { logins.push(top[i]); rows.push({ l: top[i], s: +top[i + 1] }); }
  const nm = await nicks(logins);
  return { period: period in BOARD ? period : 'week', week: weekKey(),
    rows: rows.map((r, i) => ({ r: i + 1, nick: nm[r.l], s: r.s, me: r.l === u.login })),
    me: { rank: myRank == null ? null : myRank + 1, s: myScore == null ? 0 : +myScore, ranked: ranked(u) } };
}

async function addResult(u, b) {
  if (!ranked(u)) return { ok: true, skipped: true };
  const n = Math.max(0, Math.min(200, parseInt(b.n, 10) || 0)), ok = Math.max(0, Math.min(n, parseInt(b.ok, 10) || 0));
  if (!ok) return { ok: true };
  const dk = 'arena:day:' + u.login + ':' + dayKey();
  const today = await L.redis('INCRBY', dk, ok);
  const add = Math.max(0, ok - Math.max(0, today - DAY_CAP));      // kunlik chegara (ochko yig'ishni suiiste'mol qilmaslik uchun)
  const cmds = [['EXPIRE', dk, 2 * 86400]];
  if (add) cmds.push(['ZINCRBY', BOARD.week(), add, u.login], ['EXPIRE', BOARD.week(), 60 * 86400], ['ZINCRBY', BOARD.all(), add, u.login]);
  const t = parseInt(b.ticket, 10);
  if (t > 0 && t < 1000 && ok >= 18 && n === 20) cmds.push(['SADD', 'arena:tk:' + u.login, t]);
  const r = await pipe(cmds);
  if (t > 0 && ok >= 18 && n === 20) await L.redis('ZADD', BOARD.tickets(), await L.redis('SCARD', 'arena:tk:' + u.login), u.login);
  return { ok: true, added: add };
}

/* ---------- duel ---------- */
const duelKey = c => 'arena:duel:' + c;
async function getDuel(code) {
  code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 5) return null;
  const v = await L.redis('GET', duelKey(code));
  return v ? Object.assign(JSON.parse(v), { code }) : null;
}
async function saveDuel(d) {
  const ttl = Math.max(3600, Math.round((d.at + DUEL_TTL * 1000 - Date.now()) / 1000));
  const o = Object.assign({}, d); delete o.code;
  await L.redis('SET', duelKey(d.code), JSON.stringify(o), 'EX', ttl);
}
async function duelView(d, u) {
  const logins = [d.by, ...Object.keys(d.res).filter(l => l !== d.by), ...(d.joined || []).filter(l => l !== d.by && !d.res[l])];
  const uniq = [...new Set(logins)];
  const nm = await nicks(uniq);
  const res = uniq.map(l => ({ nick: nm[l], me: l === u.login, owner: l === d.by, done: !!d.res[l],
    s: d.res[l] ? d.res[l].s : null, t: d.res[l] ? d.res[l].t : null }))
    .sort((a, b) => (b.done - a.done) || ((b.s || 0) - (a.s || 0)) || ((a.t || 0) - (b.t || 0)));
  let place = 0; res.forEach(r => { if (r.done) r.place = ++place; });
  const mine = d.res[u.login];
  return { code: d.code, at: d.at, by: nm[d.by], mineOwner: d.by === u.login, done: !!mine, size: d.q.length,
    q: d.q, res, expires: d.at + DUEL_TTL * 1000 };
}
async function remember(login, code) {
  await pipe([['LREM', 'arena:my:' + login, 0, code], ['LPUSH', 'arena:my:' + login, code], ['LTRIM', 'arena:my:' + login, 0, 19]]);
}
async function duelNew(u) {
  let code;
  for (let i = 0; i < 6; i++) {
    code = Array.from({ length: 5 }, () => CODE_ABC[Math.floor(Math.random() * CODE_ABC.length)]).join('');
    if (!(await L.redis('EXISTS', duelKey(code)))) break;
  }
  const set = new Set(); while (set.size < Math.min(DUEL_SIZE, QN)) set.add(Math.floor(Math.random() * QN));
  const d = { code, by: u.login, at: Date.now(), q: [...set], res: {}, joined: [u.login] };
  await saveDuel(d); await remember(u.login, code);
  return duelView(d, u);
}
async function duelGet(u, code) {
  const d = await getDuel(code);
  if (!d) return { error: 'Duel topilmadi yoki muddati tugagan (7 kun)', code: 'nf' };
  if (!(d.joined || []).includes(u.login)) {
    const people = new Set([...(d.joined || []), ...Object.keys(d.res)]);
    if (people.size >= DUEL_MAX) return { error: `Bu duelda joy qolmadi (eng ko'pi ${DUEL_MAX} kishi)`, code: 'full' };
    d.joined = [...(d.joined || []), u.login]; await saveDuel(d); await remember(u.login, d.code);
  }
  return duelView(d, u);
}
async function notify(d, u, s, t) {
  try {
    const token = String(process.env.BOT_TOKEN || '').trim(); if (!token) return;
    const others = [...new Set([...(d.joined || []), ...Object.keys(d.res)])].filter(l => l !== u.login);
    if (!others.length) return;
    const users = (await L.getUsers(others)).filter(x => x && x.tg);
    const nm = await nicks([u.login]);
    const tm = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    const url = 'https://' + (process.env.VERCEL_PROJECT_PRODUCTION_URL || 'davtotest.vercel.app') + '/?duel=' + d.code;
    for (const x of users) {
      const mine = d.res[x.login];
      let text = `⚔️ Duel ${d.code}\n${nm[u.login]} tugatdi: ${s}/${d.q.length} (${tm})`;
      if (mine) text += mine.s > s || (mine.s === s && mine.t < t) ? `\nSiz: ${mine.s}/${d.q.length} — siz oldindasiz 🏆` : mine.s === s && mine.t === t ? `\nSiz: ${mine.s}/${d.q.length} — durang 🤝` : `\nSiz: ${mine.s}/${d.q.length} — u sizdan o'tib ketdi 😮`;
      else text += '\nSiz hali ishlamadingiz — javob qaytaring! 💪';
      await fetch('https://api.telegram.org/bot' + token + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: x.tg, text, reply_markup: { inline_keyboard: [[{ text: '⚔️ Duelni ochish', web_app: { url } }]] } }) }).catch(() => {});
    }
  } catch (e) { console.log('duel notify:', e.message); }
}
async function duelDone(u, b) {
  const d = await getDuel(b.code);
  if (!d) return { error: 'Duel topilmadi yoki muddati tugagan', code: 'nf' };
  if (d.res[u.login]) return duelView(d, u);
  const s = Math.max(0, Math.min(d.q.length, parseInt(b.s, 10) || 0)), t = Math.max(1, Math.min(7200, parseInt(b.t, 10) || 0));
  d.res[u.login] = { s, t, at: Date.now() };
  if (!(d.joined || []).includes(u.login)) d.joined = [...(d.joined || []), u.login];
  await saveDuel(d);
  await notify(d, u, s, t);
  return duelView(d, u);
}
async function duelList(u) {
  const codes = (await L.redis('LRANGE', 'arena:my:' + u.login, 0, 19)) || [];
  if (!codes.length) return { list: [] };
  const vals = await pipe(codes.map(c => ['GET', duelKey(c)]));
  const out = [];
  for (let i = 0; i < codes.length; i++) if (vals[i]) out.push(await duelView(Object.assign(JSON.parse(vals[i]), { code: codes[i] }), u));
  out.forEach(x => delete x.q);
  return { list: out };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'POST kerak' });
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    const u = a.user, b = await L.body(req);
    let out;
    switch (b.action) {
      case 'board': out = await board(u, b.period); out.nick = (await L.redis('HGET', 'arena:nick', u.login)) || defNick(u); break;
      case 'result': out = await addResult(u, b); break;
      case 'nick': {
        const n = cleanNick(b.nick);
        if (!n) return L.send(res, 400, { error: "Taxallus 2–20 ta harf yoki raqamdan iborat bo'lsin (havola va @ mumkin emas)" });
        await L.redis('HSET', 'arena:nick', u.login, n); out = { ok: true, nick: n }; break;
      }
      case 'duel_new': out = await duelNew(u); break;
      case 'duel_get': out = await duelGet(u, b.code); break;
      case 'duel_done': out = await duelDone(u, b); break;
      case 'duel_list': out = await duelList(u); break;
      default: return L.send(res, 400, { error: "Noma'lum amal" });
    }
    if (out && out.error) return L.send(res, out.code === 'nf' ? 404 : 400, out);
    L.send(res, 200, out);
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
