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

async function sendBatch(groups, count, manual) {
  const plans = [];
  for (const g of groups) {
    const plan = manual ? null : await todayChoice(g.chat_id);
    const c = plan && plan.n ? plan.n : count;
    plans.push({ g, plan, c });
    let intro = c > 1 ? `📝 Test boshlandi: ${c} ta savol. Omad!` : '';
    if (plan && plan.title) intro = `📝 Test boshlandi: ${c} ta savol\n🎯 Mavzu: ${plan.title}\n🥇 Tanlagan: ${plan.name}\n\nOmad!`;
    if (intro) { try { await sendText(g.chat_id, intro, g.topic_id); } catch (e) { console.log(e.message); } }
  }
  const max = Math.max(...plans.map(p => p.c));
  for (let i = 0; i < max; i++) {
    const common = plans.filter(p => i < p.c && !(p.plan && p.plan.pool));
    if (common.length) await sendNextQuiz(common.map(p => p.g));
    for (const p of plans.filter(p => i < p.c && p.plan && p.plan.pool)) {
      try { await sendQuizTo(p.g, await topicPick(p.g.chat_id, p.plan.pool)); } catch (e) { console.log('Mavzu testi xatosi:', e.message); }
    }
    if (i < max - 1) await sleep(Math.min(CFG.batch_delay_seconds || 3, 3) * 1000);
  }
}

/* ---------- g'olib ertangi mavzuni tanlaydi ---------- */
let TOPICS = [];
try { TOPICS = (require('../topics.json').topics || []).filter(t => !t.home); } catch (e) { console.log('topics.json topilmadi'); }
const shortT = t => String(t || '').replace(/^\d+(–\d+)?-bob(lar)?\.\s*/, '').slice(0, 34);
const CHOICE_COUNTS = [3, 5, 7, 10];
const choiceKey = (chat, day) => `bot:choice:${chat}:${day}`;
const tomorrow = () => dayStr(new Date(now().getTime() + 86400e3));
function poolOf(ti, si) {
  const t = TOPICS[ti]; if (!t) return [];
  const secs = si == null ? t.sections : [t.sections[si]].filter(Boolean);
  return [...new Set(secs.flatMap(x => x.q))].map(n => n - 1).filter(i => i >= 0 && i < Q.length);
}
async function todayChoice(chat) {
  const v = await R('GET', choiceKey(chat, dayStr(now())));
  if (!v) return null;
  const c = JSON.parse(v);
  if (!c.n && c.t == null) return null;
  const pool = c.t != null ? poolOf(c.t, c.s) : null;
  return Object.assign(c, { pool: pool && pool.length ? pool : null });
}
async function topicPick(chat, pool) {
  const key = `bot:tdeck:${chat}:${dayStr(now())}`;
  let deck = JSON.parse((await R('GET', key)) || '[]');
  if (!deck.length) deck = shuffle(pool.slice());
  const idx = deck.shift();
  await R('SET', key, JSON.stringify(deck), 'EX', 2 * 86400);
  return idx;
}
function firstBatchMin() {
  const b = (CFG.quiz_batches && CFG.quiz_batches[0] && CFG.quiz_batches[0].time) || (CFG.quiz_times || [])[0] || '09:00';
  const [h, m] = b.split(':').map(Number); return { min: h * 60 + m, text: b };
}
function topicKeyboard() {
  const rows = [];
  for (let i = 0; i < TOPICS.length; i += 2)
    rows.push(TOPICS.slice(i, i + 2).map((t, k) => ({ text: shortT(t.title), callback_data: 'ch:t:' + (i + k) })));
  rows.push([{ text: '🎲 Aralash (barcha mavzular)', callback_data: 'ch:t:x' }]);
  return { inline_keyboard: rows };
}
function countKeyboard() {
  return { inline_keyboard: [CHOICE_COUNTS.map(n => ({ text: String(n), callback_data: 'ch:n:' + n })), [{ text: '⬅️ Mavzuni qayta tanlash', callback_data: 'ch:back' }]] };
}
async function offerChoice(g, today) {
  const [ok, n] = await pipe([['HGETALL', `bot:ok:${g.chat_id}:${today}`], ['HGETALL', `bot:n:${g.chat_id}:${today}`]]);
  const a = toObj(ok), b = toObj(n);
  const top = Object.keys(b).map(k => [k, a[k] || 0, b[k]]).sort((x, y) => y[1] - x[1] || x[2] - y[2])[0];
  if (!top || !top[1]) return;
  const uid = +top[0], name = (await R('HGET', 'bot:names', uid)) || 'G\'olib';
  const day = tomorrow(), fb = firstBatchMin();
  const msg = await sendText(g.chat_id, `🥇 Bugungi g'olib: ${name}!\n\nErtangi testlar mavzusini va har soatdagi savollar sonini siz tanlaysiz 👇\n⏰ Ertaga ${fb.text} gacha tanlang. Tanlanmasa, odatdagidek aralash savollar tushadi.`,
    g.topic_id, { reply_markup: topicKeyboard() });
  await pipe([['SET', choiceKey(g.chat_id, day), JSON.stringify({ uid, name, t: null, s: null, n: null, msg: msg.message_id }), 'EX', 3 * 86400],
    ['SET', `bot:choice_pending:${g.chat_id}`, day, 'EX', 2 * 86400]]);
}
async function onChoice(cq, data) {
  const chat = cq.message && cq.message.chat ? cq.message.chat.id : null;
  const answer = (text, alert) => tg('answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: !!alert }).catch(() => {});
  if (!chat) return answer();
  const day = await R('GET', `bot:choice_pending:${chat}`);
  const raw = day && await R('GET', choiceKey(chat, day));
  if (!raw) return answer('Tanlov muddati tugagan', true);
  const c = JSON.parse(raw);
  if (cq.from.id !== c.uid) return answer(`Faqat bugungi g'olib (${c.name}) tanlaydi 🥇`, true);
  const t = now(), fb = firstBatchMin();
  if (day === dayStr(t) && t.getUTCHours() * 60 + t.getUTCMinutes() >= fb.min) return answer('Tanlov vaqti tugadi ⏰', true);
  const edit = (text, markup) => tg('editMessageText', { chat_id: chat, message_id: cq.message.message_id, text, reply_markup: markup || { inline_keyboard: [] } }).catch(e => console.log(e.message));
  const save = () => R('SET', choiceKey(chat, day), JSON.stringify(c), 'EX', 3 * 86400);
  const head = `🥇 ${c.name}, ertangi test uchun tanlov:\n`;
  if (data === 'ch:back') { c.t = null; c.s = null; await save(); await answer(); return edit(head + '\n1) Mavzuni tanlang 👇', topicKeyboard()); }
  const p = data.split(':');
  if (p[1] === 't') {
    if (p[2] === 'x') { c.t = null; c.s = null; c.title = 'Aralash (barcha mavzular)'; }
    else {
      const ti = +p[2], T = TOPICS[ti]; if (!T) return answer();
      c.t = ti; c.s = null; c.title = shortT(T.title);
      if (T.sections.length > 1) {
        await save(); await answer();
        const rows = T.sections.map((x, k) => [{ text: `${x.title.slice(0, 40)} (${x.q.length})`, callback_data: `ch:s:${ti}:${k}` }]);
        rows.unshift([{ text: `📚 Hammasi (${poolOf(ti).length} ta savol)`, callback_data: `ch:s:${ti}:a` }]);
        rows.push([{ text: '⬅️ Orqaga', callback_data: 'ch:back' }]);
        return edit(head + `\n🎯 ${c.title}\n2) Bo'limni tanlang 👇`, { inline_keyboard: rows });
      }
    }
    await save(); await answer();
    return edit(head + `\n🎯 Mavzu: ${c.title}\n3) Har soatda nechta savol tushsin? 👇`, countKeyboard());
  }
  if (p[1] === 's') {
    const ti = +p[2], T = TOPICS[ti]; if (!T) return answer();
    c.t = ti;
    if (p[3] === 'a') { c.s = null; c.title = shortT(T.title); }
    else { c.s = +p[3]; c.title = shortT(T.title) + ' → ' + (T.sections[c.s] ? T.sections[c.s].title : ''); }
    await save(); await answer();
    return edit(head + `\n🎯 Mavzu: ${c.title}\n3) Har soatda nechta savol tushsin? 👇`, countKeyboard());
  }
  if (p[1] === 'n') {
    const n = +p[2]; if (!CHOICE_COUNTS.includes(n)) return answer();
    if (!c.title) c.title = 'Aralash (barcha mavzular)';
    c.n = n; await save(); await answer('✅ Saqlandi');
    return edit(`✅ ${c.name} ertangi testni tanladi!\n\n🎯 Mavzu: ${c.title}\n🔢 Har soatda: ${n} ta savol\n\nErtaga ${fb.text} dan boshlanadi. Tayyorlaning! 💪`);
  }
  return answer();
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
      let extra;
      if (wd === CFG.weekly_rating_weekday) {
        text += '\n\n' + await ratingText(g.chat_id, lastDays(7), 'Haftalik reyting');
        const dm = donateMarkup(true);   // haftada bir marta: qo'llab-quvvatlash tugmasi
        if (dm) { text += '\n\n' + (DON.group_text || "☕ Testlar sizga foyda bergan bo'lsa, loyihani qo'llab-quvvatlashingiz mumkin."); extra = { reply_markup: dm }; }
      }
      try { await sendText(g.chat_id, text, g.topic_id, extra); } catch (e) { console.log('Reyting yuborishda xato:', e.message); }
      if (CFG.winner_choice !== false) { try { await offerChoice(g, today); } catch (e) { console.log('G\'olib tanlovi xatosi:', e.message); } }
    }
    done.push('rating');
  }
  const dd = await dailyPrivate(t, today, mins, at);
  if (dd) done.push(dd);
  return done;
}

