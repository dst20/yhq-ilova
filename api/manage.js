// POST /api/manage — boshqaruv paneli (admin va ustozlar uchun)
//   admin  — ustozlar va hamma o'quvchilarni boshqaradi
//   ustoz  — faqat o'z o'quvchilarini qo'shadi, boshqaradi va natijalarini ko'radi
const L = require('./_lib');

async function withSums(users) {
  if (!users.length) return users;
  const sums = await L.redis('MGET', ...users.map(u => 'sum:' + u.login));
  return users.map((u, i) => Object.assign(L.safeUser(u), { sum: sums[i] ? JSON.parse(sums[i]) : null }));
}
const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
async function requestList() {
  const ids = await L.redis('SMEMBERS', 'bot:reqs');
  if (!ids || !ids.length) return [];
  const vals = await L.redis('MGET', ...ids.map(i => 'bot:req:' + i));
  let plans = [];
  try { plans = require('./_bot_config.json').plans || []; } catch (e) {}
  return vals.filter(Boolean).map(v => JSON.parse(v)).filter(r => r.status === 'pending').sort((a, b) => a.at - b.at)
    .map(r => { const p = plans.find(x => x.id === r.plan);
      return { uid: r.uid, name: r.name, phone: r.phone, tg: r.tg, username: r.username, at: r.at, hasReceipt: !!r.receipt, note: r.note || '',
        plan: p ? { title: p.title, price: p.price, days: p.days, devices: p.devices, free: !!p.free } : null }; });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'POST kerak' });
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    const me = a.user, isAdmin = me.role === 'admin';
    if (!isAdmin && me.role !== 'teacher') return L.send(res, 403, { error: 'Bu bo‘lim faqat ustozlar uchun' });
    const b = await L.body(req);

    /* ---------- ro'yxat ---------- */
    if (b.action === 'list') {
      if (isAdmin) {
        const [tl, sl] = await Promise.all([L.redis('SMEMBERS', 'teachers'), L.redis('SMEMBERS', 'students')]);
        const teachers = (await L.getUsers(tl || [])).map(L.safeUser).sort(byName);
        const students = (await withSums(await L.getUsers(sl || []))).sort(byName);
        teachers.forEach(t => { t.count = students.filter(s => s.teacher === t.login).length; });
        return L.send(res, 200, { teachers, students, requests: await requestList(), now: Date.now(), me: L.publicUser(me) });
      }
      const sl = await L.redis('SMEMBERS', 'students:' + me.login);
      const students = (await withSums(await L.getUsers(sl || []))).sort(byName);
      return L.send(res, 200, { students, now: Date.now(), me: L.publicUser(me) });
    }

    /* ---------- yangi login ---------- */
    if (b.action === 'create') {
      const role = isAdmin && b.role === 'teacher' ? 'teacher' : 'student';
      const login = L.cleanLogin(b.login), pass = String(b.password || '');
      const name = String(b.name || '').trim().slice(0, 60), phone = String(b.phone || '').trim().slice(0, 25);
      if (name.length < 2) return L.send(res, 400, { error: 'Ism-familiyani yozing' });
      if (!L.LOGIN_RE.test(login) || login === L.ADMIN_LOGIN) return L.send(res, 400, { error: 'Login 3–24 ta lotin harfi, raqam, «_» yoki «.» dan iborat bo‘lsin' });
      if (pass.length < 4) return L.send(res, 400, { error: 'Parol kamida 4 ta belgidan iborat bo‘lsin' });
      let teacher = '';
      if (role === 'student') {
        teacher = isAdmin ? L.cleanLogin(b.teacher) : me.login;
        if (isAdmin && teacher) { const t = await L.getUser(teacher); if (!t || t.role !== 'teacher') return L.send(res, 400, { error: 'Bunday ustoz yo‘q' }); }
      }
      const days = Math.max(0, Math.min(3650, parseInt(b.days, 10) || 0));
      const u = { login, name, phone, role, teacher, pass: L.hashPass(pass), status: 'active',
        expires: role === 'student' && days ? Date.now() + days * L.DAY : 0,
        devices: [], maxDevices: role === 'student' ? Math.max(1, Math.min(5, parseInt(b.maxDevices, 10) || 1)) : 1, ver: 0, created: Date.now(), createdBy: me.login };
      const ok = await L.redis('SET', 'user:' + login, JSON.stringify(u), 'NX');
      if (ok !== 'OK') return L.send(res, 409, { error: 'Bu login band. Boshqa login tanlang.' });
      if (role === 'teacher') await L.redis('SADD', 'teachers', login);
      else { await L.redis('SADD', 'students', login); await L.redis('SADD', 'students:' + teacher, login); }
      return L.send(res, 200, { ok: true, user: L.safeUser(u) });
    }

    /* ---------- botdan kelgan login so'rovlari (faqat admin) ---------- */
    if (['approve', 'reject', 'receipt'].includes(b.action)) {
      if (!isAdmin) return L.send(res, 403, { error: 'Faqat admin uchun' });
      const B = require('./_bot');
      try {
        if (b.action === 'receipt') {
          const d = await B.receiptData(b.uid);
          return d ? L.send(res, 200, d) : L.send(res, 404, { error: 'Chek yo‘q' });
        }
        if (b.action === 'reject') { await B.rejectRequest(b.uid); return L.send(res, 200, { ok: true }); }
        const r = await B.approveRequest(b.uid, { login: b.login, name: b.name, days: b.days, maxDevices: b.maxDevices, by: me.login });
        return L.send(res, 200, Object.assign({ ok: true }, r));
      } catch (e) { return L.send(res, e.code || 500, { error: e.message }); }
    }

    /* ---------- bitta foydalanuvchi ustida amallar ---------- */
    const login = L.cleanLogin(b.login), u = await L.getUser(login);
    if (!u) return L.send(res, 404, { error: 'Bunday login yo‘q' });
    if (!isAdmin && !(u.role === 'student' && u.teacher === me.login)) return L.send(res, 403, { error: 'Bu o‘quvchi sizniki emas' });

    switch (b.action) {
      case 'progress': {   // o'quvchining barcha natijalari
        const [p, s] = await Promise.all([L.redis('GET', 'progress:' + login), L.redis('GET', 'sum:' + login)]);
        return L.send(res, 200, { user: L.safeUser(u), progress: p ? JSON.parse(p) : null, sum: s ? JSON.parse(s) : null });
      }
      case 'update':
        if (b.name != null) { const n = String(b.name).trim().slice(0, 60); if (n.length < 2) return L.send(res, 400, { error: 'Ism-familiyani yozing' }); u.name = n; }
        if (b.phone != null) u.phone = String(b.phone).trim().slice(0, 25);
        if (b.shift != null) { if (b.shift && !L.SHIFTS.includes(b.shift)) return L.send(res, 400, { error: 'Noto‘g‘ri guruh' }); u.shift = b.shift || ''; }
        break;
      case 'set_password':
        if (String(b.password || '').length < 4) return L.send(res, 400, { error: 'Parol kamida 4 ta belgi' });
        u.pass = L.hashPass(b.password); u.ver = (u.ver || 0) + 1; break;
      case 'expiry': {      // days = 0 → muddatsiz; aks holda bugundan boshlab N kun
        const days = Math.max(0, Math.min(3650, parseInt(b.days, 10) || 0));
        u.expires = days ? Date.now() + days * L.DAY : 0; break;
      }
      case 'extend': {      // tugamagan muddat ustiga qo'shiladi
        const days = Math.max(1, Math.min(3650, parseInt(b.days, 10) || 30));
        u.expires = Math.max(Date.now(), u.expires || 0) + days * L.DAY; break;
      }
      case 'block':   u.status = 'blocked'; u.ver = (u.ver || 0) + 1; break;
      case 'unblock': u.status = 'active'; break;
      case 'reset_device': {   // n berilsa — faqat o'sha qurilma, aks holda hammasi bo'shatiladi
        const list = L.devList(u), n = parseInt(b.n, 10);
        u.devices = Number.isInteger(n) && n >= 0 ? list.filter((_, i) => i !== n) : [];
        delete u.device; delete u.deviceInfo; break;
      }
      case 'max_devices': {    // 1 dan 5 tagacha qurilma
        if (u.role !== 'student') return L.send(res, 400, { error: 'Faqat o‘quvchi uchun' });
        u.maxDevices = Math.max(1, Math.min(5, parseInt(b.max, 10) || 1));
        const list = L.devList(u);
        u.devices = list.slice(0, u.maxDevices);   // kamaytirilsa, birinchi qurilmalar qoladi
        delete u.device; delete u.deviceInfo; break;
      }
      case 'unlink_tg': {   // Telegram akkauntdan uzish (noto'g'ri bog'langan bo'lsa)
        if (u.tg) {
          const cur = await L.redis('GET', 'tgu:' + u.tg);
          if (cur === login) await L.redis('DEL', 'tgu:' + u.tg);
          u.devices = L.devList(u).filter(d => d.id !== 'tg:' + u.tg);
          delete u.tg; delete u.device; delete u.deviceInfo;
        }
        break;
      }
      case 'move': {        // faqat admin: o'quvchini boshqa ustozga o'tkazish
        if (!isAdmin || u.role !== 'student') return L.send(res, 403, { error: 'Ruxsat yo‘q' });
        const t = L.cleanLogin(b.teacher);
        if (t) { const tu = await L.getUser(t); if (!tu || tu.role !== 'teacher') return L.send(res, 400, { error: 'Bunday ustoz yo‘q' }); }
        await L.redis('SREM', 'students:' + (u.teacher || ''), login);
        await L.redis('SADD', 'students:' + t, login);
        u.teacher = t; break;
      }
      case 'delete':
        if (u.role === 'teacher') {
          const n = await L.redis('SCARD', 'students:' + login);
          if (n > 0) return L.send(res, 400, { error: `Bu ustozda ${n} ta o‘quvchi bor. Avval ularni boshqa ustozga o‘tkazing yoki o‘chiring.` });
          await L.redis('SREM', 'teachers', login);
        } else {
          await L.redis('SREM', 'students', login);
          await L.redis('SREM', 'students:' + (u.teacher || ''), login);
        }
        await L.redis('DEL', 'user:' + login, 'progress:' + login, 'sum:' + login);
        if (u.tg && (await L.redis('GET', 'tgu:' + u.tg)) === login) await L.redis('DEL', 'tgu:' + u.tg);
        if (u.tg) {   // botdagi "login berilgan" yozuvi ham o'chsin — qayta so'rov yubora olsin
          const r = await L.redis('GET', 'bot:req:' + u.tg);
          if (r && JSON.parse(r).login === login) await L.redis('DEL', 'bot:req:' + u.tg);
        }
        return L.send(res, 200, { ok: true });
      default: return L.send(res, 400, { error: 'Noma’lum amal' });
    }
    await L.saveUser(u);
    L.send(res, 200, { ok: true, user: L.safeUser(u) });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
