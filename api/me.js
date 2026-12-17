// GET /api/me — foydalanuvchi holati va saqlangan natijalari
const L = require('./_lib');
module.exports = async (req, res) => {
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    const p = await L.redis('GET', 'progress:' + a.user.login);
    L.send(res, 200, { user: L.publicUser(a.user), progress: p ? JSON.parse(p) : null });
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
