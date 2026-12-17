// /api/cron?key=...  — cron-job.org har daqiqada chaqiradi.
// Belgilangan vaqtlarda guruhlarga test va kechqurun reyting yuboradi.
const L = require('./_lib');
const B = require('./_bot');

module.exports = async (req, res) => {
  const key = new URL(req.url, 'http://x').searchParams.get('key') || '';
  if (!process.env.BOT_TOKEN || !L.same(key, B.cronKey())) return L.send(res, 403, { error: 'kalit noto‘g‘ri' });
  try {
    await L.redis('SET', 'bot:lastcron', String(Date.now()));
    const done = await B.checkSchedule();
    return L.send(res, 200, { ok: true, time: B.now().toISOString().slice(11, 16), done });
  } catch (e) {
    console.log('Cron xato:', e.message);
    return L.send(res, 500, { error: e.message });
  }
};
