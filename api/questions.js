// GET /api/questions — savollar faqat kirgan foydalanuvchiga beriladi
// GET /api/questions?trial=20 (yoki 50) — mehmon uchun tasodifiy sinov testi (loginsiz)
const crypto = require('crypto');
const L = require('./_lib');
const ALL = require('./_questions.json');
const QUESTIONS = JSON.stringify(ALL);
let BOT = '';
try { BOT = require('./_bot_config.json').bot_username || ''; } catch (e) {}

module.exports = async (req, res) => {
  try {
    const trial = parseInt(new URL(req.url, 'http://x').searchParams.get('trial'), 10);
    if (trial) {
      const n = trial === 50 ? 50 : 20, idx = [...ALL.keys()];
      for (let i = idx.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      return L.send(res, 200, { questions: idx.slice(0, n).map(i => ALL[i]), bot: BOT });
    }
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(QUESTIONS);
  } catch (e) { console.error(e); L.send(res, 500, { error: 'Server xatosi: ' + e.message }); }
};
