// POST /api/login — login + parol. O'quvchi logini birinchi kirgan telefoniga bog'lanadi.
const L = require('./_lib');
function uaShort(ua) {
  ua = String(ua || '');
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : (ua.match(/Android[^;)]*/) || [])[0] || (/Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Qurilma');
  const m = ua.match(/;\s*([^;)]+)\s+Build\//);
  return 'Brauzer: ' + os + (m ? ' (' + m[1].trim().slice(0, 40) + ')' : '');
}
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'POST kerak' });
  try {
    const b = await L.body(req);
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
    const p = L.userProblem(u);
    if (p) return L.send(res, 403, p);

    let dev = '';
    if (u.role === 'student') {
      // Telegram ichida — Telegram akkaunt, brauzerda — telefon xotirasidagi belgi
      const tg = L.tgUser(b.initData);
      dev = tg ? 'tg:' + tg.id : (/^[\w-]{16,64}$/.test(b.device || '') ? 'd:' + b.device : null);
      if (!dev) return L.send(res, 400, { error: 'Qurilmani aniqlab bo‘lmadi' });
      // login 1 yoki 2 ta qurilmada ishlaydi (ustoz belgilaydi)
      const list = L.devList(u), max = L.maxDev(u);
      const known = list.find(d => d.id === dev);
      if (known) known.last = Date.now();
      else if (list.length < max) {
        list.push({ id: dev, at: Date.now(), last: Date.now(),
          info: tg ? `Telegram: ${tg.first_name || ''} ${tg.username ? '@' + tg.username : ''}`.trim() : uaShort(b.ua) });
        u.firstLogin = u.firstLogin || Date.now();
      } else {
        return L.send(res, 403, { code: 'device', error: max === 1
          ? 'Bu login boshqa telefonga bog‘langan. Yangi telefondan kirish uchun ustozingiz bilan bog‘laning.'
          : `Bu login allaqachon ${max} ta qurilmaga bog‘langan. Yangi qurilmadan kirish uchun ustozingiz bilan bog‘laning.` });
      }
      u.devices = list; delete u.device; delete u.deviceInfo;
    }
    u.lastLogin = Date.now();
    await L.saveUser(u);
    const token = L.sign({ l: u.login, d: u.role === 'student' ? dev : '', v: u.ver || 0, t: Date.now() });
    L.send(res, 200, { token, user: L.publicUser(u) });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
