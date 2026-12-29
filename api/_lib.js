// Umumiy yordamchi funksiyalar: baza (Upstash Redis), parol, token, rollar.
// "_" bilan boshlangan fayllar alohida API manzil bo'lmaydi.
const crypto = require('crypto');

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const SECRET = process.env.TOKEN_SECRET || '';
const ADMIN_LOGIN = String(process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_NAME = process.env.ADMIN_NAME || 'Admin';
const DAY = 24 * 3600 * 1000;

/* ---------- baza ---------- */
async function redis(...cmd) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error('Baza ulanmagan (KV_REST_API_URL / KV_REST_API_TOKEN yo‘q)');
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REDIS_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd.map(String)),
  });
  const j = await r.json();
  if (j.error) throw new Error('Redis: ' + j.error);
  return j.result;
}
async function getUser(login) {
  const v = await redis('GET', 'user:' + login);
  return v ? JSON.parse(v) : null;
}
async function getUsers(logins) {
  if (!logins || !logins.length) return [];
  const vals = await redis('MGET', ...logins.map(l => 'user:' + l));
  return vals.filter(Boolean).map(v => JSON.parse(v));
}
async function saveUser(u) {
  await redis('SET', 'user:' + u.login, JSON.stringify(u));
}

/* ---------- parol ---------- */
function hashPass(pass) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pass), salt, 64).toString('hex');
}
function checkPass(pass, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = crypto.scryptSync(String(pass), salt, 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function same(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* ---------- token ---------- */
function sign(data) {
  if (!SECRET) throw new Error('TOKEN_SECRET sozlanmagan');
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function unsign(tok) {
  if (!SECRET || !tok) return null;
  const [body, sig] = String(tok).split('.');
  if (!body || !sig) return null;
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString()); } catch (e) { return null; }
}
// admin parolini o'zgartirsangiz, eski admin kirishlari bekor bo'ladi
const adminVer = () => crypto.createHash('sha256').update('v1:' + ADMIN_PASSWORD).digest('hex').slice(0, 12);
const adminUser = () => ({ login: ADMIN_LOGIN, name: ADMIN_NAME, role: 'admin', status: 'active', expires: 0 });

/* ---------- Telegram (Mini App ichida ochilganda) ---------- */
function tgUser(initData) {
  const BOT_TOKEN = process.env.BOT_TOKEN || '';
  if (!BOT_TOKEN || !initData) return null;
  try {
    const p = new URLSearchParams(initData), hash = p.get('hash');
    p.delete('hash');
    const str = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
    const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    if (!hash || crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
    return JSON.parse(p.get('user') || 'null');
  } catch (e) { return null; }
}

/* ---------- Telegram akkaunt ↔ login bog'lanishi ("tgu:<id>" = login) ---------- */
const phoneKey = p => String(p || '').replace(/\D/g, '').slice(-9);   // oxirgi 9 raqam: 90 123 45 67
async function findByTg(id) {
  id = parseInt(id, 10); if (!id) return null;
  const l = await redis('GET', 'tgu:' + id);
  if (l) { const u = await getUser(l); if (u && +u.tg === id) return u; }
  // eski yozuvlar: bot orqali tasdiqlanganlar (u.tg bor, lekin indeks yo'q)
  const sl = await redis('SMEMBERS', 'students');
  const u = (await getUsers(sl || [])).find(x => +x.tg === id);
  if (u) await redis('SET', 'tgu:' + id, u.login);
  return u || null;
}
async function linkTg(u, id) {
  u.tg = +id; await saveUser(u); await redis('SET', 'tgu:' + id, u.login);
}
// telefon raqami bo'yicha hali Telegramga bog'lanmagan o'quvchini topish
async function findByPhone(phone) {
  const k = phoneKey(phone); if (k.length < 9) return [];
  const sl = await redis('SMEMBERS', 'students');
  return (await getUsers(sl || [])).filter(u => !u.tg && phoneKey(u.phone) === k);
}

/* ---------- HTTP ---------- */
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch (e) { return {}; }
}
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
const cleanLogin = s => String(s || '').trim().toLowerCase();
const LOGIN_RE = /^[a-z0-9_.]{3,24}$/;
const SHIFTS = ['10-12', '14-16', '17-19', '19-21'];   // o'quvchi guruhi (dars vaqti): kunduzgi 10-12, 14-16; kechki 17-19, 19-21

// Foydalanuvchi kira oladimi? Muammo bo'lsa {code, error}, bo'lmasa null.
function userProblem(u, now = Date.now()) {
  if (!u) return { code: 'not_found', error: 'Login yoki parol noto‘g‘ri' };
  if (u.status === 'blocked') return { code: 'blocked', error: 'Login bloklangan. Ustozingiz bilan bog‘laning.' };
  if (u.role === 'student' && u.expires && u.expires < now) return { code: 'expired', error: 'Foydalanish muddati tugagan. Uzaytirish uchun ustozingiz bilan bog‘laning.' };
  return null;
}
// So'rovdagi tokenni tekshiradi → { user } yoki { code, error }
async function auth(req) {
  const h = req.headers['authorization'] || '';
  const t = unsign(h.replace(/^Bearer\s+/i, ''));
  if (!t || !t.l) return { code: 'auth', error: 'Qaytadan kiring' };
  if (t.r === 'admin') {
    if (!ADMIN_PASSWORD || t.l !== ADMIN_LOGIN || t.v !== adminVer()) return { code: 'auth', error: 'Qaytadan kiring' };
    return { user: adminUser() };
  }
  const u = await getUser(t.l);
  const p = userProblem(u);
  if (p) return p;
  if ((u.ver || 0) !== (t.v || 0)) return { code: 'auth', error: 'Qaytadan kiring' };
  if (u.role === 'student' && !devList(u).some(d => d.id === t.d)) return { code: 'device', error: 'Bu qurilma logindan uzilgan. Ustozingiz bilan bog‘laning.' };
  return { user: u };
}
// o'quvchi qurilmalari: [{id, info, at}]. Eski yozuvlar (bitta "device") ham o'qiladi.
function devList(u) {
  if (Array.isArray(u.devices)) return u.devices;
  return u.device ? [{ id: u.device, info: u.deviceInfo || 'Qurilma', at: u.firstLogin || 0 }] : [];
}
const maxDev = u => Math.max(1, Math.min(5, parseInt(u.maxDevices, 10) || 1));
function publicUser(u) {
  return { login: u.login, name: u.name, role: u.role, expires: u.expires || 0, teacher: u.teacher || '', shift: u.shift || '' };
}
// parol va ichki maydonlarsiz (ustoz/admin ro'yxati uchun)
function safeUser(u) {
  const o = Object.assign({}, u);
  delete o.pass; delete o.device; delete o.deviceInfo;
  if (o.role === 'student') { o.devices = devList(u).map(d => ({ info: d.info, at: d.at, last: d.last || 0 })); o.maxDevices = maxDev(u); }
  else delete o.devices;
  return o;
}

module.exports = { redis, getUser, getUsers, saveUser, hashPass, checkPass, same, sign, unsign, adminVer, adminUser,
  tgUser, devList, maxDev, body, send, cleanLogin, LOGIN_RE, userProblem, auth, publicUser, safeUser,
  ADMIN_LOGIN, ADMIN_PASSWORD, DAY, SHIFTS, phoneKey, findByTg, linkTg, findByPhone };
