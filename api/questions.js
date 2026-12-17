// GET /api/questions — savollar faqat kirgan foydalanuvchiga beriladi
const L = require('./_lib');
const QUESTIONS = JSON.stringify(require('./_questions.json'));
module.exports = async (req, res) => {
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(QUESTIONS);
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