/* ---------- shaxsiy kunlik savol va eslatma ---------- */
const PD = Object.assign({ enabled: true, time: '19:30', count: 1, hours: 4, per_run: 20 }, CFG.private_daily || {});
const BTN_STOP = '🔕 Eslatmani o\'chirish';
function dailyMarkup() {
  const rows = [];
  if (CFG.webapp_url) rows.push([{ text: '📱 Ilovada test yechish', web_app: { url: CFG.webapp_url } }]);
  rows.push([{ text: BTN_STOP, callback_data: 'pm:off' }]);
  return { inline_keyboard: rows };
}
const deadChat = e => e && e.tg && /blocked|deactivated|chat not found|user not found|can't initiate|PEER_ID_INVALID|kicked/i.test(e.message);
async function addSubscriber(uid) {
  if (!(uid > 0)) return;
  if (await R('SISMEMBER', 'bot:pm_off', uid)) return;
  await R('SADD', 'bot:pm', uid);
}
async function dailyPrivate(t, today, mins, at) {
  if (!PD.enabled) return null;
  const start = at(PD.time);
  if (mins < start || mins >= start + PD.hours * 60) return null;
  // birinchi marta: guruhda javob bergan hamma foydalanuvchini ro'yxatga olamiz (botni boshlamaganlarga xabar bormaydi va ular o'chiriladi)
  if (await R('SET', 'bot:pm_seeded', '1', 'NX')) {
    const ids = ((await R('HKEYS', 'bot:names')) || []).filter(x => +x > 0);
    for (let i = 0; i < ids.length; i += 500) await R('SADD', 'bot:pm', ...ids.slice(i, i + 500));
    const off = (await R('SMEMBERS', 'bot:pm_off')) || [];
    if (off.length) await R('SREM', 'bot:pm', ...off);
  }
  const sentKey = 'bot:pm_sent:' + today;
  const todo = (await R('SDIFF', 'bot:pm', sentKey)) || [];
  if (!todo.length) return null;
  let qs = await R('GET', 'bot:pm_q:' + today);
  if (!qs) {
    const arr = [];
    for (let i = 0; i < Math.max(1, Math.min(PD.count, 5)); i++) arr.push(await pickIndex());
    await R('SET', 'bot:pm_q:' + today, JSON.stringify(arr), 'EX', 3 * 86400);
    qs = JSON.stringify(arr);
  }
  const idxs = JSON.parse(qs), batch = todo.slice(0, PD.per_run);
  await R('SADD', sentKey, ...batch); await R('EXPIRE', sentKey, 3 * 86400);
  const intro = PD.text || (idxs.length > 1 ? `🔔 Bugungi ${idxs.length} ta savol! Bilimingizni sinab ko'ring 👇` : "🔔 Bugungi savol! Bilimingizni sinab ko'ring 👇");
  let ok = 0, gone = 0;
  for (const uid of batch) {
    try {
      await tg('sendMessage', { chat_id: +uid, text: intro, reply_markup: dailyMarkup(), disable_notification: false });
      for (const i of idxs) await sendQuizTo({ chat_id: +uid }, i);
      ok++;
    } catch (e) {
      if (deadChat(e)) { gone++; await R('SREM', 'bot:pm', uid); }
      else console.log('Kunlik savol xatosi (' + uid + '):', e.message);
    }
    await sleep(60);
  }
  return `pm ${ok}/${batch.length}` + (gone ? ` (−${gone})` : '');
}
async function setReminder(chat, on) {
  if (on) await pipe([['SREM', 'bot:pm_off', chat], ['SADD', 'bot:pm', chat]]);
  else await pipe([['SADD', 'bot:pm_off', chat], ['SREM', 'bot:pm', chat]]);
  return tg('sendMessage', { chat_id: chat, text: on
    ? `🔔 Kunlik savol yoqildi. Har kuni soat ${PD.time} da sizga savol yuboriladi.\n\nO'chirish uchun: /eslatma`
    : "🔕 Kunlik savol o'chirildi.\n\nQayta yoqish uchun: /eslatma", reply_markup: keyboard() });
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
const BTN_DONATE = '☕ Qo\'llab-quvvatlash';
const DON = CFG.donate || {};
const donateOn = () => !!(DON.click_url || DON.payme_url || DON.tbc_url || DON.card);
// guruhda: botga o'tish tugmasi; botda: Click / Payme tugmalari
function donateMarkup(inGroup) {
  if (!donateOn()) return null;
  if (inGroup) return CFG.bot_username ? { inline_keyboard: [[{ text: '☕ Qo\'llab-quvvatlash', url: `https://t.me/${CFG.bot_username}?start=donat` }]] } : null;
  const row = [];
  if (DON.click_url) row.push({ text: '💳 Click', url: DON.click_url });
  if (DON.payme_url) row.push({ text: '💳 Payme', url: DON.payme_url });
  if (DON.tbc_url) row.push({ text: '💳 TBC Bank', url: DON.tbc_url });
  return row.length ? { inline_keyboard: [row] } : null;
}
async function sendDonate(chat) {
  let text = DON.text || "☕ Loyihani qo'llab-quvvatlash\n\nHar kuni tekin testlar, reyting va ilova ustida ishlashni davom ettirishimiz uchun istagan summangizni yuborishingiz mumkin. Rahmat! 🙏";
  if (DON.card) text += `\n\n💳 Karta: ${DON.card}${DON.owner ? '\n👤 ' + DON.owner : ''}`;
  const p = { chat_id: chat, text };
  const m = donateMarkup(false); if (m) p.reply_markup = m;
  return tg('sendMessage', p);
}
const BTN_NOPHOTO = '⏭ Rasmsiz yuborish';
const BTN_LOGIN = '🔑 Login-parol olish', BTN_CANCEL = '❌ Bekor qilish', BTN_CONTACT = '📱 Raqamni yuborish';
const BTN_CODE = '🔐 Kirish kodi';
function keyboard() {
  const rows = [];
  if (CFG.webapp_url) rows.push([{ text: BTN_APP, web_app: { url: CFG.webapp_url } }]);
  rows.push([{ text: BTN_RES }, { text: BTN_GROUP }]);
  rows.push([{ text: BTN_CODE }, { text: BTN_LOGIN }]);
  if (donateOn()) rows.push([{ text: BTN_DONATE }]);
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
  const [dok, dn] = await pipe([['HGET', `bot:ok:${uid}:all`, uid], ['HGET', `bot:n:${uid}:all`, uid]]);
  const daily = +dn ? `\n\n🔔 Kunlik savollar: ${+dok || 0} / ${+dn} to'g'ri` : '';
  if (!rows.length) return 'Siz hali ilovada test yechmagansiz. Boshlash uchun tugmani bosing 👇' + daily;
  const right = rows.reduce((s, r) => s + r[0], 0), all = rows.reduce((s, r) => s + r[1], 0);
  const passed = rows.filter(r => r[1] === 20 && r[0] >= 18).length;
  const tk = new Set(rows.filter(r => r[3] && r[0] >= 18).map(r => r[3])).size;
  const lines = ['📊 Natijalaringiz\n', `Yechilgan testlar: ${rows.length}`, `O'rtacha natija: ${Math.round(right * 100 / (all || 1))}%`,
    `20 talik testdan o'tganlar: ${passed}`, `O'tilgan biletlar: ${tk} / ${TICKETS}\n`, 'Oxirgi testlar:'];
  for (const [sc, tot, at, t] of rows.slice(0, 5))
    lines.push(`• ${at.slice(8, 10)}.${at.slice(5, 7)} ${at.slice(11, 16)} — ${sc}/${tot}${t ? ` (${t}-bilet)` : ''}`);
  return lines.join('\n') + daily;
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

/* ---------- botda login-parol so'rash: ism → telefon → tarif → to'lov cheki ---------- */
const reqKey = uid => 'bot:req:' + uid, stKey = uid => 'bot:st:' + uid;
async function getReq(uid) { const v = await R('GET', reqKey(uid)); return v ? JSON.parse(v) : null; }
const PLANS = CFG.plans || [];
const PAY = CFG.payment || {};
const ADMINS = [].concat(CFG.admin_tg_ids || []).map(Number);
const money = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm";
const planOf = id => PLANS.find(p => p.id === id);
const planText = p => p.free ? p.title : `${p.title} — ${money(p.price)}`;
const setSt = (uid, o) => R('SET', stKey(uid), JSON.stringify(o), 'EX', 86400);

// true — guruhda, false — guruhda emas, null — tekshirib bo'lmadi (bunda to'sib qo'ymaymiz)
async function inGroup(uid) {
  let unknown = false;
  for (const g of GROUPS) {
    try { const m = await tg('getChatMember', { chat_id: g.chat_id, user_id: uid });
      if (['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member)) return true; }
    catch (e) { if (!/user not found|PARTICIPANT/i.test(e.message)) unknown = true; }
  }
  return unknown ? null : false;
}
async function loginStart(chat, user) {
  let r = await getReq(user.id);
  // login o'chirilgan bo'lsa (yoki ilovada topilmasa), eski yozuvni unutamiz
  if (r && r.status === 'approved' && !(await R('GET', 'user:' + r.login))) { await R('DEL', reqKey(user.id)); r = null; }
  const mine = await L.findByTg(user.id);
  if (mine || (r && r.status === 'approved'))
    return sendPrivate(chat, `✅ Sizda ilovaga kirish ruxsati bor${mine ? ': ' + mine.name : ''}.\n\n📱 Telegramda: «${BTN_APP}» tugmasini bosing — avtomatik kirasiz.\n💻 Brauzerda: «${BTN_CODE}» tugmasini bosing — kirish kodi keladi.`);
  if (r && r.status === 'pending')
    return sendPrivate(chat, "⏳ So'rovingiz va to'lov chekingiz ustozga yuborilgan. Tasdiqlangach, login va parol shu yerga keladi.");
  if (CFG.login_requires_group !== false && links().length && (await inGroup(user.id)) === false) {
    return tg('sendMessage', { chat_id: chat, text: "🔑 Login-parol olish\n\n1-qadam: avval guruhimizga qo'shiling 👥\nGuruhda har kuni testlar, reyting va foydali ma'lumotlar bo'ladi.\n\nQo'shilgach, «✅ Qo'shildim» tugmasini bosing 👇",
      reply_markup: { inline_keyboard: [...linkButtons("👥 Guruhga qo'shilish"), [{ text: "✅ Qo'shildim", callback_data: 'login:check' }]] } });
  }
  await setSt(user.id, { s: 'name' });
  await tg('sendMessage', { chat_id: chat, text: "🔑 Login-parol olish\n\n1/4. Ism va familiyangizni yozing.\nMasalan: Aliyev Vali",
    reply_markup: { keyboard: [[{ text: BTN_CANCEL }]], resize_keyboard: true } });
}

async function askPlan(chat) {
  if (!PLANS.length) return null;
  await tg('sendMessage', { chat_id: chat, text: "3/4. Tarifni tanlang 👇\n\n📱 Qurilma — login nechta telefon/kompyuterda ishlashi.\n⏳ Muddat — ilovadan foydalanish vaqti." +
    PLANS.filter(p => p.note).map(p => `\n\n${p.note}`).join(''),
    reply_markup: { inline_keyboard: PLANS.map(p => [{ text: planText(p), callback_data: 'plan:' + p.id }]) } });
}

async function askReceipt(chat, plan) {
  const text = `4/4. To'lov\n\nTarif: ${plan.title}\nSumma: ${money(plan.price)}\n\n💳 Karta: ${PAY.card || '—'}\n👤 ${PAY.owner || ''}\n\n` +
    "Shu kartaga to'lov qiling va to'lov chekini (skrinshot yoki rasm) shu yerga yuboring 📎";
  await tg('sendMessage', { chat_id: chat, text, reply_markup: { inline_keyboard: [[{ text: '↩️ Boshqa tarif tanlash', callback_data: 'plans' }]] } });
  await tg('sendMessage', { chat_id: chat, text: 'Chek rasmini kutyapman…', reply_markup: { keyboard: [[{ text: BTN_CANCEL }]], resize_keyboard: true } });
}

const adminButtons = uid => ({ inline_keyboard: [[{ text: '✅ Tasdiqlash', callback_data: 'ap:' + uid }, { text: '❌ Rad etish', callback_data: 'rj:' + uid }]] });
function reqCaption(r) {
  const p = r.plan ? planOf(r.plan) : null;
  return `🆕 Login so'rovi\n\n👤 ${r.name}\n📞 ${r.phone}\n✈️ ${r.tg}\n` +
    (p && p.free ? `\n🎁 BEPUL FOYDALANISH\n📚 Qayerda va qaysi guruhda: ${r.note || '—'}\n` : p ? `\n📦 ${p.title}\n💰 ${money(p.price)}\n` : '') +
    (p && p.free ? `\nTekshirib, tasdiqlang 👇` : `\nChekni tekshiring va tasdiqlang 👇`);
}

async function notifyAdmins(r) {
  const msgs = [];
  for (const a of ADMINS) {
    try {
      const base = { chat_id: a, caption: reqCaption(r), reply_markup: adminButtons(r.uid) };
      let m;
      if (r.receipt && r.receipt.type === 'photo') m = await tg('sendPhoto', Object.assign(base, { photo: r.receipt.file_id }));
      else if (r.receipt) m = await tg('sendDocument', Object.assign(base, { document: r.receipt.file_id }));
      else m = await tg('sendMessage', { chat_id: a, text: reqCaption(r), reply_markup: adminButtons(r.uid) });
      msgs.push([a, m.message_id, !!r.receipt]);
    } catch (e) { console.log('Adminga yuborishda xato:', e.message); }
  }
  return msgs;
}

/* ---------- brauzer uchun kirish kodi va Telegram akkauntni bog'lash ---------- */
async function sendCode(chat, u) {
  const lim = 'bot:codes:' + chat;
  const n = await R('INCR', lim); if (n === 1) await R('EXPIRE', lim, 3600);
  if (n > 10) return sendPrivate(chat, "Juda ko'p kod so'raldi. Birozdan keyin qayta urinib ko'ring.");
  let code = null;
  for (let i = 0; i < 5 && !code; i++) {
    const c = String(crypto.randomInt(100000, 1000000));
    if (await R('SET', 'lcode:' + c, u.login, 'EX', 300, 'NX') === 'OK') code = c;
  }
  if (!code) return sendPrivate(chat, "Kod yaratib bo'lmadi, qayta urinib ko'ring.");
  const url = CFG.webapp_url || '';
  const p = { chat_id: chat, parse_mode: 'HTML',
    text: `🔐 Kirish kodi: <code>${code}</code>\n\nKompyuter yoki telefon brauzerida ilovani oching va shu kodni yozing.\n⏱ Kod 5 daqiqa amal qiladi va faqat bir marta ishlaydi.\n\n⚠️ Kodni hech kimga bermang.${url ? '\n\n🌐 Sayt: ' + url : ''}` };
  if (url) p.reply_markup = { inline_keyboard: [[{ text: '📱 Telegram ichida ochish', web_app: { url } }]] };
  return tg('sendMessage', p);
}
// «🔐 Kirish kodi» yoki ilovadan «raqamni yuborish»: akkaunt bog'langan bo'lsa — kod, bo'lmasa telefon so'raladi
async function codeStart(chat, user, quiet) {
  const u = await L.findByTg(user.id);
  if (u) return quiet ? sendPrivate(chat, `✅ Akkauntingiz ulangan: ${u.name}\n\nIlovani pastdagi «${BTN_APP}» tugmasi orqali oching — avtomatik kirasiz.`) : sendCode(chat, u);
  await setSt(user.id, { s: 'link', quiet: !!quiet });
  return tg('sendMessage', { chat_id: chat, text: "📱 Ilovaga kirish uchun Telegram akkauntingizni tasdiqlaymiz.\n\nPastdagi «📱 Raqamni yuborish» tugmasini bosing. Raqamingiz ustoz kiritgan raqamga mos kelsa, akkauntingiz darhol ulanadi.",
    reply_markup: { keyboard: [[{ text: BTN_CONTACT, request_contact: true }], [{ text: BTN_CANCEL }]], resize_keyboard: true } });
}
async function linkStep(msg, user, st) {
  const chat = msg.chat.id;
  if (!msg.contact || (msg.contact.user_id && msg.contact.user_id !== user.id))
    return tg('sendMessage', { chat_id: chat, text: "Pastdagi «📱 Raqamni yuborish» tugmasini bosing 👇 (raqamni qo'lda yozish emas, tugma orqali)" });
  await R('DEL', stKey(user.id));
  const already = await L.findByTg(user.id);
  if (already) return st.quiet ? codeStart(chat, user, true) : sendCode(chat, already);
  const list = await L.findByPhone(msg.contact.phone_number);
  if (list.length === 1) {
    await L.linkTg(list[0], user.id);
    await sendPrivate(chat, `✅ Akkauntingiz ulandi: ${list[0].name}\n\nEndi ilovani «${BTN_APP}» tugmasi orqali ochsangiz, login-parolsiz avtomatik kirasiz.`);
    return st.quiet ? null : sendCode(chat, list[0]);
  }
  if (list.length > 1) return sendPrivate(chat, "Bu raqam bir nechta o'quvchiga yozilgan. Ustozingizga yozing — u akkauntingizni ulab beradi.");
  return sendPrivate(chat, `Bu raqam bo'yicha o'quvchi topilmadi.\n\nAgar ustozda o'qisangiz — ustozingizdan raqamingizni ilovaga yozib qo'yishini so'rang.\nYangi o'quvchi bo'lsangiz — «${BTN_LOGIN}» tugmasi orqali so'rov yuboring.`);
}

async function loginStep(msg, user, st, text) {
  const chat = msg.chat.id;
  if (text === BTN_CANCEL || text === '/cancel') { await R('DEL', stKey(user.id)); return sendPrivate(chat, 'Bekor qilindi.'); }
  if (st.s === 'link') return linkStep(msg, user, st);
  if (st.s === 'name') {
    const name = text.replace(/\s+/g, ' ').trim();
    if (name.length < 3 || name.length > 60 || name.startsWith('/') || !/\p{L}/u.test(name))
      return tg('sendMessage', { chat_id: chat, text: "Ism va familiyangizni to'liq yozing. Masalan: Aliyev Vali" });
    await setSt(user.id, { s: 'phone', name });
    return tg('sendMessage', { chat_id: chat, text: "2/4. Telefon raqamingizni yuboring — pastdagi «📱 Raqamni yuborish» tugmasini bosing.",
      reply_markup: { keyboard: [[{ text: BTN_CONTACT, request_contact: true }], [{ text: BTN_CANCEL }]], resize_keyboard: true } });
  }
  if (st.s === 'phone') {
    let phone = '';
    if (msg.contact && (!msg.contact.user_id || msg.contact.user_id === user.id)) phone = String(msg.contact.phone_number || '');
    else if (/^[+\d\s()-]{9,20}$/.test(text) && text.replace(/\D/g, '').length >= 9) phone = text;
    if (!phone) return tg('sendMessage', { chat_id: chat, text: "Pastdagi «📱 Raqamni yuborish» tugmasini bosing yoki raqamni yozing: +998 90 123 45 67" });
    if (!phone.startsWith('+') && phone.replace(/\D/g, '').length >= 12) phone = '+' + phone.replace(/\D/g, '');
    st = { s: 'plan', name: st.name, phone };
    if (!PLANS.length) return submitRequest(chat, user, st, null);
    await setSt(user.id, st);
    await tg('sendMessage', { chat_id: chat, text: '✅ Raqam qabul qilindi.', reply_markup: { keyboard: [[{ text: BTN_CANCEL }]], resize_keyboard: true } });
    return askPlan(chat);
  }
  if (st.s === 'plan') return askPlan(chat);
  if (st.s === 'group') {
    const note = text.replace(/\s+/g, ' ').trim();
    if (note.length < 2 || note.length > 200 || note.startsWith('/'))
      return tg('sendMessage', { chat_id: chat, text: "Qayerda va qaysi guruhda o'qiganingizni yozing. Masalan: Andijon, Soy, 142, kechki" });
    await setSt(user.id, Object.assign({}, st, { s: 'selfie', note }));
    return tg('sendMessage', { chat_id: chat, text: "📸 Xohlasangiz, o'z rasmingizni (selfi) yuborishingiz mumkin — ustoz sizni tanib, tezroq tasdiqlaydi.\n\nRasmsiz yuborish uchun pastdagi tugmani bosing.",
      reply_markup: { keyboard: [[{ text: BTN_NOPHOTO }], [{ text: BTN_CANCEL }]], resize_keyboard: true } });
  }
  if (st.s === 'selfie') {
    if (text === BTN_NOPHOTO) return submitRequest(chat, user, st, null);
    let photo = null;
    if (msg.photo && msg.photo.length) photo = { type: 'photo', file_id: msg.photo[msg.photo.length - 1].file_id };
    else if (msg.document && /^image\//.test(msg.document.mime_type || '')) photo = { type: 'document', file_id: msg.document.file_id, mime: msg.document.mime_type };
    if (!photo) return tg('sendMessage', { chat_id: chat, text: `Rasmingizni yuboring yoki «${BTN_NOPHOTO}» tugmasini bosing.` });
    return submitRequest(chat, user, st, photo);
  }
  if (st.s === 'receipt') {
    let receipt = null;
    if (msg.photo && msg.photo.length) receipt = { type: 'photo', file_id: msg.photo[msg.photo.length - 1].file_id };
    else if (msg.document && /^(image\/|application\/pdf)/.test(msg.document.mime_type || '')) receipt = { type: 'document', file_id: msg.document.file_id, mime: msg.document.mime_type };
    if (!receipt) return tg('sendMessage', { chat_id: chat, text: "To'lov chekini rasm (skrinshot) qilib yuboring 📎" });
    return submitRequest(chat, user, st, receipt);
  }
}

async function submitRequest(chat, user, st, receipt) {
  const req = { uid: user.id, name: st.name, phone: st.phone, tg: fullName(user), username: user.username || '', at: Date.now(),
    status: 'pending', plan: st.plan || null, receipt, note: st.note || '' };
  await pipe([['SET', reqKey(user.id), JSON.stringify(req)], ['SADD', 'bot:reqs', user.id], ['DEL', stKey(user.id)]]);
  const isFree = !!(st.plan && planOf(st.plan) && planOf(st.plan).free);
  await sendPrivate(chat, receipt && !isFree
    ? "✅ Chek qabul qilindi!\n\nUstoz to'lovni tekshirib tasdiqlagach, login va parol shu yerga keladi."
    : "✅ So'rovingiz ustozga yuborildi! Ustoz tasdiqlagach, login va parol shu yerga keladi.");
  req.msgs = await notifyAdmins(req);
  await R('SET', reqKey(user.id), JSON.stringify(req));
}

async function onPlanCallback(cq, data) {
  const uid = cq.from.id, chat = cq.message ? cq.message.chat.id : uid;
  const raw = await R('GET', stKey(uid));
  const st = raw ? JSON.parse(raw) : null;
  if (!st || (st.s !== 'plan' && st.s !== 'receipt')) return tg('sendMessage', { chat_id: chat, text: "Bu so'rov eskirgan. Qaytadan boshlash uchun /login deb yozing." });
  if (data === 'plans') { st.s = 'plan'; await setSt(uid, st); return askPlan(chat); }
  const plan = planOf(data.slice(5));
  if (!plan) return;
  if (plan.free) {   // o'z o'quvchilari: to'lovsiz, faqat guruhini yozadi
    st.s = 'group'; st.plan = plan.id;
    await setSt(uid, st);
    return tg('sendMessage', { chat_id: chat, text: "4/4. Qayerda va qaysi guruhda o'qigansiz?\nMasalan: Andijon, Soy, 142, kechki\n\nUstoz ma'lumotni tekshirib, tasdiqlaydi.",
      reply_markup: { keyboard: [[{ text: BTN_CANCEL }]], resize_keyboard: true } });
  }
  st.s = 'receipt'; st.plan = plan.id;
  await setSt(uid, st);
  return askReceipt(chat, plan);
}

/* ---------- tasdiqlash (Telegramdagi tugma yoki ilovadagi panel) ---------- */
const C2L = {а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'yo',ж:'j',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'x',ц:'s',ч:'ch',ш:'sh',щ:'sh',ъ:'',ы:'i',ь:'',э:'e',ю:'yu',я:'ya',ў:'o',қ:'q',ғ:'g',ҳ:'h'};
function toLogin(name) {
  let s = String(name || '').toLowerCase().trim().replace(/[а-яёўқғҳ]/g, c => C2L[c] != null ? C2L[c] : '');
  s = s.replace(/[ʻʼ’‘'`]/g, '').replace(/\s+/g, '.').replace(/[^a-z0-9_.]/g, '').replace(/\.+/g, '.').replace(/^\.|\.$/g, '');
  s = s.split('.').slice(0, 2).join('.').slice(0, 20);
  return s.length >= 3 ? s : 'oquvchi';
}

async function sendCredentials(uid, login, pass, days, devices) {
  const url = CFG.webapp_url || '';
  let text = `✅ So'rovingiz tasdiqlandi!\n\nIlovaga kirish uchun hech narsa yozish shart emas — pastdagi «📱 Ilovaga kirish» tugmasini bosing, ilova o'zi ochiladi.`;
  if (days) text += `\n\nMuddat: ${days} kun`;
  if (devices) text += `\nQurilmalar: ${devices} ta`;
  text += `\n\n💻 Kompyuter yoki brauzerdan kirmoqchi bo'lsangiz, botda «${BTN_CODE}» tugmasini bosing — 6 xonali kod keladi.\n\nZaxira uchun:\nLogin: ${login}\nParol: ${pass}`;
  const p = { chat_id: uid, text };
  if (url) p.reply_markup = { inline_keyboard: [[{ text: '📱 Ilovaga kirish', web_app: { url } }]] };
  return tg('sendMessage', p);
}

async function markAdminMsgs(r, line) {
  for (const [chat, id, isMedia] of r.msgs || []) {
    try {
      const text = reqCaption(r).replace(/\n\n(Chekni tekshiring|Tekshirib), tasdiqlang 👇$|\n\nChekni tekshiring va tasdiqlang 👇$/, '') + '\n\n' + line;
      if (isMedia) await tg('editMessageCaption', { chat_id: chat, message_id: id, caption: text, reply_markup: { inline_keyboard: [] } });
      else await tg('editMessageText', { chat_id: chat, message_id: id, text, reply_markup: { inline_keyboard: [] } });
    } catch (e) {}
  }
}

// o = {login?, name?, days?, maxDevices?, by}
async function approveRequest(uid, o = {}) {
  uid = String(parseInt(uid, 10) || '');
  const r = uid && await getReq(uid);
  if (!r || r.status !== 'pending') throw Object.assign(new Error('So‘rov topilmadi (allaqachon ko‘rib chiqilgan bo‘lishi mumkin)'), { code: 404 });
  const plan = r.plan ? planOf(r.plan) : null;
  const name = String(o.name || r.name).trim().slice(0, 60);
  const days = o.days != null && o.days !== '' ? Math.max(0, Math.min(3650, parseInt(o.days, 10) || 0)) : plan ? plan.days : 30;
  const maxDevices = Math.max(1, Math.min(5, parseInt(o.maxDevices != null && o.maxDevices !== '' ? o.maxDevices : plan ? plan.devices : 1, 10) || 1));
  const pass = String(crypto.randomInt(100000, 1000000));
  const base = o.login ? L.cleanLogin(o.login) : toLogin(name);
  if (!L.LOGIN_RE.test(base) || base === L.ADMIN_LOGIN) throw Object.assign(new Error('Login 3–24 ta lotin harfi, raqam, «_» yoki «.» dan iborat bo‘lsin'), { code: 400 });
  let login = null;
  for (let i = 0; i < (o.login ? 1 : 8); i++) {
    const cand = i ? (base.slice(0, 20) + crypto.randomInt(10, 100)) : base;
    const u = { login: cand, name, phone: r.phone, role: 'student', teacher: '', pass: L.hashPass(pass), status: 'active',
      expires: days ? Date.now() + days * L.DAY : 0, devices: [], maxDevices, ver: 0,
      created: Date.now(), createdBy: o.by || 'admin', tg: +uid, source: 'bot', plan: r.plan || null };
    if (await R('SET', 'user:' + cand, JSON.stringify(u), 'NX') === 'OK') { login = cand; break; }
  }
  if (!login) throw Object.assign(new Error('Bu login band. Boshqa login yozing.'), { code: 409 });
  await pipe([['SADD', 'students', login], ['SADD', 'students:', login], ['SREM', 'bot:reqs', uid], ['SET', 'tgu:' + uid, login]]);
  r.status = 'approved'; r.login = login; r.done = Date.now();
  await R('SET', reqKey(uid), JSON.stringify(r));
  let sent = true;
  try { await sendCredentials(+uid, login, pass, days, maxDevices); } catch (e) { sent = false; }
  await markAdminMsgs(r, `✅ Tasdiqlandi · login: ${login}`);
  return { login, password: pass, name, days, maxDevices, sent };
}

async function rejectRequest(uid) {
  uid = String(parseInt(uid, 10) || '');
  const r = uid && await getReq(uid);
  if (!r || r.status !== 'pending') throw Object.assign(new Error('So‘rov topilmadi (allaqachon ko‘rib chiqilgan bo‘lishi mumkin)'), { code: 404 });
  await pipe([['DEL', reqKey(uid)], ['SREM', 'bot:reqs', uid]]);
  try { await tg('sendMessage', { chat_id: +uid, text: "❌ So'rovingiz tasdiqlanmadi. To'lov bo'yicha savollar bo'lsa, ustozga yozing.\n\nQaytadan urinish: /login" }); } catch (e) {}
  await markAdminMsgs(r, '❌ Rad etildi');
}

// chek rasmini ilovada ko'rsatish uchun (data: URL)
async function receiptData(uid) {
  const r = await getReq(String(parseInt(uid, 10) || ''));
  if (!r || !r.receipt) return null;
  const f = await tg('getFile', { file_id: r.receipt.file_id });
  const resp = await fetch('https://api.telegram.org/file/bot' + TOKEN() + '/' + f.file_path);
  const buf = Buffer.from(await resp.arrayBuffer());
  const mime = r.receipt.mime || (/\.png$/i.test(f.file_path) ? 'image/png' : 'image/jpeg');
  return { mime, data: 'data:' + mime + ';base64,' + buf.toString('base64') };
}

async function onAdminCallback(cq, data) {
  const chat = cq.message ? cq.message.chat.id : cq.from.id;
  if (!ADMINS.includes(cq.from.id)) return;
  const uid = data.slice(3);
  try {
    if (data.startsWith('ap:')) {
      const r = await approveRequest(uid, { by: 'telegram' });
      await tg('sendMessage', { chat_id: chat, text: `✅ ${r.name} tasdiqlandi\nLogin: ${r.login}\nParol: ${r.password}\n${r.days ? r.days + ' kun · ' : ''}${r.maxDevices} qurilma\n\n${r.sent ? 'Login-parol o‘quvchiga botda yuborildi.' : '⚠️ O‘quvchiga yuborib bo‘lmadi — o‘zingiz yuboring.'}` });
    } else {
      await rejectRequest(uid);
      await tg('sendMessage', { chat_id: chat, text: "❌ So'rov rad etildi. O'quvchiga xabar yuborildi." });
    }
  } catch (e) { await tg('sendMessage', { chat_id: chat, text: '⚠️ ' + e.message }); }
}

async function onPrivate(msg, text) {
  const chat = msg.chat.id, user = msg.from || {};
  if (user.id) { try { await addSubscriber(user.id); if (!user.is_bot) await R('HSETNX', 'bot:names', user.id, fullName(user)); } catch (e) {} }
  if (msg.web_app_data) return onWebapp(msg, user);
  const stRaw = await R('GET', stKey(user.id));
  if (stRaw) {
    const isMenu = [BTN_RES, BTN_GROUP, BTN_LOGIN, BTN_DONATE, BTN_CODE].includes(text) || (text.startsWith('/') && text !== '/cancel');
    if (!isMenu) return loginStep(msg, user, JSON.parse(stRaw), text);
    await R('DEL', stKey(user.id));
  }
  if (text === BTN_CODE || /^\/start\s+kod/i.test(text) || /^\/kod\b/i.test(text)) return codeStart(chat, user, false);
  if (/^\/start\s+ulash/i.test(text) || /^\/ulash\b/i.test(text)) return codeStart(chat, user, true);
  if (text === BTN_LOGIN || /^\/start\s+login/i.test(text) || /^\/login\b/i.test(text)) return loginStart(chat, user);
  if (donateOn() && (text === BTN_DONATE || /^\/start\s+donat/i.test(text) || /^\/donat\b/i.test(text))) return sendDonate(chat);
  const cmd = text ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : '';
  if (cmd === '/id') return sendPrivate(chat, 'Sizning ID: ' + chat);
  if (cmd === '/eslatma') return setReminder(chat, !!(await R('SISMEMBER', 'bot:pm_off', chat)) || !(await R('SISMEMBER', 'bot:pm', chat)));
  if (cmd === '/obunachilar' && ADMINS.includes(+chat)) {
    const [a, b, c] = await pipe([['SCARD', 'bot:pm'], ['SCARD', 'bot:pm_off'], ['SCARD', 'bot:pm_sent:' + dayStr(now())]]);
    return sendPrivate(chat, `🔔 Kunlik savol\nObunachilar: ${a}\nO'chirganlar: ${b}\nBugun yuborildi: ${c}\nVaqt: ${PD.time}`);
  }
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
    return sendBatch([group(chat)], Math.max(1, Math.min(n || 1, 10)), true);
  }
  if (cmd === '/donat' && donateOn()) return sendText(chat, "☕ Loyihani qo'llab-quvvatlash uchun botga o'ting 👇", thread, { reply_markup: donateMarkup(true) });
  if (cmd === '/start') return sendText(chat, "Salom! Men har kuni guruhga YHQ bo'yicha test tashlayman.\n/reyting — umumiy reyting\n/hafta — haftalik reyting", thread);
}

async function onCallback(cq) {
  if (String(cq.data || '').startsWith('ch:')) return onChoice(cq, String(cq.data));
  try { await tg('answerCallbackQuery', { callback_query_id: cq.id }); } catch (e) {}
  const chat = cq.message && cq.message.chat ? cq.message.chat.id : cq.from.id;
  const data = String(cq.data || '');
  if (data === 'pm:off' || data === 'pm:on') {
    if (cq.message) { try { await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch (e) {} }
    return setReminder(cq.from.id, data === 'pm:on');
  }
  if (data === 'login:check') {
    if ((await inGroup(cq.from.id)) === false)
      return tg('sendMessage', { chat_id: chat, text: "❗️ Siz hali guruhga qo'shilmagansiz.\n\n«👥 Guruhga qo'shilish» tugmasini bosib, guruhga kiring, keyin «✅ Qo'shildim» ni qayta bosing." });
    if (cq.message) { try { await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch (e) {} }
    return loginStart(chat, cq.from);
  }
  if (data.startsWith('plan:') || data === 'plans') return onPlanCallback(cq, data);
  if (data.startsWith('ap:') || data.startsWith('rj:')) return onAdminCallback(cq, data);
  if (data.startsWith('bilet:')) await onPrivate({ chat: { id: chat, type: 'private' }, from: cq.from }, '');
}

async function handleUpdate(u) {
  if (u.update_id && !(await R('SET', 'bot:upd:' + u.update_id, '1', 'NX', 'EX', 86400))) return;  // takror kelsa
  if (u.poll_answer) return onPollAnswer(u.poll_answer);
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.message) return onMessage(u.message);
}

module.exports = { CFG, Q, GROUPS, PLANS, tg, pipe, approveRequest, rejectRequest, receiptData, getReq, reqKey, planOf, webhookSecret, cronKey, checkSchedule, handleUpdate, ratingText, now, dayStr };
