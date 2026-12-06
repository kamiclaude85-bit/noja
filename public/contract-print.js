/*
 * «چاپ قرارداد»: the buyer's service contract (4 pages A4, RTL) filled from the lead and the settings of «نرخ‌نامه و پرداخت»,
 * printed with window.print() (only @media print; no PDF library). The text is the contract of docs/CarGozin-Gharardad (2).pdf,
 * every clause kept. The number (CG-1405-0001) and the full phone come from the host: POST /api/leads/<id>/contract-print;
 * the first print assigns the number and a reprint reuses it.
 */
'use strict';

const CP_STYLE = `
:root { --cp-ink: #000000; --cp-paper: #ffffff; --cp-line: #bdbdbd; --cp-dots: #6b6b6b; --cp-th: #202020; --cp-sub: #eeeeee; }
#cpRoot { display: none; }
@media print {
  @page { size: A4; margin: 0; }
  body.cp-printing > *:not(#cpRoot) { display: none !important; }
  body.cp-printing { background: var(--cp-paper) !important; }
  body.cp-printing #cpRoot { display: block; }
  #cpRoot, #cpRoot * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
#cpRoot, .cp-prev { direction: rtl; font-family: Vazirmatn, Tahoma, sans-serif; color: var(--cp-ink); background: var(--cp-paper); font-size: 9.8pt; line-height: 1.95; }
.cp-prev { display: block; zoom: .62; border: 1px solid var(--cp-line); overflow: auto; max-height: 80vh; }
@media print { .cp-prev { zoom: 1; } }
.cp-page { position: relative; width: 210mm; min-height: 297mm; box-sizing: border-box; padding: 13mm 15mm 24mm; break-after: page; page-break-after: always; }
.cp-page:last-child { break-after: auto; page-break-after: auto; }
.cp-head { display: flex; align-items: center; justify-content: space-between; border-bottom: 1.5px solid var(--cp-ink); padding-bottom: 6mm; margin-bottom: 5mm; }
.cp-head img { height: 17mm; width: auto; }
.cp-head h1 { margin: 0; font-size: 15pt; font-weight: 800; }
.cp-meta { font-size: 9pt; min-width: 55mm; line-height: 2; }
.cp-art { display: flex; align-items: center; gap: 3mm; margin: 5mm 0 1mm; padding-bottom: 1.5mm; border-bottom: 1px solid var(--cp-line); font-size: 11.5pt; font-weight: 800; }
.cp-art i { font-style: normal; font-size: 8.5pt; font-weight: 700; background: var(--cp-th); color: var(--cp-paper); padding: 0 3mm; border-radius: 2mm; line-height: 1.9; }
.cp-page p { margin: 0 0 1.2mm; text-align: justify; }
.cp-page ul { margin: 0 0 1.5mm; padding-inline-start: 7mm; }
.cp-page li { margin: 0; }
.cp-dots { display: inline-block; min-width: 28mm; border-bottom: 1px dotted var(--cp-dots); height: 1em; vertical-align: baseline; }
.cp-dots.wide { min-width: 120mm; }
.cp-v { font-weight: 700; }
.cp-tb { width: 100%; border-collapse: collapse; margin: 2mm 0; font-size: 9.5pt; }
.cp-tb th { background: var(--cp-th); color: var(--cp-paper); font-weight: 700; padding: 1.5mm 2mm; border: 1px solid var(--cp-th); }
.cp-tb td { border: 1px solid var(--cp-line); padding: 1.5mm 2mm; height: 8mm; text-align: center; }
.cp-tb td.l { text-align: right; }
.cp-tb tr.sum td { background: var(--cp-sub); font-weight: 800; }
.cp-foot { position: absolute; inset-inline: 15mm; bottom: 9mm; display: flex; align-items: center; gap: 6mm; border-top: 1px solid var(--cp-ink); padding-top: 2mm; font-size: 8.5pt; }
.cp-foot .sig { flex: 1; white-space: nowrap; }
.cp-foot .sig::after { content: ""; display: inline-block; width: 28mm; border-bottom: 1px dotted var(--cp-dots); margin-inline-start: 2mm; }
.cp-foot .site { direction: ltr; unicode-bidi: plaintext; }
.cp-box { display: inline-block; width: 4mm; height: 4mm; border: 1px solid var(--cp-ink); vertical-align: middle; margin-inline: 1.5mm; }
.cp-sign { display: flex; gap: 8mm; margin-top: 8mm; }
.cp-sign > div { flex: 1; border: 1px solid var(--cp-ink); border-radius: 2.5mm; padding: 4mm 5mm; min-height: 48mm; }
.cp-sign h3 { margin: 0 0 3mm; padding-bottom: 2mm; border-bottom: 1px solid var(--cp-line); font-size: 11pt; }
.cp-sign p { margin: 0 0 6mm; }
`;

const cpEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cpFa = (s) => String(s == null ? '' : s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const cpNum = (n) => cpFa(Math.round(Number(n) || 0).toLocaleString('en-US').replace(/,/g, '٬'));
/** A filled value (bold) or the dotted line the PDF has. */
const cpV = (v, wide) => (v !== '' && v != null && String(v).trim() !== '' ? `<span class="cp-v">${cpEsc(v)}</span>` : `<span class="cp-dots${wide ? ' wide' : ''}"></span>`);

/** The cost of one service as the price list says: a fixed amount, or «۱٫۵٪ قیمت نهایی معامله». */
function cpItemCost(it, qty) {
  if (!it) return { text: '', fixed: 0 };
  const v = Number(it.value);
  if (it.kind === 'fixed') return v > 0 ? { text: `${cpNum(v * qty)}`, fixed: v * qty } : { text: '', fixed: 0 };
  const pct = v > 0 ? cpFa(String(v).replace('.', '٫')) : '';
  if (it.kind === 'pct_price') return { text: `${pct ? `${pct}٪ ` : ''}قیمت نهایی معامله`, fixed: 0, pct: true };
  return { text: `${pct ? `${pct}٪ ` : ''}مبلغ کاهش‌یافته`, fixed: 0, pct: true };
}

/** Clause 2-1 from lead.want. */
function cpWant(l) {
  const w = l.want || {};
  const models = (w.models || []).map((m) => m.label).filter(Boolean).join('، ');
  const other = [];
  if (w.gearbox) other.push(`گیربکس ${w.gearbox}`);
  if (w.colors && w.colors.length) other.push(`رنگ: ${w.colors.join('، ')}`);
  if (w.body && w.body.length) other.push(`بدنه: ${w.body.join('، ')}`);
  if (w.noBody && w.noBody.length) other.push(`بدون ${w.noBody.join('، ')}`);
  if (w.origin && w.origin.length) other.push(w.origin.map((o) => ({ iranian: 'ایرانی', assembled: 'مونتاژ', imported: 'وارداتی' }[o] || o)).join('/'));
  if (w.bodyCond) other.push(({ clean: 'بدنهٔ بی‌رنگ', spot: 'حداکثر لکه‌رنگ', tworound: 'حداکثر دور رنگ', any: 'رنگ مهم نیست' })[w.bodyCond] || w.bodyCond);
  if (w.noChinese) other.push('بدون چینی');
  if (w.installment) other.push('قسطی');
  if (w.cash) other.push(`${cpNum(w.cash)} تومان نقد`);
  if (w.visitCity) other.push(`شهر بازدید: ${w.visitCity}`);
  if (w.exclude && w.exclude.length) other.push(`نمی‌خواهد: ${w.exclude.map((m) => m.label).join('، ')}`);
  return {
    models, yearMin: w.yearMin ? cpFa(w.yearMin) : '', yearMax: w.yearMax ? cpFa(w.yearMax) : '', km: w.kmMax ? cpNum(w.kmMax) : '',
    pMin: w.priceMin ? cpNum(w.priceMin) : '', pMax: w.priceMax ? cpNum(w.priceMax) : '', other: other.join('، '),
  };
}

/** The HTML of the 4 pages. d: the host's answer { contractNo, date, phone, nationalId, address, company, items }. */
function cpBuild(l, d) {
  const co = d.company || {};
  const items = d.items || [];
  const services = Array.isArray(l.services) && l.services.length ? l.services : [{ code: 'P1', qty: 1 }];
  const want = cpWant(l);
  let total = 0; let anyPct = 0; let prepay = 0;
  const rows = services.map((s, i) => {
    const it = items.find((x) => x.code === s.code);
    const qty = Math.max(1, Number(s.qty) || 1);
    const c = cpItemCost(it, qty);
    total += c.fixed; if (c.pct) anyPct++;
    prepay += it ? (Number(it.prepay) || 0) * qty : 0;
    return `<tr><td>${cpFa(i + 1)}</td><td>${cpEsc(s.code)}</td><td class="l">${cpEsc(it ? it.title : '')}</td><td>${cpFa(qty)} عدد</td><td>${c.text ? cpEsc(c.text) : ''}</td></tr>`;
  });
  while (rows.length < 4) rows.push(`<tr><td>${cpFa(rows.length + 1)}</td><td></td><td></td><td></td><td></td></tr>`);
  const sumText = total > 0 ? `${cpNum(total)}${anyPct ? ' + مبالغ درصدی' : ''}` : (anyPct ? 'مبالغ درصدی' : '');
  const logo = 'icons/cargozin-logo.png';
  const addr = (co.address || '').trim() || 'تهران، بلوار میرداماد، خیابان نسا، خیابان پانزدهم، پلاک ۵۴';
  const phone = (co.phone || '021-82801058');
  const foot = (n) => `<div class="cp-foot"><span class="sig">امضای خریدار</span><span class="sig">امضای کار گزین</span><span class="site">${cpEsc(co.website || 'car-gozin.com')} | ${cpFa(phone)}</span><span>${cpFa(n)} از ۴</span></div>`;
  const art = (n, t) => `<div class="cp-art"><i>مادهٔ ${cpFa(n)}</i><span>${t}</span></div>`;
  const head = `<div class="cp-head"><img src="${logo}" alt=""><h1>قرارداد خدمات خرید خودرو</h1><div class="cp-meta">شمارهٔ قرارداد: ${cpV(cpFa(d.contractNo || ''))}<br>تاریخ: ${cpV(cpFa(d.date || ''))}</div></div>`;
  const bank = (co.bank || '').trim();

  const p1 = `<section class="cp-page">${head}
<p>این قرارداد بر پایهٔ مادهٔ ۱۰ قانون مدنی و با رضایت کامل طرفین منعقد می‌شود و برای هر دو طرف لازم‌الاجراست.</p>
${art(1, 'طرفین قرارداد')}
<p><b>۱-۱. ارائه‌دهندهٔ خدمات:</b> با نام تجاری ${cpV(co.legalName)}، «کار گزین»، شمارهٔ ثبت / کد ملی ${cpV(co.regNo)}، به نمایندگی ${cpV(co.representative)} به نشانی ${cpEsc(addr)}، تلفن ${cpFa(cpEsc(phone))}، که از این پس «کار گزین» نامیده می‌شود.</p>
<p><b>۲-۱. خریدار:</b> آقای / خانم ${cpV(l.name)}، کد ملی ${cpV(cpFa(d.nationalId))}، به نشانی ${cpV(d.address)}، تلفن همراه ${cpV(cpFa(d.phone))}، که از این پس «خریدار» نامیده می‌شود.</p>
${art(2, 'موضوع قرارداد')}
<p>موضوع قرارداد، ارائهٔ خدمات مشاوره، جستجو، کارشناسی، مذاکره و همراهی در خرید یک دستگاه خودروی کارکرده از طرف خریدار است، به شرح خدماتی که در مادهٔ ۳ انتخاب شده است.</p>
<p><b>۱-۲. مشخصات خودروی درخواستی:</b> نوع و مدل ${cpV(want.models)}، سال ساخت از ${cpV(want.yearMin)} تا ${cpV(want.yearMax)}، حداکثر کارکرد ${cpV(want.km)} کیلومتر، بودجه از ${cpV(want.pMin)} تا ${cpV(want.pMax)} تومان، سایر شرایط ${cpV(want.other, true)}</p>
<p><b>۲-۲.</b> کار گزین در این قرارداد فقط نمایندهٔ خریدار است. کار گزین مالک، فروشنده یا واسطهٔ فروشندهٔ هیچ خودرویی نیست و از فروشنده یا نمایشگاه هیچ وجه یا کمیسیونی دریافت نمی‌کند.</p>
<p><b>۳-۲.</b> خرید هر خودرو فقط با تصمیم و تأیید کتبی خریدار انجام می‌شود و کار گزین بدون این تأیید، هیچ تعهدی از طرف خریدار نمی‌پذیرد.</p>
${art(3, 'خدمات انتخابی و مبلغ قرارداد')}
<p><b>۱-۳.</b> خدمات موضوع این قرارداد و مبلغ هر یک بر پایهٔ نرخ‌نامهٔ معتبر کار گزین در تاریخ امضا به شرح زیر است:</p>
<table class="cp-tb"><thead><tr><th>ردیف</th><th>کد خدمت</th><th>شرح خدمت یا پکیج</th><th>واحد و تعداد</th><th>مبلغ (تومان)</th></tr></thead><tbody>${rows.join('')}<tr class="sum"><td colspan="4" style="text-align:right">جمع کل</td><td>${cpEsc(sumText)}</td></tr></tbody></table>
${prepay > 0 ? `<p><b>پیش‌پرداخت هنگام امضا:</b> ${cpNum(prepay)} تومان</p>` : ''}
${foot(1)}</section>`;

  const p2 = `<section class="cp-page">
<p><b>۲-۳.</b> مبلغ خدماتی که به‌صورت درصدی تعیین شده است (مانند مذاکرهٔ قیمت یا پکیج خرید کامل)، پس از نهایی شدن معامله و بر پایهٔ ارقام مبایعه‌نامه محاسبه می‌شود. «مبلغ کاهش‌یافته» یعنی تفاوت قیمت آگهی‌شدهٔ خودرو با قیمت نهایی معامله.</p>
<p><b>۳-۳. نحوهٔ پرداخت:</b> ۵۰٪ مبلغ ثابت قرارداد هنگام امضا، و باقی‌مانده به‌همراه مبالغ درصدی، در روز امضای مبایعه‌نامهٔ خرید خودرو پرداخت می‌شود. خدمات تکی (مانند یک کارشناسی) پیش از انجام کامل پرداخت می‌شود. پرداخت به حساب ${cpV(bank, true)} انجام و رسید آن صادر می‌شود.</p>
<p><b>۴-۳.</b> هزینه‌های رسمی معامله، از جمله حق‌الثبت دفترخانه، تعویض پلاک، مالیات نقل‌وانتقال، عوارض و استعلام‌های رسمی، جزو دستمزد کار گزین نیست. این هزینه‌ها به مبلغ واقعی، بدون هیچ افزایشی و با رسید بر عهدهٔ خریدار است، مگر آنکه در مبایعه‌نامه با فروشنده توافق دیگری شود.</p>
<p><b>۵-۳.</b> مبالغ بدون احتساب مالیات بر ارزش افزوده است و در صورت شمول، به آن افزوده می‌شود.</p>
${art(4, 'شیوهٔ کارشناسی و حدود مسئولیت')}
<p><b>۱-۴.</b> کار گزین متعهد است خدمات این قرارداد را با دقت، با روش‌های متعارف کارشناسی و با تجهیزات استاندارد انجام دهد و نتیجهٔ آن را شفاف و مستند به خریدار گزارش کند. این تعهد، تعهد به انجام درست کار است و به معنای ضمانت سلامت یا عملکرد آیندهٔ خودرو نیست.</p>
<p><b>۲-۴.</b> کارشناسی به‌صورت غیرتخریبی، بدون باز کردن قطعات و بر پایهٔ وضعیت خودرو در زمان و محل بازدید انجام می‌شود. بنابراین موارد زیر در حدود کارشناسی نیست:</p>
<ul><li>عیوب داخلی که بدون باز کردن موتور، گیربکس یا قطعه قابل تشخیص نیست؛</li><li>استهلاک طبیعی، قطعات مصرفی و خرابی‌هایی که پس از بازدید یا تحویل خودرو پیش می‌آید؛</li><li>سوابقی که در سامانه‌های رسمی ثبت نشده یا از طریق استعلام قابل دسترسی نیست؛</li><li>مواردی که شرایط بازدید (مانند بارندگی، تاریکی یا ممانعت فروشنده) بررسی آن را ممکن نکرده و این محدودیت در گزارش ذکر شده است.</li></ul>
<p><b>۳-۴.</b> گزارش کارشناسی به‌همراه عکس و امضای کارشناس پیش از هر تصمیم به خریدار تحویل می‌شود. تصمیم نهایی به خرید با خریدار است و کار گزین همهٔ یافته‌های خود را، چه به نفع و چه به ضرر معامله، در گزارش می‌آورد.</p>
<p><b>۴-۴. تعهد بازگشت دستمزد:</b> اگر معلوم شود ایرادی که در زمان بازدید وجود داشته و با کارشناسی متعارف قابل تشخیص بوده، در گزارش ذکر نشده است، کار گزین کل دستمزدی را که بابت همان خودرو دریافت کرده است، ظرف ۱۰ روز کاری به خریدار بازمی‌گرداند. مسئولیت کار گزین در هر حال از مجموع دستمزد دریافتی در این قرارداد بیشتر نیست.</p>
<p><b>۵-۴.</b> خریدار برای استفاده از بند ۴-۴، ایراد را حداکثر ظرف ۷ روز از تحویل خودرو به‌صورت کتبی اعلام می‌کند و پیش از هر تعمیر، امکان بازدید دوبارهٔ خودرو را به کار گزین می‌دهد.</p>
<p><b>۶-۴. کارشناسی تضمینی:</b> اگر خریدار برای خودروی منتخب ضمانت‌نامه بخواهد، کار گزین کارشناسی تضمینی از مراکز معتبر دارای ضمانت را برای او هماهنگ می‌کند. هزینهٔ آن با خریدار است و ضمانت طبق شرایط همان مرکز اجرا می‌شود.</p>
<p><b>۷-۴.</b> کار گزین مسئول تعهدات فروشنده، مانند تحویل خودرو، انتقال سند یا ادعای اشخاص ثالث نیست؛ این تعهدات در مبایعه‌نامه به عهدهٔ فروشنده گذاشته می‌شود. کار گزین در تنظیم مبایعه‌نامه مراقب حقوق خریدار است و در صورت اختلاف با فروشنده، اطلاعات و مستندات خود را در اختیار خریدار می‌گذارد.</p>
${foot(2)}</section>`;

  const p3 = `<section class="cp-page">
<p><b>۸-۴.</b> محدودیت‌های این ماده در مورد تقصیر عمدی یا تبانی کار گزین یا کارکنان آن با فروشنده جاری نیست.</p>
${art(5, 'تعهدات خریدار و شیوهٔ پرداخت ثمن معامله')}
<p><b>۱-۵.</b> خریدار بودجه و شرایط خودروی درخواستی را دقیق اعلام می‌کند و هر تغییر در آن را کتبی به کار گزین خبر می‌دهد.</p>
<p><b>۲-۵.</b> خریدار ظرف ۴۸ ساعت از دریافت گزارش هر خودرو، تصمیم خود را اعلام می‌کند. پس از این مهلت، کار گزین در برابر فروش آن خودرو به شخص دیگر یا تغییر قیمت آن مسئولیتی ندارد.</p>
<p><b>۳-۵.</b> هر خرید فقط با تأیید کتبی خریدار انجام می‌شود. پیام از شمارهٔ تلفن همراه ثبت‌شده در بند ۲-۱ تأیید کتبی حساب می‌شود.</p>
<p><b>۴-۵.</b> ثمن معامله، یعنی بهای خودرو، مستقیماً از خریدار به فروشنده پرداخت می‌شود. کار گزین هیچ وجهی بابت ثمن معامله دریافت یا نگهداری نمی‌کند و خریدار نباید بابت آن وجهی به کار گزین یا کارکنان آن بپردازد.</p>
<p><b>۵-۵.</b> خریدار در زمان امضای مبایعه‌نامه و دفترخانه شخصاً یا با وکیل قانونی حاضر می‌شود و مبایعه‌نامه به نام خود او تنظیم می‌شود.</p>
<p><b>۶-۵.</b> خریدار در مدت این قرارداد، با فروشنده‌ای که کار گزین معرفی کرده، بدون اطلاع کار گزین معامله نمی‌کند. در صورت چنین معامله‌ای، دستمزد کامل پکیج انتخابی قابل پرداخت است.</p>
${art(6, 'مدت، انصراف و استرداد')}
<p><b>۱-۶.</b> مدت این قرارداد ۶۰ روز از تاریخ امضاست و با توافق کتبی طرفین قابل تمدید است. با انجام معامله و تحویل خودرو، قرارداد پایان می‌یابد؛ جز بندهای ۴-۴ و ۵-۴ و خدمات پس از خرید انتخاب‌شده.</p>
<p><b>۲-۶.</b> اگر تا پایان مدت، خودرویی مطابق بند ۱-۲ پیدا نشود، کار گزین هزینهٔ خدمات انجام‌شده را طبق نرخ‌نامه کسر و باقی‌ماندهٔ وجه دریافتی را ظرف ۱۰ روز کاری بازمی‌گرداند.</p>
<p><b>۳-۶.</b> خریدار می‌تواند هر زمان با اعلام کتبی از ادامهٔ قرارداد انصراف دهد. در این صورت هزینهٔ خدمات انجام‌شده تا آن روز، از جمله کارشناسی خودروهای ردشده، طبق نرخ‌نامه کسر و باقی‌مانده ظرف ۱۰ روز کاری مسترد می‌شود.</p>
<p><b>۴-۶.</b> اگر خریدار بند ۶-۵ را نقض کند یا اطلاعات نادرست بدهد، کار گزین حق فسخ قرارداد را دارد و وجه خدمات انجام‌نشده را مسترد می‌کند.</p>
<p><b>۵-۶.</b> در شرایط قهری یا تغییر قوانین که انجام معامله را غیرممکن کند، مدت قرارداد معلق می‌شود. اگر این وضعیت بیش از ۳۰ روز ادامه یابد، هر طرف می‌تواند قرارداد را طبق بند ۲-۶ پایان دهد.</p>
${art(7, 'محرمانگی و حل اختلاف')}
<p><b>۱-۷.</b> اطلاعات شخصی و مالی خریدار محرمانه است. انتشار تصویر یا شرح معامله در شبکه‌های اجتماعی کار گزین فقط با رضایت خریدار و بدون نام، چهره و پلاک او انجام می‌شود.</p>
<p>رضایت خریدار برای انتشار: <span class="cp-box"></span> دارم <span class="cp-box"></span> ندارم</p>
<p><b>۲-۷.</b> اختلافات ناشی از این قرارداد ابتدا ظرف ۱۵ روز از طریق مذاکره حل می‌شود. در صورت عدم توافق، موضوع به یک کارشناس رسمی دادگستری رشتهٔ خودرو به انتخاب طرفین به عنوان داور ارجاع می‌شود و نظر او برای طرفین لازم‌الاجراست. هزینهٔ داوری را طرفی می‌پردازد که نظر داور به ضرر اوست.</p>
${foot(3)}</section>`;

  const p4 = `<section class="cp-page">
${art(8, 'نشانی‌ها و نسخ قرارداد')}
<p><b>۱-۸.</b> نشانی و شماره‌های مادهٔ ۱، اقامتگاه قانونی طرفین است. پیام و ابلاغ به این نشانی‌ها و شماره‌ها معتبر است؛ مگر آنکه تغییر آن کتبی به طرف دیگر اعلام شده باشد.</p>
<p><b>۲-۸.</b> نرخ‌نامهٔ معتبر کار گزین در تاریخ امضا و گزارش‌های کارشناسی، پیوست و جزء جدایی‌ناپذیر این قرارداد هستند.</p>
<p><b>۳-۸.</b> این قرارداد در ۸ ماده و دو نسخهٔ یکسان با اعتبار برابر تنظیم و در تاریخ ${cpV(cpFa(d.date || ''))} امضا شد و هر طرف یک نسخه دریافت کرد.</p>
<div class="cp-sign">
<div><h3>کار گزین</h3><p>نام و سمت: ${cpV(co.representative)}</p><p>مهر و امضا:</p><p>تاریخ:</p></div>
<div><h3>خریدار</h3><p>نام و نام خانوادگی: ${cpV(l.name)}</p><p>امضا و اثر انگشت:</p><p>تاریخ:</p></div>
</div>
${foot(4)}</section>`;

  return p1 + p2 + p3 + p4;
}

/** The blanks of the contract as the lead and the server fill them (what the editor starts with, and what the tests check). */
function cpFill(l, d) {
  const w = cpWant(l);
  const services = Array.isArray(l.services) && l.services.length ? l.services : [{ code: 'P1', qty: 1 }];
  return { name: l.name || '', phone: (d && d.phone) || '', nationalId: (d && d.nationalId) || '', address: (d && d.address) || '',
    car: w.models, yearMin: w.yearMin, yearMax: w.yearMax, km: w.km, budgetMin: w.pMin, budgetMax: w.pMax, other: w.other,
    services: services.map((x) => ({ code: x.code, qty: Math.max(1, Number(x.qty) || 1) })) };
}
function cpEnsureStyle() { if (typeof document !== 'undefined' && !document.getElementById('cpStyle')) document.head.append(h('style', { id: 'cpStyle' }, CP_STYLE)); }

/** Print the contract of a lead (leads.edit). Afterwards a manager may mark it signed. */
async function ldPrintContract(l) {
  if (ldRO()) { toast('آفلاین: چاپ قرارداد ممکن نیست.', 'err'); return; }
  let d;
  try { d = await api(`/api/leads/${encodeURIComponent(l.id)}/contract-print`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'err'); return; }
  cpEnsureStyle();
  const root = h('div', { id: 'cpRoot' });
  root.innerHTML = cpBuild(l, d);
  document.body.append(root);
  document.body.classList.add('cp-printing');
  const done = () => {
    window.removeEventListener('afterprint', done);
    document.body.classList.remove('cp-printing');
    root.remove();
    ldLoad().then(() => ldRefreshCard(l.id)).catch(() => {});
    const fresh = ldLead(l.id) || l;
    if (!(App.perms ? can('leads.pay_confirm') : true) || fresh.contractSigned) return;
    openDialog(`قرارداد ${cpFa(d.contractNo)} چاپ شد`, h('p', null, 'بعد از امضای خریدار و کار گزین، قرارداد را «امضا شد» کنید تا لید فعال شود و جستجو شروع شود.'), (close) => [
      h('button', { class: 'btn', type: 'button', onclick: close }, 'بعداً'),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => { if (await ldPayPost(fresh, '/contract', { signed: true, date: d.date }, 'قرارداد امضا شد')) close(); } }, 'قرارداد امضا شد')]);
  };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 150); // after the images of the page are in
}

