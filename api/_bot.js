// Telegram test boti (Vercel versiyasi): guruhlarga test, reyting, shaxsiy chat.
// Ma'lumotlar Upstash Redis'da "bot:" bilan boshlanadigan kalitlarda saqlanadi.
const crypto = require('crypto');
const L = require('./_lib');

const CFG = Object.assign({
  utc_offset_hours: 5, quiz_batches: [], batch_delay_seconds: 3, daily_rating_time: '21:00',
  weekly_rating_weekday: 6, shuffle_options: true, random_order: true, catch_up_minutes: 30,
  private_members_only: true, group_links: [], webapp_url: '',
}, require('./_bot_config.json'));
const Q = require('./_bot_questions.json');
const TOKEN = () => String(process.env.BOT_TOKEN || '').trim();
const GROUPS = (CFG.groups || []).filter(g => g.chat_id).map(g => ({ chat_id: Number(g.chat_id), topic_id: g.topic_id || null }));
const KEEP = 10 * 86400;  // kunlik ma'lumot necha soniya saqlanadi

const secretOf = what => crypto.createHmac('sha256', (process.env.TOKEN_SECRET || '') + '|' + TOKEN()).update(what).digest('hex').slice(0, 32);
const webhookSecret = () => secretOf('tg-webhook');
const cronKey = () => secretOf('cron').slice(0, 24);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- Redis ---------- */
const R = L.redis;
async function pipe(cmds) {
  if (!cmds.length) return [];
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL) + '/pipeline';
  const tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds.map(c => c.map(String))) });
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error('Redis pipeline: ' + JSON.stringify(j).slice(0, 200));
  return j.map(x => x.result);
}

/* ---------- vaqt (Toshkent) ---------- */
function now() {  // "mahalliy" vaqt: UTC soat maydonlari mahalliy vaqtni ko'rsatadi
  return new Date(Date.now() + CFG.utc_offset_hours * 3600e3);
}
const dayStr = d => d.toISOString().slice(0, 10);
const lastDays = (n, d = now()) => Array.from({ length: n }, (_, i) => dayStr(new Date(d.getTime() - i * 86400e3)));
const fmtDay = s => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);

