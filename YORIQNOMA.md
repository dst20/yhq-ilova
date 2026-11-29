# Ilovaga login-parol: o‘rnatish yo‘riqnomasi

Ilova endi faqat ro‘yxatdan o‘tgan va siz tasdiqlagan o‘quvchilarga ochiladi.
Login 1 ta telefonga bog‘lanadi, muddati tugasa yopiladi, natijalar serverda saqlanadi.

## Papkada nima o‘zgardi

| Fayl | Nima uchun |
|---|---|
| `api/` papkasi | Server qismi (login, ro‘yxatdan o‘tish, natijalar, admin) — Vercel o‘zi ishga tushiradi |
| `api/_questions.json` | **Savollar endi shu yerda.** Eski `questions.json` olib tashlandi, uni hech kim to‘g‘ridan-to‘g‘ri ocha olmaydi |
| `admin.html` | Sizning admin sahifangiz: o‘quvchilarni tasdiqlash, muddat, blok |

> Yangi savol qo‘shganda endi `api/_questions.json` faylini yangilaysiz (botdagi `questions.json` bilan bir xil fayl).

## 1. Bazani ulash (Upstash Redis, bepul)

1. vercel.com → ilova loyihangizni oching → yuqorida **Storage** bo‘limi.
2. **Create Database** → **Upstash for Redis** (Marketplace) → bepul (Free) rejani tanlang → **Create**.
3. **Connect Project** — ilova loyihangizni tanlang. Vercel o‘zi `KV_REST_API_URL` va `KV_REST_API_TOKEN` sozlamalarini qo‘shadi.

## 2. Sozlamalarni qo‘shish

Loyiha → **Settings** → **Environment Variables** → har birini qo‘shing:

| Nomi | Qiymati |
|---|---|
| `ADMIN_KEY` | Admin sahifasi uchun o‘zingiz o‘ylab topgan **kuchli parol** (hech kimga bermang) |
| `TOKEN_SECRET` | `ERUoPzh9tm696y-aPvUCN5U3njA-C85RCKaDCMi3mXA` |
| `BOT_TOKEN` | Botingiz tokeni (config.json dagi bilan bir xil) |
| `ADMIN_CHAT_ID` | Sizning Telegram ID raqamingiz — botga `/id` deb yozsangiz chiqadi |

- `TOKEN_SECRET` — tayyor tasodifiy kalit, o‘zgartirmasangiz ham bo‘ladi. Uni o‘zgartirsangiz, hamma o‘quvchilar qaytadan kiradi.
- `BOT_TOKEN` va `ADMIN_CHAT_ID` bo‘lsa, yangi o‘quvchi ro‘yxatdan o‘tishi bilan Telegram’ingizga xabar keladi. Telegram ichida ochilganda login Telegram akkauntga bog‘lanadi.

## 3. Yuklash

Fayllarni GitHub’ga yuklang (yoki Vercel’da **Redeploy** bosing). Sozlamalar qo‘shilgandan **keyin** albatta qayta deploy qiling.

## 4. Ishlatish

- O‘quvchi ilovani ochadi → **Ro‘yxatdan o‘tish** → ism, telefon, login, parol.
- Sizga Telegram’da xabar keladi → **Admin sahifasi** tugmasi (yoki `sizning-sayt.vercel.app/admin.html`) → `ADMIN_KEY` ni kiritasiz.
- **Kutmoqda** ro‘yxatida: ✅ 1 oy / ✅ 3 oy / boshqa muddat / rad etish.
- **Faol** o‘quvchilarda: ➕ muddat uzaytirish, 📱 telefonni bo‘shatish (yangi telefon olsa), 🔑 yangi parol, ⛔ bloklash, 🗑 o‘chirish.
- Muddati tugaganlar **Muddati tugagan** ro‘yxatiga o‘tadi — ➕ bosib uzaytirasiz.

## Bilib qo‘ying

- Login Telegram ichida ochilsa — Telegram akkauntga, brauzerda ochilsa — o‘sha brauzerga bog‘lanadi.
  O‘quvchi bir marta Telegram’da, keyin brauzerda kirsa, «boshqa telefon» deb chiqadi — shunda telefonni bo‘shatib berasiz.
- Savol rasmlari (`images/`) ochiq qoladi, lekin savollar matni va javoblarsiz ular foydasiz.
- Bot o‘zgarmadi, unga hech narsa qilish shart emas.