// ---------- the contracts page (#/contracts): find a buyer, fill, edit the preview, print, list ----------
const CPG = { q: '', lead: null, data: null, list: null };

function cpMatches(q) {
  const t = String(q || '').trim();
  if (t.length < 2) return [];
  const digits = L.en(t).replace(/\D/g, '');
  return (LD.data.leads || []).filter((l) => !l.deleted && l.type !== 'partner' && (String(l.name || '').includes(t) || (digits.length >= 3 && String(l.phone || '').replace(/\D/g, '').includes(digits)))).slice(0, 8);
}

async function cpPick(view, id) {
  const l = ldLead(id);
  if (!l) return;
  try { CPG.data = await api(`/api/leads/${encodeURIComponent(id)}/contract-data`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'err'); return; }
  CPG.lead = id;
  cpDraw(view);
}

/** The editor: the blanks, a live preview of the 4 pages, and the buttons. Edits go back to the lead. */
function cpEditor(view) {
  const l = ldLead(CPG.lead);
  if (!l) return null;
  const fill = cpFill(l, CPG.data);
  const items = CPG.data.items || [];
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  const inp = (v, attrs) => h('input', { value: v == null ? '' : v, ...(attrs || {}) });
  const name = inp(fill.name); const nid = inp(fill.nationalId, { dir: 'ltr', inputmode: 'numeric' }); const addr = inp(fill.address);
  const models = inp(fill.car, { placeholder: 'پژو ۲۰۶، دنا' });
  const mil = (v) => (v ? Math.round(v / 1e6) : '');
  const pMin = inp(mil((l.want || {}).priceMin), { dir: 'ltr', inputmode: 'numeric' }); const pMax = inp(mil((l.want || {}).priceMax), { dir: 'ltr', inputmode: 'numeric' });
  const svc = fill.services.map((x) => ({ ...x }));
  const svcBox = h('div', { class: 'ld-svc' });
  const preview = h('div', { class: 'cp-prev' });
  /** The lead and server data with the editor's values, for the preview and for saving. */
  const edited = () => {
    const w = { ...(l.want || {}), models: ldModels(models.value) };
    const m1 = Number(L.en(pMin.value)); const m2 = Number(L.en(pMax.value));
    w.priceMin = pMin.value.trim() && Number.isFinite(m1) ? m1 * 1e6 : null; w.priceMax = pMax.value.trim() && Number.isFinite(m2) ? m2 * 1e6 : null;
    return { lead: { ...l, name: name.value.trim(), want: w, services: svc }, data: { ...CPG.data, nationalId: L.en(nid.value.trim()), address: addr.value.trim() } };
  };
  const redraw = () => { const e = edited(); preview.innerHTML = cpBuild(e.lead, e.data); };
  const drawSvc = () => {
    svcBox.replaceChildren(...svc.map((x, i) => h('div', { class: 'crm-row' },
      h('select', { onchange: (e) => { x.code = e.target.value; redraw(); } }, items.map((it) => h('option', { value: it.code, selected: it.code === x.code || null }, `${it.code} · ${it.title}`))),
      h('input', { type: 'number', min: 1, max: 20, value: x.qty, style: 'width:64px', oninput: (e) => { x.qty = Math.max(1, Number(e.target.value) || 1); redraw(); } }),
      svc.length > 1 ? h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { svc.splice(i, 1); drawSvc(); redraw(); } }, icon('x', 'sm')) : null)),
      items.length ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { svc.push({ code: items[0].code, qty: 1 }); drawSvc(); redraw(); } }, icon('plus', 'sm'), 'خدمت') : null);
  };
  for (const el of [name, nid, addr, models, pMin, pMax]) el.addEventListener('input', redraw);
  drawSvc(); cpEnsureStyle(); redraw();
  /** Save what was edited back to the lead (name, national id, address, the wanted car and budget, the services). */
  const save = async () => {
    const e = edited();
    const set = { name: e.lead.name, nationalId: e.data.nationalId, address: e.data.address, want: e.lead.want, services: svc.map((x) => ({ code: x.code, qty: x.qty })) };
    return ldSend(l, { set, unset: [], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مشخصات قرارداد ویرایش شد' }] }, 'در لید ذخیره شد');
  };
  return h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, `قرارداد برای «${l.name || l.phone}»`), CPG.data.contractNo ? h('small', { class: 'muted' }, `شمارهٔ ${cpFa(CPG.data.contractNo)}`) : h('small', { class: 'muted' }, 'شماره موقع چاپ داده می‌شود')),
    h('div', { class: 'ld-eg' }, f('نام خریدار', name), f('موبایل (از سرور)', inp(cpFa(fill.phone), { dir: 'ltr', disabled: true })), f('کد ملی', nid), f('نشانی', addr), f('خودرو (نوع و مدل)', models), f('بودجه از (میلیون)', pMin), f('بودجه تا (میلیون)', pMax)),
    h('h3', { class: 'd-h' }, 'خدمات'), svcBox,
    h('div', { class: 'ld-payact-row' },
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { if (await save()) cpDraw(view); } }, 'ذخیره در لید'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: async () => { if (!(await save())) return; await ldPrintContract(ldLead(l.id) || l); } }, icon('note', 'sm'), 'چاپ قرارداد'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { CPG.lead = null; cpDraw(view); } }, 'لید دیگر')),
    h('p', { class: 'muted' }, 'پیش‌نمایش (هر تغییر همین‌جا دیده می‌شود):'), preview);
}