/* ---------- Telegram ---------- */
async function tg(method, params = {}) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch('https://api.telegram.org/bot' + TOKEN() + '/' + method, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) });
      const j = await r.json();
      if (!j.ok) {
        if (j.parameters && j.parameters.retry_after && i < 2) { await sleep(Math.min(j.parameters.retry_after, 10) * 1000); continue; }
        throw Object.assign(new Error(method + ': ' + (j.description || 'xato')), { tg: true });
      }
      return j.result;
    } catch (e) { last = e; if (e.tg) throw e; await sleep(1000 * (i + 1)); }
  }
  throw last;
}
const imgUrl = p => String(CFG.webapp_url || '').replace(/\/$/, '') + '/' + String(p).replace(/^\//, '');

async function sendQuiz(params, image) {
  if (image) {
    const url = imgUrl(image);
    if (!(await R('GET', 'bot:nomedia'))) {
      try { return await tg('sendPoll', Object.assign({}, params, { media: { type: 'photo', media: url } })); }
      catch (e) { if (!e.tg) throw e; await R('SET', 'bot:nomedia', '1', 'EX', 86400); }
    }
    const ph = { chat_id: params.chat_id, photo: url };
    if (params.message_thread_id) ph.message_thread_id = params.message_thread_id;
    await tg('sendPhoto', ph);
  }
  return tg('sendPoll', params);
}
function sendText(chat_id, text, thread, extra) {
  const p = Object.assign({ chat_id, text }, extra || {});
  if (thread) p.message_thread_id = thread;
  return tg('sendMessage', p);
}

/* ---------- testlar ---------- */
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function pickIndex() {
  const n = Q.length;
  if (!CFG.random_order) {
    const i = (parseInt(await R('GET', 'bot:next_q'), 10) || 0) % n;
    await R('SET', 'bot:next_q', i + 1);
    return i;
  }
  const [d, u, size] = await pipe([['GET', 'bot:deck'], ['GET', 'bot:deck_used'], ['GET', 'bot:deck_size']]);
  let deck = d ? JSON.parse(d) : [], used = u ? JSON.parse(u) : [];
  if ((parseInt(size, 10) || 0) !== n) {   // savollar soni o'zgardi: ishlatilmaganlaridan yangi to'plam
    const s = new Set(used);
    deck = shuffle([...Array(n).keys()].filter(i => !s.has(i)));
  }
  if (!deck.length) { deck = shuffle([...Array(n).keys()]); used = []; }
  const idx = deck.shift();
  used.push(idx);
  await pipe([['SET', 'bot:deck', JSON.stringify(deck)], ['SET', 'bot:deck_used', JSON.stringify(used)], ['SET', 'bot:deck_size', n]]);
  return idx;
}

async function sendQuizTo(g, idx) {
  const item = Q[idx];
  let opts = item.options.slice();
  const right = opts[item.correct];
  if (CFG.shuffle_options && item.shuffle !== false) shuffle(opts);
  const correct = opts.indexOf(right);
  const params = { chat_id: g.chat_id, question: item.q, options: opts.map(text => ({ text })), type: 'quiz',
    is_anonymous: false, correct_option_id: correct };
  if (item.explain) params.explanation = item.explain;
  if (g.topic_id) params.message_thread_id = g.topic_id;
  const msg = await sendQuiz(params, item.image);
  await R('SET', 'bot:poll:' + msg.poll.id, JSON.stringify({ c: correct, ch: g.chat_id }), 'EX', 30 * 86400);
}

async function sendNextQuiz(groups) {
  const idx = await pickIndex();
  for (const g of groups || GROUPS) {
    try { await sendQuizTo(g, idx); } catch (e) { console.log('Test yuborishda xato (' + g.chat_id + '):', e.message); }
  }
}

async function sendBatch(groups, count) {
  if (count > 1) for (const g of groups) {
    try { await sendText(g.chat_id, `📝 Test boshlandi: ${count} ta savol. Omad!`, g.topic_id); } catch (e) { console.log(e.message); }
  }
  for (let i = 0; i < count; i++) {
    await sendNextQuiz(groups);
    if (i < count - 1) await sleep(Math.min(CFG.batch_delay_seconds || 3, 3) * 1000);
  }
}

/* ---------- javoblar va reyting ---------- */
function fullName(u) {
  let n = ((u.first_name || '') + ' ' + (u.last_name || '')).trim();
  if (u.username) n += ' (@' + u.username + ')';
  return n.trim() || String(u.id);
}

async function onPollAnswer(pa) {
  if (!pa.option_ids || !pa.option_ids.length || !pa.user) return;
  const p = await R('GET', 'bot:poll:' + pa.poll_id);
  if (!p) return;
  const { c, ch } = JSON.parse(p), uid = pa.user.id;
  // faqat birinchi javob hisoblanadi
  if (!(await R('SET', 'bot:ans:' + pa.poll_id + ':' + uid, '1', 'NX', 'EX', 30 * 86400))) return;
  const ok = pa.option_ids[0] === c ? 1 : 0, d = dayStr(now());
  await pipe([
    ['HSET', 'bot:names', uid, fullName(pa.user)],
    ['HINCRBY', `bot:ok:${ch}:all`, uid, ok], ['HINCRBY', `bot:n:${ch}:all`, uid, 1],
    ['HINCRBY', `bot:ok:${ch}:${d}`, uid, ok], ['HINCRBY', `bot:n:${ch}:${d}`, uid, 1],
    ['EXPIRE', `bot:ok:${ch}:${d}`, KEEP], ['EXPIRE', `bot:n:${ch}:${d}`, KEEP],
  ]);
}

const toObj = arr => { const o = {}; for (let i = 0; arr && i < arr.length; i += 2) o[arr[i]] = parseInt(arr[i + 1], 10) || 0; return o; };

async function ratingText(chat, days, title, limit = 10) {
  const parts = days ? days : ['all'];
  const res = await pipe(parts.flatMap(p => [['HGETALL', `bot:ok:${chat}:${p}`], ['HGETALL', `bot:n:${chat}:${p}`]]));
  const ok = {}, n = {};
  for (let i = 0; i < parts.length; i++) {
    const a = toObj(res[2 * i]), b = toObj(res[2 * i + 1]);
    for (const k in a) ok[k] = (ok[k] || 0) + a[k];
    for (const k in b) n[k] = (n[k] || 0) + b[k];
  }
  const rows = Object.keys(n).map(k => [k, ok[k] || 0, n[k]]).sort((x, y) => y[1] - x[1] || x[2] - y[2]).slice(0, limit);
  if (!rows.length) return `🏆 ${title}\n\nHali hech kim javob bermadi.`;
  const names = await R('HMGET', 'bot:names', ...rows.map(r => r[0]));
  const medals = ['🥇', '🥈', '🥉'];
  return [`🏆 ${title}\n`, ...rows.map((r, i) => `${medals[i] || (i + 1) + '.'} ${names[i] || r[0]} — ${r[1]} ball (${r[2]} ta javobdan)`)].join('\n');
}

/* ---------- jadval (cron har daqiqada chaqiradi) ---------- */
async function checkSchedule() {
  const done = [];
  if (!GROUPS.length) return done;
  const t = now(), today = dayStr(t), mins = t.getUTCHours() * 60 + t.getUTCMinutes();
  const at = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const inWin = hhmm => mins >= at(hhmm) && mins < at(hhmm) + CFG.catch_up_minutes;
  const plan = CFG.quiz_batches && CFG.quiz_batches.length ? CFG.quiz_batches.map(b => [b.time, parseInt(b.count, 10) || 1])
    : (CFG.quiz_times || []).map(x => [x, 1]);
  for (const [time, count] of plan) {
    if (!inWin(time)) continue;
    if (!(await R('SET', `bot:done:quiz:${today}:${time}`, '1', 'NX', 'EX', 3 * 86400))) continue;
    await sendBatch(GROUPS, count);
    done.push('quiz ' + time);
  }
  if (inWin(CFG.daily_rating_time) && await R('SET', `bot:done:rating:${today}`, '1', 'NX', 'EX', 3 * 86400)) {
    // Python: 0=dushanba ... 6=yakshanba;  JS: 0=yakshanba
    const wd = (t.getUTCDay() + 6) % 7;
    for (const g of GROUPS) {
      let text = await ratingText(g.chat_id, [today], `Bugungi reyting (${fmtDay(today)})`);
      if (wd === CFG.weekly_rating_weekday) text += '\n\n' + await ratingText(g.chat_id, lastDays(7), 'Haftalik reyting');
      try { await sendText(g.chat_id, text, g.topic_id); } catch (e) { console.log('Reyting yuborishda xato:', e.message); }
    }
    done.push('rating');
  }
  return done;
}

/* ---------- buyruqlar ---------- */
const group = id => GROUPS.find(g => g.chat_id === id);
async function isAdmin(msg) {
  const chat = msg.chat.id;
  if (!group(chat)) return false;
  if (msg.sender_chat && msg.sender_chat.id === chat) return true;
  if (!msg.from) return false;
  try { const m = await tg('getChatMember', { chat_id: chat, user_id: msg.from.id }); return ['creator', 'administrator'].includes(m.status); }
  catch (e) { return false; }
}
async function isMember(uid) {
  for (const g of GROUPS) {
    try { const m = await tg('getChatMember', { chat_id: g.chat_id, user_id: uid });
      if (['creator', 'administrator', 'member', 'restricted'].includes(m.status)) return true; } catch (e) {}
  }
  return false;
}
const links = () => [].concat(CFG.group_links || []);
const BTN_APP = '📱 Ilovada test yechish', BTN_RES = '📊 Natijalarim', BTN_GROUP = '👥 Guruhda test ishlash';
const BTN_LOGIN = '🔑 Login-parol olish', BTN_CANCEL = '❌ Bekor qilish', BTN_CONTACT = '📱 Raqamni yuborish';
function keyboard() {
  const rows = [];
  if (CFG.webapp_url) rows.push([{ text: BTN_APP, web_app: { url: CFG.webapp_url } }]);
  rows.push([{ text: BTN_RES }, { text: BTN_GROUP }]);
  rows.push([{ text: BTN_LOGIN }]);
  return { keyboard: rows, resize_keyboard: true };
}
const sendPrivate = (chat, text) => tg('sendMessage', { chat_id: chat, text, reply_markup: keyboard() });
function linkButtons(label) {
  const l = links();
  return l.map((url, i) => [{ text: label + (l.length > 1 ? ` (${i + 1})` : ''), url }]);
}
async function sendJoin(chat) {
  const p = { chat_id: chat, text: "Test faqat guruhimiz a'zolari uchun.\n\nAvval guruhga qo'shiling, so'ng test tugmasini qayta bosing 👇\n\nIlovaga login-parol olish uchun /login deb yozing." };
  if (links().length) p.reply_markup = { inline_keyboard: linkButtons("👥 Guruhga qo'shilish") };
  await tg('sendMessage', p);
}
async function sendInvite(chat) {
  const p = { chat_id: chat, text: "👥 Guruhimizda har kuni boshqa o'quvchilar bilan birga test ishlaymiz!\n\n• Har kuni yangi testlar\n• Kunlik va haftalik reyting\n• Savollarni birga muhokama qilamiz\n\nXohlasangiz, guruhga qo'shiling 👇" };
  if (links().length) p.reply_markup = { inline_keyboard: linkButtons("👥 Guruhga o'tish") };
  await tg('sendMessage', p);
}
const TICKETS = Math.floor(Q.length / 20);

async function personalStats(uid) {
  const rows = ((await R('LRANGE', 'bot:res:' + uid, 0, -1)) || []).map(x => JSON.parse(x));  // [score, total, at, ticket]
  if (!rows.length) return 'Siz hali test yechmagansiz. Boshlash uchun tugmani bosing 👇';
  const right = rows.reduce((s, r) => s + r[0], 0), all = rows.reduce((s, r) => s + r[1], 0);
  const passed = rows.filter(r => r[1] === 20 && r[0] >= 18).length;
  const tk = new Set(rows.filter(r => r[3] && r[0] >= 18).map(r => r[3])).size;
  const lines = ['📊 Natijalaringiz\n', `Yechilgan testlar: ${rows.length}`, `O'rtacha natija: ${Math.round(right * 100 / (all || 1))}%`,
    `20 talik testdan o'tganlar: ${passed}`, `O'tilgan biletlar: ${tk} / ${TICKETS}\n`, 'Oxirgi testlar:'];
  for (const [sc, tot, at, t] of rows.slice(0, 5))
    lines.push(`• ${at.slice(8, 10)}.${at.slice(5, 7)} ${at.slice(11, 16)} — ${sc}/${tot}${t ? ` (${t}-bilet)` : ''}`);
  return lines.join('\n');
}

async function onWebapp(msg, user) {
  let d, score, total, ticket;
  try {
    d = JSON.parse(msg.web_app_data.data); score = parseInt(d.s, 10); total = parseInt(d.n, 10);
    ticket = d.t ? parseInt(d.t, 10) : null;
    if (!(score >= 0 && score <= total && total <= 500)) throw new Error('chegaradan tashqari');
  } catch (e) { console.log('Ilova natijasini o\'qishda xato:', e.message); return; }
  const at = now().toISOString().slice(0, 19);
  const cmds = [['HSET', 'bot:names', user.id, fullName(user)]];
  if (total > 0) cmds.push(['LPUSH', 'bot:res:' + user.id, JSON.stringify([score, total, at, total === 20 ? ticket : null])],
    ['LTRIM', 'bot:res:' + user.id, 0, 499]);
  await pipe(cmds);
  let text = `${ticket ? `📱 ${ticket}-bilet natijasi` : '📱 Ilovadagi test natijasi'}: ${score} / ${total}`;
  if (total === 20) text += score >= 18 ? "\n✅ Imtihondan o'tdingiz!" : "\n❌ O'tish uchun kamida 18 ta kerak.";
  await sendPrivate(msg.chat.id, text + '\n\nNatija «📊 Natijalarim»ga qo\'shildi.');
}

/* ---------- botda login-parol so'rash ---------- */
const reqKey = uid => 'bot:req:' + uid, stKey = uid => 'bot:st:' + uid;
async function getReq(uid) { const v = await R('GET', reqKey(uid)); return v ? JSON.parse(v) : null; }

async function loginStart(chat, user) {
  const r = await getReq(user.id);
  if (r && r.status === 'approved')
    return sendPrivate(chat, `Sizda login bor: ${r.login}\n\nParolni unutgan bo'lsangiz, ustozga yozing — u yangi parol beradi.`);
  if (r && r.status === 'pending')
    return sendPrivate(chat, "⏳ So'rovingiz ustozga yuborilgan. Tasdiqlangach, login va parol shu yerga keladi.");
  await R('SET', stKey(user.id), JSON.stringify({ s: 'name' }), 'EX', 3600);
  await tg('sendMessage', { chat_id: chat, text: "🔑 Login-parol olish\n\n1/2. Ism va familiyangizni yozing.\nMasalan: Aliyev Vali",
    reply_markup: { keyboard: [[{ text: BTN_CANCEL }]], resize_keyboard: true } });
}

async function loginStep(msg, user, st, text) {
  const chat = msg.chat.id;
  if (text === BTN_CANCEL || text === '/cancel') { await R('DEL', stKey(user.id)); return sendPrivate(chat, 'Bekor qilindi.'); }
  if (st.s === 'name') {
    const name = text.replace(/\s+/g, ' ').trim();
    if (name.length < 3 || name.length > 60 || name.startsWith('/') || !/\p{L}/u.test(name))
      return tg('sendMessage', { chat_id: chat, text: "Ism va familiyangizni to'liq yozing. Masalan: Aliyev Vali" });
    await R('SET', stKey(user.id), JSON.stringify({ s: 'phone', name }), 'EX', 3600);
    return tg('sendMessage', { chat_id: chat, text: "2/2. Telefon raqamingizni yuboring — pastdagi «📱 Raqamni yuborish» tugmasini bosing.",
      reply_markup: { keyboard: [[{ text: BTN_CONTACT, request_contact: true }], [{ text: BTN_CANCEL }]], resize_keyboard: true } });
  }
  if (st.s === 'phone') {
    let phone = '';
    if (msg.contact && (!msg.contact.user_id || msg.contact.user_id === user.id)) phone = String(msg.contact.phone_number || '');
    else if (/^[+\d\s()-]{9,20}$/.test(text) && text.replace(/\D/g, '').length >= 9) phone = text;
    if (!phone) return tg('sendMessage', { chat_id: chat, text: "Pastdagi «📱 Raqamni yuborish» tugmasini bosing yoki raqamni yozing: +998 90 123 45 67" });
    if (!phone.startsWith('+') && phone.replace(/\D/g, '').length >= 12) phone = '+' + phone.replace(/\D/g, '');
    const req = { uid: user.id, name: st.name, phone, tg: fullName(user), username: user.username || '', at: Date.now(), status: 'pending' };
    await pipe([['SET', reqKey(user.id), JSON.stringify(req)], ['SADD', 'bot:reqs', user.id], ['DEL', stKey(user.id)]]);
    await sendPrivate(chat, "✅ So'rovingiz ustozga yuborildi!\n\nUstoz tasdiqlagach, login va parol shu yerga keladi. Odatda bu ko'p vaqt olmaydi.");
    for (const a of [].concat(CFG.admin_tg_ids || [])) {
      try { await tg('sendMessage', { chat_id: a, text: `🆕 Login so'rovi\n\n👤 ${req.name}\n📞 ${req.phone}\n✈️ ${req.tg}\n\nIlovada tasdiqlang: Boshqaruv paneli → So'rovlar`,
        reply_markup: CFG.webapp_url ? { inline_keyboard: [[{ text: '📱 Ilovani ochish', web_app: { url: CFG.webapp_url } }]] } : undefined }); } catch (e) { console.log(e.message); }
    }
  }
}

// ilovadagi admin tasdiqlaganda chaqiriladi
async function sendCredentials(uid, login, pass, days) {
  const url = CFG.webapp_url || '';
  let text = `✅ So'rovingiz tasdiqlandi!\n\nLogin: ${login}\nParol: ${pass}`;
  if (days) text += `\nMuddat: ${days} kun`;
  text += `\n\nPastdagi tugma orqali ilovaga kiring 👇\nLogin faqat birinchi kirgan qurilmangizda ishlaydi.`;
  const p = { chat_id: uid, text };
  if (url) p.reply_markup = { inline_keyboard: [[{ text: '📱 Ilovaga kirish', web_app: { url } }]] };
  return tg('sendMessage', p);
}

async function onPrivate(msg, text) {
  const chat = msg.chat.id, user = msg.from || {};
  if (msg.web_app_data) return onWebapp(msg, user);
  const stRaw = await R('GET', stKey(user.id));
  if (stRaw) {
    const isMenu = [BTN_RES, BTN_GROUP, BTN_LOGIN].includes(text) || (text.startsWith('/') && text !== '/cancel');
    if (!isMenu) return loginStep(msg, user, JSON.parse(stRaw), text);
    await R('DEL', stKey(user.id));
  }
  if (text === BTN_LOGIN || /^\/start\s+login/i.test(text) || /^\/login\b/i.test(text)) return loginStart(chat, user);
  const cmd = text ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : '';
  if (cmd === '/id') return sendPrivate(chat, 'Sizning ID: ' + chat);
  if (cmd === '/guruh' || text === BTN_GROUP) return sendInvite(chat);
  if (cmd === '/natija' || text === BTN_RES) return sendPrivate(chat, await personalStats(user.id));
  if (CFG.private_members_only && !(await isMember(user.id))) return sendJoin(chat);
  if (CFG.webapp_url) return sendPrivate(chat, `Salom! Testlar endi ilovada 📱\n\n${BTN_APP} — biletlar, imtihon, 50 va 200 talik testlar\n${BTN_RES} — natijalaringiz\n${BTN_GROUP} — guruhda boshqa o'quvchilar bilan\n\nPastdagi tugmani bosing 👇`);
  return sendPrivate(chat, 'Test yechish hozircha ilovada. Ilova tez orada ishga tushadi.');
}

async function onMessage(msg) {
  const text = (msg.text || '').trim();
  if (msg.chat.type === 'private') return onPrivate(msg, text);
  if (!text.startsWith('/')) return;
  const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase(), chat = msg.chat.id;
  const thread = msg.is_topic_message ? msg.message_thread_id : null;
  if (cmd === '/id') {
    let t = 'Bu chat ID: ' + chat;
    if (thread) t += '\nBu topik ID: ' + thread;
    else if (msg.chat.is_forum) t += '\nBu umumiy (General) topik. Kerakli topik ichida /id yozing.';
    return sendText(chat, t, thread);
  }
  if (cmd === '/reyting' || cmd === '/rating') return sendText(chat, await ratingText(chat, null, 'Umumiy reyting'), thread);
  if (cmd === '/hafta') return sendText(chat, await ratingText(chat, lastDays(7), "So'nggi 7 kun reytingi"), thread);
  if (cmd === '/test') {
    if (!(await isAdmin(msg))) return sendText(chat, 'Bu buyruq faqat guruh adminlari uchun.', thread);
    const n = parseInt(text.split(/\s+/)[1], 10);
    return sendBatch([group(chat)], Math.max(1, Math.min(n || 1, 10)));
  }
  if (cmd === '/start') return sendText(chat, "Salom! Men har kuni guruhga YHQ bo'yicha test tashlayman.\n/reyting — umumiy reyting\n/hafta — haftalik reyting", thread);
}

async function onCallback(cq) {
  try { await tg('answerCallbackQuery', { callback_query_id: cq.id }); } catch (e) {}
  const chat = cq.message && cq.message.chat ? cq.message.chat.id : cq.from.id;
  if (String(cq.data || '').startsWith('bilet:')) await onPrivate({ chat: { id: chat, type: 'private' }, from: cq.from }, '');
}

async function handleUpdate(u) {
  if (u.update_id && !(await R('SET', 'bot:upd:' + u.update_id, '1', 'NX', 'EX', 86400))) return;  // takror kelsa
  if (u.poll_answer) return onPollAnswer(u.poll_answer);
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.message) return onMessage(u.message);
}

module.exports = { CFG, Q, GROUPS, tg, pipe, sendCredentials, getReq, reqKey, webhookSecret, cronKey, checkSchedule, handleUpdate, ratingText, now, dayStr };
