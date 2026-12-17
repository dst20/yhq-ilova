// /api/bot
//   Telegram shu manzilga yangiliklarni yuboradi (webhook).
//   Admin panelidagi «🤖 Telegram bot» tugmasi ham shu yerga keladi (botni ulash / holatini ko'rish).
const L = require('./_lib');
const B = require('./_bot');

async function importOld() {
  // kompyuterdagi bot.db dan ko'chirilgan eski reyting (bir marta yuklanadi)
  let data;
  try { data = require('./_bot_import.json'); } catch (e) { return 'eski ma\'lumot fayli yo‘q'; }
  if (!(await L.redis('SET', 'bot:imported', String(Date.now()), 'NX'))) return 'avval yuklangan';
  for (let i = 0; i < data.length; i += 100) await B.pipe(data.slice(i, i + 100));
  return data.length + ' ta yozuv yuklandi';
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return L.send(res, 200, { ok: true, bot: 'yhq' });

  /* ---------- Telegram webhook ---------- */
  if (req.headers['x-telegram-bot-api-secret-token'] !== undefined) {
    if (req.headers['x-telegram-bot-api-secret-token'] !== B.webhookSecret()) return L.send(res, 403, { error: 'secret' });
    try { await B.handleUpdate(await L.body(req)); } catch (e) { console.log('Xato:', e.message); }
    return L.send(res, 200, { ok: true });   // xato bo'lsa ham 200: Telegram qayta-qayta yubormasin
  }

  /* ---------- admin: botni ulash / holat ---------- */
  try {
    const a = await L.auth(req);
    if (!a.user) return L.send(res, 401, a);
    if (a.user.role !== 'admin') return L.send(res, 403, { error: 'Faqat admin uchun' });
    if (!process.env.BOT_TOKEN) return L.send(res, 400, { error: 'Vercel’da BOT_TOKEN qo‘shilmagan (Environment Variables)' });
    const b = await L.body(req);
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const base = 'https://' + host;
    const out = { groups: B.GROUPS.length, questions: B.Q.length };
    const me = await B.tg('getMe');
    out.username = me.username;
    if (b.action === 'setup') {
      await B.tg('setWebhook', { url: base + '/api/bot', secret_token: B.webhookSecret(),
        allowed_updates: ['message', 'poll_answer', 'callback_query'], max_connections: 20 });
      out.imported = await importOld();
    }
    if (b.action === 'test_rating') {
      for (const g of B.GROUPS) out.preview = await B.ratingText(g.chat_id, null, 'Umumiy reyting');
    }
    const w = await B.tg('getWebhookInfo');
    out.connected = w.url === base + '/api/bot';
    out.webhookUrl = w.url || '';
    out.pending = w.pending_update_count || 0;
    out.lastError = w.last_error_message ? w.last_error_message + ' (' + new Date(w.last_error_date * 1000).toLocaleString('uz') + ')' : '';
    out.cronUrl = base + '/api/cron?key=' + B.cronKey();
    const lc = await L.redis('GET', 'bot:lastcron');
    out.lastCron = lc ? Number(lc) : 0;
    return L.send(res, 200, out);
  } catch (e) {
    return L.send(res, 500, { error: e.message });
  }
};