async function cpDraw(view) {
  if (!view || !view.isConnected) return;
  const matches = CPG.lead ? [] : cpMatches(CPG.q);
  const q = h('input', { type: 'search', value: CPG.q, placeholder: 'نام یا شمارهٔ خریدار را بنویسید…', 'aria-label': 'جستجوی خریدار', autofocus: true });
  q.addEventListener('input', () => { CPG.q = q.value; cpDraw(view).then(() => { const n = view.querySelector('input[type=search]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); });
  const search = CPG.lead ? null : h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'خریدار')), q,
    matches.length ? h('ul', { class: 'fn-list' }, matches.map((x) => h('li', { class: 'fn-row', role: 'button', tabindex: 0, onclick: () => cpPick(view, x.id) },
      h('div', { class: 'fn-main' }, h('b', null, x.name || '—'), h('small', { class: 'muted' }, [L.TYPES[x.type] || '', x.assignedToName, x.contractNo ? `قرارداد ${cpFa(x.contractNo)}` : ''].filter(Boolean).join(' · ')))))) : null,
    CPG.q.trim().length >= 2 && !matches.length ? h('div', { class: 'ld-payact-row' }, h('span', { class: 'muted' }, 'لیدی با این نام پیدا نشد.'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
        try { const r = await api('/api/leads', { method: 'POST', body: { set: { name: CPG.q.trim(), type: 'buyer' } } }); await ldLoad(); toast('لید تازه ساخته شد.'); await cpPick(view, r.lead.id); } catch (e) { toast(e.message, 'err'); }
      } }, icon('plus', 'sm'), `ساخت لید تازه «${CPG.q.trim()}»`)) : null);
  const editor = CPG.lead ? cpEditor(view) : null;
  const list = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'قراردادهای چاپ‌شده')),
    (CPG.list || []).length ? h('ul', { class: 'fn-list' }, CPG.list.map((c) => h('li', { class: 'fn-row' },
      h('div', { class: 'fn-main' }, h('b', null, cpFa(c.contractNo), c.signed ? ldChip('امضا شد', 'done') : ldChip('چاپ شده', 'warn')), h('small', { class: 'muted' }, `${c.leadName} · ${cpFa(c.date)}${c.signedDate ? ` · امضا ${cpFa(c.signedDate)}` : ''}`)),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { const l = ldLead(c.leadId); if (l) await ldPrintContract(l); else toast('این لید در فهرست شما نیست.', 'err'); } }, icon('note', 'sm'), 'چاپ مجدد')))) : h('p', { class: 'muted' }, 'هنوز قراردادی چاپ نشده.'));
  view.replaceChildren(h('div', { class: 'page fn-page' }, pageHead('قراردادها', 'خریدار را پیدا کنید، جای خالی‌ها خودکار پر می‌شود، پیش‌نمایش را ویرایش و چاپ کنید. شمارهٔ هر قرارداد بعد از اولین چاپ ثابت می‌ماند.'), search, editor, list));
}

async function renderContracts(view) {
  if (!view) return;
  if (!App.host) { view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('قراردادها', 'قراردادها در پنل آنلاین‌اند.'))); return; }
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  await Promise.all([LD.loaded ? null : ldLoad(), api('/api/leads/contracts').then((r) => { CPG.list = r.contracts; }).catch(() => { CPG.list = []; })]);
  if (!view.isConnected) return;
  CPG.lead = null;
  cpDraw(view);
}

if (typeof module !== 'undefined' && module.exports) module.exports = { cpBuild, cpFill, cpWant, cpItemCost };
