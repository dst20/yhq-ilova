# Ilovaga login-parol: 3 ta rol (Admin, Ustoz, O‘quvchi)

## Rollar

| Rol | Nima qila oladi |
|---|---|
| **Admin** (siz) | Ustoz va o‘quvchi qo‘shadi. Hamma ustozlarni va hamma o‘quvchilarni ko‘radi. O‘quvchini boshqa ustozga o‘tkazadi. Har qanday o‘quvchining natijalarini ko‘radi. Testlarni ham ishlay oladi. |
| **Ustoz** | O‘z o‘quvchilariga login-parol beradi. Muddatni belgilaydi. Parolni almashtiradi, bloklaydi, o‘chiradi. O‘quvchilarining barcha natijalarini ko‘radi. Boshqa ustozning o‘quvchilarini ko‘rmaydi. |
| **O‘quvchi** | Login-parol bilan kiradi va test ishlaydi. Logini 1 yoki 2 ta qurilmada ishlaydi — buni ustoz belgilaydi. |

O‘quvchi natijalari ustozga ko‘rinadi:
- tayyorgarlik foizi;
- imtihonlar tarixi (ball, vaqt, o‘tdi/o‘tmadi);
- mavzular bo‘yicha foizlar;
- yechilgan savollar soni;
- oxirgi faollik.

## Papkada nima o‘zgardi

| Fayl | Nima qilish kerak |
|---|---|
| `index.html`, `sw.js` | Eskisining ustidan almashtiring |
| `api/` papkasi | Yangi. Repo ichiga butunlayicha qo‘shing. Bu server qismi, uni Vercel o‘zi ishga tushiradi. |
| `api/_questions.json` | Savollar endi shu yerda turadi |
| `questions.json` | **Repodan o‘chiring.** Aks holda savollarni login qilmasdan ham hamma ko‘chirib olaveradi. |

> Keyinchalik savol qo‘shsangiz yoki o‘zgartirsangiz, `api/_questions.json` faylini yangilaysiz.

## 1. Bazani ulash (Upstash Redis, bepul)

1. vercel.com saytida **davtotest** loyihasini oching. Yuqorida **Storage** bo‘limiga kiring.
2. **Create Database** tugmasini bosing, **Upstash for Redis** ni tanlang. Keyin **Free** rejani tanlab, **Create** ni bosing.
3. **Connect Project** ni bosib, **davtotest** loyihasini tanlang. Kerakli sozlamalarni Vercel o‘zi qo‘shadi.

## 2. Sozlamalarni qo‘shish

**Settings → Environment Variables** bo‘limida quyidagilarni birma-bir qo‘shing:

| Nomi | Qiymati |
|---|---|
| `ADMIN_LOGIN` | Admin logingiz, masalan `dostonbek` |
| `ADMIN_PASSWORD` | Admin paroli. **Kuchli parol** o‘ylab toping va hech kimga bermang. |
| `ADMIN_NAME` | Ilovada ko‘rinadigan ismingiz, masalan `Boltaboyev Dostonbek` |
| `TOKEN_SECRET` | `aVaiXr_zuYgm5g84mXJAj_YBfEvt_BaGqoh31qJwej8` |
| `BOT_TOKEN` | Botingiz tokeni. Bu ixtiyoriy: Telegram ichida ochilganda login Telegram akkauntga bog‘lanadi. |

- Admin parolini keyin o‘zgartirsangiz, eski parol bilan kirilgan joylarning hammasidan chiqib ketiladi.
- Admin bazada saqlanmaydi. Login-parolingiz faqat shu sozlamalarda turadi.

## 3. Yuklash

1. Fayllarni `yhq-ilova` papkasiga ko‘chiring.
2. `questions.json` faylini o‘chiring.
3. GitHub Desktop’da **Commit to main → Push origin** qiling.
4. Sozlamalarni qo‘shganingizdan **keyin** Vercel’da **Deployments → Redeploy** ni bosing.

## 4. Ishlatish

1. Ilovani oching va admin login-parolingiz bilan kiring.
2. Bosh sahifada **👥 Boshqaruv paneli** paydo bo‘ladi.
3. **Ustozlar** bo‘limida **➕ Yangi ustoz qo‘shish** ni bosing. Ism va telefonni yozing, login avtomatik taklif qilinadi.
4. Tayyor login-parolni **📋 Nusxa olish** yoki **✈️ Telegram orqali yuborish** bilan ustozga jo‘nating.
5. Ustoz o‘z logini bilan kirib, xuddi shunday o‘quvchi qo‘shadi. O‘quvchi uchun muddat tanlanadi: muddatsiz, 1, 2, 3 yoki 6 oy, yoki 1 yil.
6. O‘quvchi ustiga bosilsa, uning natijalari va quyidagi tugmalar chiqadi:
   - 🔑 Parol
   - 📅 Muddat
   - 📱 Qurilmalar (1 yoki 2 ta qurilma; qurilmani uzish)
   - ✏️ Tahrirlash
   - ⛔ Bloklash
   - 🗑 O‘chirish
   - 👨‍🏫 Ustozini o‘zgartirish (faqat admin uchun)

## Bilib qo‘ying

- **Parol saqlanmaydi.** Uni faqat qo‘shilgan paytda ko‘rish mumkin. Esdan chiqsa, **🔑 Parol** tugmasi bilan yangisini berasiz.
- **Qurilmalar.** O‘quvchi qo‘shilayotganda «1 ta qurilma» yoki «2 ta qurilma» tanlanadi. Keyin uni **📱 Qurilmalar** tugmasi bilan o‘zgartirish mumkin.
  - Login o‘quvchi birinchi kirgan qurilma(lar)ga bog‘lanadi. Limit to‘lgach, boshqa qurilmadan kira olmaydi.
  - Telefon almashsa, **📱 Qurilmalar** oynasida eski qurilmani **Uzish** kerak.
  - 2 tadan 1 taga tushirilsa, birinchi bog‘langan qurilma qoladi, ikkinchisi uziladi.
  - Telegram ichida ochilsa, login Telegram akkauntga bog‘lanadi. Brauzerda ochilsa, o‘sha brauzerga bog‘lanadi.
  - Ustoz va admin istalgan qurilmadan kiraveradi.
- **Ustozni o‘chirish.** Ustozda o‘quvchi bo‘lsa, uni o‘chirib bo‘lmaydi. Avval o‘quvchilarini boshqa ustozga o‘tkazing.
- **Oldingi natijalar.** Hozir ilovadan foydalanayotganlarning eski natijalari yo‘qolmaydi: shu telefondan birinchi marta kirganda serverga o‘tadi.
- **Bot.** Botga hech narsa qilish shart emas.
