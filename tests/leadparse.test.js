/*
 * Reading a lead's request into fields, on the rows of the sample export
 * (tests/fixtures/contacts_report.sample.xlsx: the real comments, made-up names, numbers and ids).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../src/xlsx');
const LP = require('../src/leadparse');
const L = require('../src/leads');

const FILE = path.join(__dirname, 'fixtures', 'contacts_report.sample.xlsx');
let ROWS;
const rows = async () => { if (!ROWS) ROWS = X.rowsToObjects(await X.readXlsx(fs.readFileSync(FILE))); return ROWS; };
const at = async (n) => LP.parseRequest((await rows())[n - 1].comment); // the row number as in the file (1 = first lead)
const keys = (w) => w.models.map((m) => m.label);

test('the sample export is read: 70 rows, the Excel date is the time of the lead, 3 numbers came twice', async () => {
  const r = await rows();
  assert.equal(r.length, 70);
  assert.deepEqual(Object.keys(r[0]).slice(0, 4), ['full_name', 'username', 'phone_number', 'comment']);
  const t = X.excelTime(r[0].created_at);
  assert.equal(new Date(t).getUTCFullYear(), 2026);
  const phones = r.map((x) => L.phoneKey(x.phone_number));
  assert.equal(phones.length - new Set(phones).size, 3);
  for (const p of phones) assert.match(p, /^09990000\d{3}$/, 'only made-up numbers in the sample');
});

test('buyers: models, budget, years, mileage, gearbox, colour', async () => {
  let p = await at(1); // نیسان ماکسیما اتوماتیک، سفید یا نقره‌ای، تا سقف ۳ میلیارد و ۵۰۰ میلیون
  assert.equal(p.type, 'buyer');
  assert.deepEqual(keys(p.want), ['نیسان ماکسیما']);
  assert.equal(p.want.priceMax, 3.5e9);
  assert.equal(p.want.gearbox, 'اتوماتیک');
  assert.deepEqual(p.want.colors, ['سفید', 'نقره‌ای']);
  assert.equal(p.want.bodyCond, 'any', '«رنگ بدنه مهم نیست»');
  assert.deepEqual(p.incomplete, []);
  p = await at(3); // KMC J7 مدل ۱۴۰۴، حداکثر ۶ میلیارد و ۳۰۰ میلیون
  assert.deepEqual(p.want.models[0].keys, ['کی ام سی j7']);
  assert.equal(p.want.priceMax, 6.3e9);
  assert.equal(p.want.yearMin, 1404);
  p = await at(8); // آریزو ۵ با بودجه ۳.۵ تا ۴ میلیارد
  assert.equal(p.want.priceMin, 3.5e9);
  assert.equal(p.want.priceMax, 4e9);
  p = await at(16); // پارس ELX ۱۳۸۵ تا ۱۳۹۰، ۱,۶۰۰,۰۰۰,۰۰۰ تومان
  assert.deepEqual(keys(p.want), ['پژو پارس']);
  assert.equal(p.want.priceMax, 1.6e9);
  assert.equal(p.want.yearMin, 1385);
  assert.equal(p.want.yearMax, 1390);
  p = await at(18); // جی۷ مدل ۱۴۰۲ تا ۱۴۰۴، کارکرد حداکثر ۲۰,۰۰۰
  assert.equal(p.want.kmMax, 20000);
  p = await at(14); // ۲۰۷ دنده دستی ۲.۵ تا ۲.۸، شهر بازدید مشهد
  assert.equal(p.want.gearbox, 'دنده‌ای');
  assert.equal(p.want.visitCity, 'مشهد');
  p = await at(52); // بیتل، ۷۰۰ میلیون تا ۱ میلیارد، بدون رنگ و ضربه
  assert.equal(p.want.priceMin, 7e8);
  assert.equal(p.want.priceMax, 1e9);
  assert.equal(p.want.bodyCond, 'clean');
  p = await at(36); // سال ۲۰۰۹ به بالا، کمتر از ۲۵۰ هزار، حداکثر دور رنگ — and «مشتری پارس» is not a model
  assert.deepEqual(p.want.models, []);
  assert.equal(p.want.yearMin, 2009);
  assert.equal(p.want.kmMax, 250000);
  assert.equal(p.want.bodyCond, 'tworound');
});

test('no model, only budget and conditions (for «خرید با بودجه»); exclusions; «بدون چینی»', async () => {
  let p = await at(37); // بودجه ۱ میلیارد، پراید و تیبا نمی‌خواهد
  assert.deepEqual(p.want.models, []);
  assert.deepEqual(p.want.exclude.map((m) => m.label), ['پراید', 'تیبا']);
  assert.equal(p.want.priceMax, 1e9);
  assert.deepEqual(p.incomplete, []);
  p = await at(22); // فقط شاهین؛ ۲۰۶ و ۴۰۵ حذف
  assert.deepEqual(keys(p.want), ['شاهین']);
  assert.deepEqual(p.want.exclude.map((m) => m.label), ['پژو 206', 'پژو 405']);
  p = await at(67); // چینی نباشد، اتوماتیک، کارکرد زیر ۱۰ سال
  assert.equal(p.want.noChinese, true);
  assert.equal(p.want.gearbox, 'اتوماتیک');
  assert.ok(p.want.yearMin >= 1394, '«کارکرد زیر ۱۰ سال» is a model year');
  p = await at(60); // سدان یا شاسی‌بلند، هاچ‌بک نمی‌خواهد
  assert.deepEqual(p.want.body, ['سدان', 'شاسی‌بلند']);
  assert.deepEqual(p.want.noBody, ['هاچ‌بک']);
});

test('several models: a year said next to one of them is not used for all', async () => {
  const p = await at(63); // MG 6 GT مدل ۲۰۱۶، مزدا ۳، اریزو ۵ FL یا اریزو ۶
  assert.equal(p.want.models.length, 4);
  assert.equal(p.want.yearMin, null);
  assert.equal(p.want.priceMin, 3.5e9);
  const q = await at(35); // reacted to a story about ساینا, then asked for a black ۲۰۷ مدل ۱۴۰۲
  assert.deepEqual(keys(q.want), ['پژو 207i']);
  assert.equal(q.want.yearMin, 1402);
  const c = await at(32); // سراتو وارداتی «جدیدتر از سراتو سایپایی» — only the imported one
  assert.deepEqual(c.want.models.map((m) => m.keys), [['کیا سراتو']]);
});

test('trade is checked before seller: Haima S7 (price + change car), Lexus NX with RAV4, 207 manual + 500 million cash', async () => {
  let p = await at(68); // هایما S7 مدل ۹۶ ... قصد تعویض ... قیمت فروش هایما را پرسید
  assert.equal(p.type, 'trade');
  assert.equal(p.own.model, 'هایما s7');
  assert.equal(p.own.year, 1396);
  assert.equal(p.own.km, 140000);
  assert.equal(p.want.priceMax, null, 'the budget the text itself calls unclear is not used');
  assert.ok(p.incomplete.includes('بودجه مبهم است'));
  p = await at(9); // لکسوز NX ۲۰۱۵ سفید، ۱۴ میلیارد؛ معاوضه با رافور ۲۰۱۶ مشکی ۱۱۰ هزار بدون رنگ
  assert.equal(p.type, 'trade');
  assert.equal(p.want.models[0].label, 'لکسوس nx 200t');
  assert.equal(p.want.priceMax, 14e9);
  assert.equal(p.want.yearMin, 2015);
  assert.equal(p.own.year, 2016);
  assert.equal(p.own.km, 110000);
  assert.equal(p.own.body, 'بدون رنگ');
  assert.equal(p.name, 'مهران');
  p = await at(33); // ۲۰۷ اتومات می‌خواهد؛ دارای ۲۰۷ دنده‌ای پانوراما ۱۴۰۳ به‌علاوه ۵۰۰ میلیون نقد
  assert.equal(p.type, 'trade');
  assert.equal(p.want.gearbox, 'اتوماتیک');
  assert.equal(p.want.cash, 5e8);
  assert.equal(p.own.year, 1403);
  assert.deepEqual(p.incomplete, []);
  p = await at(10); // ۲۰۶ اتاق تعویض مدل ۸۸ — «اتاق تعویض» is the body, not a trade
  assert.equal(p.type, 'seller');
  assert.equal(p.own.model, 'پژو 206');
  assert.equal(p.own.year, 1388);
  assert.equal(p.own.body, 'اتاق تعویض');
  p = await at(29); // ارزش‌گذاری دیگنیتی ۱۴۰۴ با کارکرد «۹۰۰ تا»
  assert.equal(p.type, 'seller');
  assert.ok(p.incomplete.includes('کارکرد ماشین خودش مبهم است'));
  assert.equal((await at(51)).type, 'partner', 'اتوگالری … برای همکاری');
});

test('nothing guessed: unclear requests get «نیازسنجی ناقص»; SMS-only, «تماس فردا» and «فوری» are read', async () => {
  assert.ok((await at(2)).incomplete.includes('مدل یا بودجه‌ای نگفته')); // only sent a number
  const usd = await at(28);
  assert.equal(usd.want.priceMax, null);
  assert.ok(usd.incomplete.includes('بودجه به ارز است'));
  const cheval = await at(13); // «بودجه معادل قیمت مدل ۱۴۰۵» … «لطفاً فوری پیگیری شود»
  assert.equal(cheval.want.priceMax, null);
  assert.ok(cheval.incomplete.includes('بودجه معلوم نیست'));
  assert.equal(cheval.urgent, true);
  const sms = await at(31); // بلندگوی گوشی خراب است و درخواست پیامکی/پیام دارد
  assert.equal(sms.smsOnly, true);
  assert.equal(sms.want.noChinese, true);
  assert.equal(sms.want.priceMin, 1.7e9);
  assert.deepEqual(sms.want.body, [], '«نوع بدنه (سدان یا شاسی‌بلند) و دنده فرقی ندارد»');
  assert.equal((await at(32)).callTomorrow, true);
  const inst = await at(49); // پیش‌پرداخت ۷ میلیارد و قسط ماهی ۵۰ میلیون
  assert.equal(inst.want.installment, true);
  assert.equal(inst.want.priceMax, null, 'a down payment is not the budget');
  assert.equal(inst.want.yearMax, 1403);
});

test('a row of the export as an incoming lead: created_at, ids for merging, the note id from the row id', async () => {
  const r = (await rows())[0];
  const row = LP.importRow(r, 'اینستاگرام کارگزین');
  assert.equal(row.createdAt, X.excelTime(r.created_at));
  assert.deepEqual(row.extIds, [`id:${r.id}`, `contact:${r.contact_id}`]);
  assert.equal(row.noteId, `x:${r.id}`.slice(0, 48));
  assert.equal(row.source, 'اینستاگرام کارگزین');
  assert.equal(row.fields.type, 'buyer');
  const tmr = LP.importRow((await rows())[31], 'x');
  assert.equal(L.dayOf(tmr.fields.nextCall), L.dayOf(tmr.createdAt) + 1, '«تماس فردا» is the day after the message');
});

test('budget: «X میلیارد و Y» (Y < 1000) is X billion + Y million; each side of a range keeps its unit; the guard drops impossible ranges', () => {
  const w = (t) => LP.parseRequest(`بودجه: ${t}`);
  let r = w('۱ میلیارد و ۷۰۰ تا ۲ میلیارد تومان');
  assert.equal(r.want.priceMin, 1.7e9); assert.equal(r.want.priceMax, 2e9);
  r = w('۸۰۰ تا ۹۰۰ میلیون');
  assert.equal(r.want.priceMin, 800e6); assert.equal(r.want.priceMax, 900e6);
  r = w('۲ میلیارد و ۵۰۰');
  assert.equal(r.want.priceMax, 2.5e9);
  r = w('حدود ۱ میلیارد');
  assert.equal(r.want.priceMax, 1e9);
  r = w('۷۰۰ تا ۵۰۰۰ میلیارد');
  assert.equal(r.want.priceMax, null); assert.equal(r.want.priceMin, null);
  assert.ok(r.incomplete.includes('بودجه نامشخص — بازبینی شود'));
});
