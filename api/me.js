// GET  /api/me — foydalanuvchi holati va saqlangan natijalari
// POST /api/me {shift} — o'quvchi o'z guruhini (dars vaqtini) tanlaydi: 10-12, 14-16, 17-19 yoki 19-21
const L = require('./_lib');
module.exports = async (req, res) => {
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    if (req.method === 'POST') {
      const b = await L.body(req);
      if (a.user.role !== 'student') return L.send(res, 400, { error: 'Guruh faqat o‘quvchi uchun' });
      if (!L.SHIFTS.includes(b.shift)) return L.send(res, 400, { error: 'Guruh vaqtini tanlang' });
      a.user.shift = b.shift; a.user.shiftAt = Date.now();
      await L.saveUser(a.user);
      return L.send(res, 200, { ok: true, user: L.publicUser(a.user) });
    }
    const p = await L.redis('GET', 'progress:' + a.user.login);
    L.send(res, 200, { user: L.publicUser(a.user), progress: p ? JSON.parse(p) : null });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
