// POST /api/progress — natijalar, xatolar, saqlangan savollarni serverga yozadi.
// "sum" — ustoz ro'yxatida ko'rinadigan qisqa xulosa (tayyorgarlik %, imtihonlar va h.k.)
const L = require('./_lib');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 405, { error: 'POST kerak' });
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    const b = await L.body(req);
    const s = JSON.stringify(b.data || {});
    if (s.length > 900000) return L.send(res, 413, { error: 'Ma’lumot juda katta' });
    const sum = Object.assign({}, b.sum && typeof b.sum === 'object' ? b.sum : {}, { at: Date.now() });
    await L.redis('SET', 'progress:' + a.user.login, s);
    await L.redis('SET', 'sum:' + a.user.login, JSON.stringify(sum).slice(0, 2000));
    L.send(res, 200, { ok: true });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
