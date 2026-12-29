// POST /api/login — ilovaga kirish. Uch xil yo'l:
//   {mode:'tg', initData}   — Telegram ichida: Telegram akkaunt ID bo'yicha avtomatik (login-parolsiz)
//   {mode:'code', code}     — brauzerda: botdan olingan 6 xonali bir martalik kod
//   {login, password}       — login-parol (admin, ustozlar va zaxira yo'l)
// O'quvchi kirgan qurilma(lar)ga bog'lanadi (ustoz belgilagan sondan oshmaydi).
const L = require('./_lib');
function uaShort(ua) {
  ua = String(ua || '');
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : (ua.match(/Android[^;)]*/) || [])[0] || (/Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Qurilma');
  const m = ua.match(/;\s*([^;)]+)\s+Build\//);
  return 'Brauzer: ' + os + (m ? ' (' + m[1].trim().slice(0, 40) + ')' : '');
}
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket && req.socket.remoteAddress || '').split(',')[0].trim() || 'x';

// foydalanuvchi topildi — holatini tekshirib, qurilmaga bog'lab, token beradi
async function finish(res, u, b, tg, link) {
  const p = L.userProblem(u);
  if (p) return L.send(res, 403, p);
  let dev = '';
  if (u.role === 'student') {
    // Telegram ichida — Telegram akkaunt, brauzerda — telefon xotirasidagi belgi
    dev = tg ? 'tg:' + tg.id : (/^[\w-]{16,64}$/.test(b.device || '') ? 'd:' + b.device : null);
    if (!dev) return L.send(res, 400, { error: 'Qurilmani aniqlab bo‘lmadi' });
    const list = L.devList(u), max = L.maxDev(u);
    const known = list.find(d => d.id === dev);
    if (known) known.last = Date.now();
    else if (list.length < max) {
      list.push({ id: dev, at: Date.now(), last: Date.now(),
        info: tg ? `Telegram: ${tg.first_name || ''} ${tg.username ? '@' + tg.username : ''}`.trim() : uaShort(b.ua) });
      u.firstLogin = u.firstLogin || Date.now();
    } else {
      return L.send(res, 403, { code: 'device', error: max === 1
        ? 'Bu hisob boshqa qurilmaga bog‘langan. Yangi qurilmadan kirish uchun ustozingiz bilan bog‘laning.'
        : `Bu hisob allaqachon ${max} ta qurilmaga bog‘langan. Yangi qurilmadan kirish uchun ustozingiz bilan bog‘laning.` });
    }
    u.devices = list; delete u.device; delete u.deviceInfo;
    // Telegram ichida login-parol bilan kirgan o'quvchi — keyingi safar avtomatik kirishi uchun bog'lanadi
    if (link && tg && !u.tg && !(await L.redis('GET', 'tgu:' + tg.id))) { u.tg = +tg.id; await L.redis('SET', 'tgu:' + tg.id, u.login); }
  }
  u.lastLogin = Date.now();
  await L.saveUser(u);
  const token = L.sign({ l: u.login, d: u.role === 'student' ? dev : '', v: u.ver || 0, t: Date.now() });
  L.send(res, 200, { token, user: L.publicUser(u) });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'POST kerak' });
  try {
    const b = await L.body(req);
    const tg = L.tgUser(b.initData);

    /* --- Telegram ichida: ID bo'yicha --- */
    if (b.mode === 'tg') {
      if (!tg) return L.send(res, 400, { code: 'no_tg', error: 'Telegram ma’lumotini tekshirib bo‘lmadi' });
      const u = await L.findByTg(tg.id);
      if (!u) return L.send(res, 404, { code: 'no_account', error: 'Telegram akkauntingizga hali ilova ruxsati berilmagan' });
      return finish(res, u, b, tg);
    }

    /* --- brauzerda: botdan olingan kod --- */
    if (b.mode === 'code') {
      const fk = 'cfail:' + ipOf(req);
      const fails = +(await L.redis('GET', fk)) || 0;
      if (fails >= 10) return L.send(res, 429, { error: 'Juda ko‘p noto‘g‘ri urinish. 15 daqiqadan keyin qayta urinib ko‘ring.' });
      const code = String(b.code || '').replace(/\D/g, '');
      const login = code.length === 6 ? await L.redis('GET', 'lcode:' + code) : null;
      if (!login) {
        await L.redis('INCR', fk); await L.redis('EXPIRE', fk, 900);
        return L.send(res, 401, { code: 'wrong', error: 'Kod noto‘g‘ri yoki eskirgan. Botdan yangi kod oling.' });
      }
      await L.redis('DEL', 'lcode:' + code);   // kod bir martalik
      const u = await L.getUser(login);
      if (!u) return L.send(res, 401, { code: 'wrong', error: 'Hisob topilmadi. Ustozingiz bilan bog‘laning.' });
      return finish(res, u, b, null);
    }

    /* --- login-parol --- */
    const login = L.cleanLogin(b.login), pass = String(b.password || '');
    const fk = 'fail:' + login;
    const fails = +(await L.redis('GET', fk)) || 0;
    if (fails >= 8) return L.send(res, 429, { error: 'Juda ko‘p noto‘g‘ri urinish. 15 daqiqadan keyin qayta urinib ko‘ring.' });
    const wrong = async () => {
      await L.redis('INCR', fk); await L.redis('EXPIRE', fk, 900);
      return L.send(res, 401, { code: 'wrong', error: 'Login yoki parol noto‘g‘ri' });
    };
    // admin — Vercel sozlamalaridagi ADMIN_LOGIN / ADMIN_PASSWORD
    if (login === L.ADMIN_LOGIN) {
      if (!L.ADMIN_PASSWORD || !L.same(pass, L.ADMIN_PASSWORD)) return wrong();
      await L.redis('DEL', fk);
      const token = L.sign({ l: login, r: 'admin', v: L.adminVer(), t: Date.now() });
      return L.send(res, 200, { token, user: L.publicUser(L.adminUser()) });
    }
    const u = L.LOGIN_RE.test(login) ? await L.getUser(login) : null;
    if (!u || !L.checkPass(pass, u.pass)) return wrong();
    await L.redis('DEL', fk);
    return finish(res, u, b, tg, true);
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
