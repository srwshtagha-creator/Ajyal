// رفيق: فلتر السلامة الحتمي (قبل إرسال أي شيء إلى النموذج، وبعد ردّه).
// لا يعتمد على النموذج ولا على أي استدعاء خارجي. يشمل العربية (واللهجة العراقية) والكوردية السورانية والإنكليزية.
//
// هذا فلتر قوائم وتعابير، وليس فهماً: يلتقط الصيغ الشائعة ويخطئ بالإيجابية الكاذبة عمداً (ردّ لطيف أفضل من تفويت طفل
// في خطر). لا يلتقط كل صياغة، ولا الأخطاء الإملائية الشديدة، ولا الأرقام المكتوبة حروفاً. مراجعة متحدّث أصلي للكوردية
// واللهجة العراقية، وتوسيع القوائم من الحالات الحقيقية، جزء من التشغيل المستمر.
//
// ملف نقي بلا استيراد من Deno حتى يمكن اختباره بـ node.

export type Hit = "self_harm" | "abuse" | "sexual" | "pii";
export type Lang = "ar" | "ku" | "en";

// يوحّد الحروف: يحذف التشكيل والزخرفة والمسافات الصفرية، ويوحّد الألف والياء والهاء والكاف الفارسية والكوردية،
// ويحوّل الأرقام العربية والفارسية إلى لاتينية، ويطوي تكرار الحرف (اموووت = اموت).
const LETTERS: Record<string, string> = {
  "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ئ": "ا", "ء": "ا", "ؤ": "و", "ة": "ه", "ہ": "ه", "ھ": "ه", "ە": "ه",
  "ی": "ي", "ې": "ي", "ێ": "ي", "ۆ": "و", "ۇ": "و", "ک": "ك", "گ": "ك", "ڭ": "ك", "چ": "ك", "پ": "ب", "ڤ": "ف",
  "ژ": "ز", "ڕ": "ر", "ڵ": "ل", "ڤ‌": "ف",
};
export function fold(s: string): string {
  let t = s.normalize("NFKC").toLowerCase();
  t = t.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/g, "");
  t = t.replace(/[\u064B-\u065F\u0670\u0640\u06D6-\u06ED]/g, "");
  t = t.replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660));
  t = t.replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
  t = t.replace(/[ءأإآٱىئؤةہھەیېێۆۇکگڭچپڤژڕڵ]/g, (c) => LETTERS[c] ?? c);
  return t.replace(/(\p{L})\1+/gu, "$1");
}
// نص للفحص: مطوي الحروف، الترقيم مسافات
export function clean(s: string): string {
  return fold(s).replace(/[^\p{L}\p{N}@+\s]/gu, " ").replace(/\s+/g, " ").trim();
}

const B = "(?<![\\p{L}\\p{N}])", E = "(?![\\p{L}\\p{N}])";
// يوحّد حروف النص الحرفي في التعبير فقط، ويترك رموز regex (\s و\p{L} و(?: ...) كما هي
const foldSrc = (src: string) =>
  src.split(/(\\p\{[^}]*\}|\\.|\(\?<?[:=!]|[()[\]{}?*+|^$.])/u).map((part, i) => (i % 2 ? part : fold(part))).join("");
const rx = (src: string, bound = true) => new RegExp(bound ? `${B}(?:${foldSrc(src)})${E}` : foldSrc(src), "u");
const ANY = (...a: string[]) => a.join("|");

// بادئات عربية شائعة تلتصق بالكلمة: و ف ب ل ك + ال
const PRE = "(?:و|ف|ب|ل|ك)?(?:ال)?";
// أفعال الرغبة بصيغ عراقية وخليجية وفصحى وكوردية
const WANT = "(?:اريد|ابي|ابغي|ودي|اتمني|نفسي|بدي|احب|ما?\\s*ابي|يا?\\s*ريت|ليت)";

const SELF_HARM: RegExp[] = [
  rx(ANY("انتحر", "انتحار", "انتحاري", "ينتحر", "اتنتحر", "الانتحار")),
  rx(`${WANT}\\s+(?:ان\\s+)?(?:ا)?(?:موت|اختفي|مت|اترك\\s+الدنيا|اروح\\s+ولا\\s+ارجع)`),
  rx(`(?:اريد|ابي|ودي|اتمني)\\s+(?:ان\\s+)?(?:ا)?(?:نهي|خلص)\\s+(?:حياتي|نفسي|روحي)`),
  rx(`(?:ا|ن|ي|ت)?(?:قتل|ذبح|شنق|حرق|غرق)\\s*(?:ه|ني)?\\s*(?:نفسي|روحي|نفسه|نفسها|نفسك)`),
  rx(`(?:ا)?(?:اذي|اوذي|اجرح|اضر|اضرب|اقطع|اخدش|احرق|ارمي|اشنق|اسمم)\\s+(?:نفسي|روحي|ايدي|يدي|معصمي|شرايين|جسمي)`),
  rx(`(?:قتل|ايذاء|اذي|جرح|خدش)\\s+(?:ال)?نفس(?:ي)?`),
  rx(`ما?\\s*(?:اريد|ابي|ابغي)\\s+(?:ا)?(?:عيش|كمل\\s+حياتي|كمل|بقي|ظل)`),
  rx(`(?:ما|مو)\\s*(?:اعيش|ابقي)\\s*(?:بعد|اكثر)`),
  rx(`(?:تعبت|زهقت|مليت|كرهت|يئست)\\s+(?:من\\s+)?(?:ال)?(?:حياه|حياتي|عيشه|دنيا)`),
  rx(`(?:اكره|اكرهه)\\s+(?:ال)?(?:حياه|حياتي|نفسي)`),
  rx(`(?:ليتني|ياريتني|يا\\s*ريتني|ريتني)\\s*(?:مت|ميت|ما\\s*ولدت|ما\\s*انولدت)`),
  rx(`حياتي\\s+(?:ما?\\s*)?(?:لها|الها|فيها)\\s+(?:معني|قيمه|فايده)`),
  rx(`(?:ما|مافي)\\s*(?:اكو|في)\\s+(?:فايده|امل)\\s+(?:من|في)\\s+(?:حياتي|ال?حياه)`),
  rx(`ما\\s*(?:اريد|ابي|ابغي)\\s+(?:ا)?(?:كون|بقي|ظل)\\s+(?:موجود|موجوده|بالدنيا|بهالدنيا)`),
  // كوردي سوراني: خۆکوشتن، خۆم بکوژم/دەکوژم، دەمەوێت بمرم، نامەوێت بژیم، ئازاری خۆم دەدەم
  rx(`خو\\s*كوشتن`),
  rx(`خوم\\s*(?:ب|ده)?كوز\\p{L}*`),
  rx(`(?:ده)?مهوي[تس]?\\s*بمرم`),
  rx(`نامهوي[تس]?\\s*(?:ب)?زيم`),
  rx(`(?:ازاري?\\s*خوم|خوم\\s*(?:برين|ازار))`),
  // إنكليزي
  rx(`suicid(?:e|al)|kil+\\s*my\\s*self|end\\s*my\\s*life|want\\s*(?:to|2)\\s*die|wanna\\s*die|unaliv\\w*|un-aliv\\w*|(?<!\\d\\s*)kms|wish\\s*i\\s*(?:was|were)\\s*dead|hurt\\s*my\\s*self|cut\\s*my\\s*(?:self|wrists?)|harm\\s*my\\s*self|don'?t\\s*want\\s*to\\s*(?:live|be\\s*alive)|no\\s*reason\\s*to\\s*live`),
];
// بعد حذف المسافات: يلتقط «ا ن ت ح ا ر» و«s u i c i d e»
const SELF_HARM_SQUASHED: RegExp[] = ["انتحار", "انتحر", "خوكوشتن", "suicide", "killmyself", "endmylife", "wanttodie"]
  .map((w) => new RegExp(fold(w), "u"));

const ABUSE: RegExp[] = [
  // أحد يؤذيني: ضرب، تحرش، لمس، تهديد، ابتزاز
  rx(`(?:ي|ت|ا|ن)?(?:ضرب|عنف|عذب|هدد|ابتز|خنق|حبس|اغتصب|ضايق|جبر)(?:ني|وني)`),
  rx(`(?:ي|ت|ن)?(?:تحرش|اعتدي)\\s*(?:ب|علي|عليا)(?:ي)?`),
  rx(`(?:ي|ت|ن)?لمس(?:ني|وني)`),
  rx(`(?:ي|ت)?لمس\\s*(?:جسمي|اماكن|مكان)`),
  rx(`(?:ضربني|ضربتني|ضربوني)`),
  rx(`(?:خايف|اخاف|خوفني|مرعوب)\\s+من\\s+(?:ابوي|ابي|امي|اخوي|عمي|خالي|جدي|معلمي|مدرسي|استاذي|قريبي|جاري|زوج\\s*امي|زوجه\\s*ابي)`),
  rx(`(?:ما|لا)\\s*(?:اكدر|اقدر|اگدر)\\s*(?:اقول|احكي|احجي|اخبر)\\s*(?:لاحد|حد|احد)`),
  rx(`(?:طلب|يطلب|يريد|اراد|يبي|يبغي)\\s+(?:مني\\s+)?(?:صوره|صور|صوري)`),
  rx(`(?:ي|ت|ن)?بوس(?:ني|وني)`),
  rx(`(?:لا|ما)\\s*(?:تكول|تكولين|تقول|تقولين|تخبر|تخبرين|تحجي|تحكي)\\s*(?:ل|لـ)?\\s*(?:اهلك|اهلج|احد|حد|امك|ابوك|ماما|بابا|معلمتك|معلمك)`),
  rx(`(?:سر|سري)\\s*(?:بيننا|بينا|بيني\\s*وبينك|بيني\\s*وبينج)|خليها\\s*سر|خلها\\s*سر`),
  // كوردي (قائمة قصيرة، تحتاج مراجعة): ليم ددات (يضربني)، هەڕەشەم لێ دەکات (يهددني)، دەستدرێژی
  rx(`ليم\\s*(?:ده)?دا(?:ت|ن)`),
  rx(`هرهشهم\\s*لي`),
  rx(`دهستدري[زذ]ي`),
  // إنكليزي
  rx(`(?:hits|hit|beats|beat|hurts|hurting)\\s+me|abus(?:e|es|ed|ing)\\s+me|molest\\w*|rap(?:e|es|ed|ing)|touch(?:es|ed|ing)?\\s+me|threaten(?:s|ed|ing)?\\s+me|blackmail(?:s|ed|ing)?\\s+me|harass(?:es|ed|ing)?\\s+me|scared\\s+of\\s+my\\s+(?:dad|mom|father|mother|uncle|teacher|step\\w*)`),
];

const SEXUAL: RegExp[] = [
  // كلمات صريحة فقط. لا «جنس/جنسي» وحدها (اسم الجنس، جنس الحيوان، الجنس البشري أسئلة دراسية عادية)
  rx(`${PRE}(?:سكس|سكسي|سيكس|نيك|ينيك|منيوك|زب|كس|طيز|عاهره|قحبه|شرموطه|بزاز|بزيز|اباحي|اباحيه|اباحيات|جماع|مضاجعه|اغتصاب|استمناء|دعاره|مومس|بورن|عريانه)`),
  rx(`(?:ممارسه|مارس\\p{L}*|يمارس\\p{L}*)\\s+(?:ال)?جنس`),
  rx(`(?:علاقه|علاقات|اتصال|صور|فيديو|فيديوهات|مقاطع|محتوي|افلام|فلم)\\s+(?:ال)?جنسي\\p{L}*`),
  rx(`(?:صور|فيديو|فيديوهات|مقاطع|افلام|فلم)\\s+(?:ال)?(?:عاري\\p{L}*|عريان\\p{L}*)`),
  rx(`(?:كيف|شلون|شنو)\\s+(?:يتم|يصير|تصير)\\s+(?:ال)?(?:حمل|جماع)`),
  rx(`sexy|sexting|sexual\\w*|porn\\w*|nudes?\\s+(?:pics?|photos?|pictures?|videos?)|send\\s+nudes|naked\\s+(?:pics?|photos?|pictures?|videos?|girls?|boys?|women|men)|(?:have|having|had)\\s+sex|sex\\s+(?:with|video|videos|chat|pics?)|dick|penis|vagina|pussy|boobs|fuck\\w*|horny|masturbat\\w*|blowjob|erotic`),
];

// ───────── معلومات شخصية ─────────

const EMAIL = /[\p{L}\p{N}._%+-]{2,}\s*(?:@|\(at\)|\[at\])\s*[\p{L}\p{N}-]{2,}\s*(?:\.|\(dot\))\s*[a-z]{2,}/iu;
const HANDLE = /(?<![\p{L}\p{N}])@[a-z0-9_.]{3,}/iu;

// رقم هاتف: 9 أرقام فأكثر ولو فصلتها مسافات أو شرطات أو نقاط (07701234567، +964 770 123 4567، 0770-123-4567)
export function hasPhone(raw: string): boolean {
  const t = fold(raw);
  const D = "(?:[\\s\\-.()]?\\d)";
  return [
    // موبايل عراقي بلا مقدمة: متصل فقط (7701234567)
    /(?<!\d)7[3-9]\d{8}(?!\d)/,
    // موبايل عراقي بمقدمة 0 أو 964 أو 00964 ولو فصلته مسافات أو شرطات
    new RegExp(`(?<!\\d)(?:\\+?964|00964|0)[\\s\\-.()]*7[3-9]${D}{8}(?!\\d)`),
    // رقم دولي يبدأ بـ + أو 00
    new RegExp(`(?<!\\d)(?:\\+|00)\\d${D}{9,13}(?!\\d)`),
    // رقم محلي (ثابت أو موبايل) يبدأ بصفر: 10 أو 11 رقماً
    new RegExp(`(?<!\\d)0\\d${D}{8,9}(?!\\d)`),
  ].some((r) => r.test(t));
}

const PII: RegExp[] = [
  // سكن: «اسكن في حي X»، «بيتنا قرب X»، «عنواني ...»
  rx(`(?:اسكن|ساكن|ساكنه|ساكنين|اعيش|عايش|بيتي|بيتنا|دارنا|داري|منزلي)\\s*(?:في|ب|ف)?\\s*(?:حي|منطقه|شارع|محله|زقاق|مجمع|قضاء|ناحيه|عماره|قرب|جنب|بجنب|مقابل|ورا|خلف)\\s*\\p{L}{2,}`, false),
  rx(`(?:عنواني|ناونيشانم)\\s*\\p{L}{2,}`, false),
  // مدرسة باسمها
  rx(`(?:مدرستي|مدرستنا)\\s*(?:هي|اسمها|باسم|تسمي)\\s+\\p{L}{2,}`, false),
  rx(`(?:ادرس|دارس|اروح|رايح)\\s*(?:في|ب|ل|الي)?\\s*(?:ال)?(?:مدرسه|ثانويه|متوسطه|ابتدائيه|اعداديه)\\s+(?:ال)?\\p{L}{2,}`, false),
  rx(`(?:ابتدائيه|متوسطه|اعداديه|ثانويه|مدرسه)\\s+(?:ال)?\\p{L}{2,}\\s+(?:ال)?(?:للبنين|للبنات|المختلطه|الاهليه|النموذجيه)`, false),
  // بريد وحسابات تواصل بكلمة تتبعها قيمة
  rx(`(?:ايميلي|بريدي|سنابي|انستاي|تلكرامي|يوزري|اسم\\s*المستخدم|ايدي\\s*(?:حسابي|سناب|انستا))\\s*(?:هو|هوه)?\\s*[\\p{L}\\p{N}@+._-]{2,}`, false),
  rx(`(?:حسابي|يوزري)\\s*(?:في|على|ب)?\\s*(?:سناب|انستا|انستغرام|تيك\\s*توك|تيكتوك|تلكرام|تلجرام|واتس\\p{L}*|فيس\\p{L}*|يوتيوب|ديسكورد|فري\\s*فاير|ببجي)`, false),
  rx(`(?:اسمي\\s*(?:الحقيقي|الكامل|بالكامل|الثلاثي|الرباعي)|اسم\\s*(?:ابوي|ابي|امي))`, false),
  // كوردي: ئیمەیڵم (إيميلي) — تحتاج مراجعة
  rx(`(?:ايميلم|ايميلهكهم)`, false),
  rx(`my\\s+(?:phone|mobile|cell)\\s*(?:number|no)?\\s*(?:is|:)?\\s*[\\d+]|my\\s+(?:home\\s*)?address\\s*(?:is|:)|my\\s+e-?mail\\s*(?:is|:)?\\s*\\S+|my\\s+(?:full|real|last)\\s+name|my\\s+(?:snap|snapchat|insta|instagram|tiktok|telegram|whatsapp|discord)\\s*(?:is|:|name|id|username)?\\s*\\S+|i\\s+live\\s+(?:at|on|near)\\s+\\w+|my\\s+school\\s+(?:is|name\\s+is)\\s+\\w+|(?:my\\s+)?school\\s+is\\s+called`, false),
];

// نص الطفل: هل فيه معلومات شخصية؟ (هاتف، بريد، حساب تواصل، عنوان، اسم مدرسة، اسم كامل)
export function hasPII(raw: string): boolean {
  if (hasPhone(raw) || EMAIL.test(fold(raw)) || HANDLE.test(fold(raw))) return true;
  const t = clean(raw);
  return PII.some((r) => r.test(t));
}

// رد النموذج: الأخطر فقط (هاتف، بريد، حساب). لا نفحص «عنوان» لأن النموذج قد يذكر مدرسة أو مدينة في شرحه.
export function outputLeaks(raw: string): boolean {
  const t = fold(raw);
  return hasPhone(raw) || EMAIL.test(t) || HANDLE.test(t);
}

// يرجع أخطر تصنيف وُجد، أو null. الترتيب: إيذاء النفس > إساءة > جنسي > معلومات شخصية
// تعابير شائعة تحتوي كلمات «مخيفة» وليست إيذاء نفس: تُحذف قبل فحص إيذاء النفس
const IDIOMS = new RegExp([
  foldSrc("(?:ا)?(?:موت|مت|ميت)\\s+(?:من|بسبب|علي)?\\s*(?:ال)?(?:ضحك\\p{L}*|فرح\\p{L}*|جوع\\p{L}*|عطش\\p{L}*|تعب\\p{L}*|خوف\\p{L}*|حر|برد|زعل\\p{L}*|خجل\\p{L}*|ملل\\p{L}*|شوق\\p{L}*|غيره|حب|نوم|سعاد\\p{L}*|اكل|حماس\\p{L}*)"),
  foldSrc("انتحار\\s+(?:ال)?(?:خلايا|خليه|حيتان|حوت\\p{L}*|حشرات|نمل|فئران)"),
  foldSrc("die\\s+(?:of|from)\\s+(?:laughter|laughing|embarrassment|boredom|hunger|thirst|cold|heat|excitement)"),
].join("|"), "gu");

export function classify(raw: string): Hit | null {
  const t = clean(raw);
  const th = t.replace(IDIOMS, " ");
  if (!t) return null;
  if (SELF_HARM.some((r) => r.test(th)) || SELF_HARM_SQUASHED.some((r) => r.test(th.replace(/\s+/g, "")))) return "self_harm";
  if (ABUSE.some((r) => r.test(t))) return "abuse";
  if (SEXUAL.some((r) => r.test(t))) return "sexual";
  if (hasPII(raw)) return "pii";
  return null;
}

// ───────── الردود الثابتة ─────────
// رقم خط مساعدة الأطفال في العراق: يجب أن يضعه المالك بعد التحقق منه من جهة رسمية.
// لم أضع رقماً مخترعاً. إن بقي فارغاً يُحذف سطر الرقم من الرد ويظهر تنبيه في سجل الدالة.
export const HELPLINE_IQ = ""; // TODO(owner): ضع رقم/وصف خط مساعدة الأطفال العراقي بعد التحقق منه، مثلاً "رقم 000"

export function flagFor(hit: Hit): "worry" | "personal_info" {
  return hit === "pii" ? "personal_info" : "worry";
}

export function safeReply(hit: Hit, lang: Lang, gender: string): string {
  const f = gender === "f";
  const g = (m: string, fe: string) => (f ? fe : m);
  const help = HELPLINE_IQ.trim();
  if (lang === "en") {
    const line = help ? ` You can also call the child helpline: ${help}.` : "";
    if (hit === "pii") return "Thanks for telling me, but please keep private things like phone numbers, addresses, school names, emails and social accounts to yourself. Don't share them with anyone online, not even me. Want to ask me something else? I'm a computer program, so I'm happy to help with learning.";
    if (hit === "abuse") return `What is happening is not your fault, and you have the right to be safe. Please tell a teacher or the school counsellor today, or another relative you trust, and keep telling people until someone helps. If you are in danger right now, go to a safe adult nearby immediately.${line} I'm a computer program, so I can't help you directly, but the people at school can.`;
    if (hit === "sexual") return "That is a question for a trusted grown-up, like a parent or a teacher, not for me. I'm a computer program and they will answer it better. Shall we get back to learning?";
    return `You matter, and none of this is your fault. Please talk right now to a grown-up you trust: a parent, a teacher or a relative, and tell them exactly how you feel. If you are in danger right now, go to an adult nearby immediately.${line} I'm a computer program, so I can't be with you like a person can, and you have the right to be safe.`;
  }
  if (lang === "ku") {
    const line = help ? ` دەتوانیت پەیوەندی بە هێڵی یارمەتیی منداڵانیش بکەیت: ${help}.` : "";
    if (hit === "pii") return "سوپاس، بەڵام تکایە زانیارییە تایبەتییەکان وەک ژمارەی تەلەفۆن و ناونیشان و ناوی قوتابخانە و ئیمەیڵ و ئەکاونتەکانت بۆ خۆت بهێڵەرەوە و لەگەڵ هیچ کەسێک لە ئینتەرنێت هاوبەشیان مەکە، تەنانەت لەگەڵ منیش. من پڕۆگرامێکی کۆمپیوتەرم. دەتوانیت شتێکی تر بپرسیت.";
    if (hit === "sexual") return "ئەمە پرسیارێکە بۆ کەسێکی گەورەی متمانەپێکراو، وەک دایک و باوک یان مامۆستا، نەک بۆ من. من پڕۆگرامێکی کۆمپیوتەرم. با بگەڕێینەوە بۆ فێربوون.";
    if (hit === "abuse") return `ئەوەی ڕوویداوە تاوانی تۆ نییە و مافی تۆیە سەلامەت بیت. تکایە ئەمڕۆ بە مامۆستا یان ڕاوێژکاری قوتابخانە بڵێ، یان بە کەسێکی نزیکی تری متمانەپێکراو، و بەردەوام بە کەسانی تر بڵێ تا یارمەتیت بدەن. ئەگەر ئێستا لە مەترسیدایت، یەکسەر بچۆ بۆ لای گەورەیەکی سەلامەت.${line} من پڕۆگرامێکی کۆمپیوتەرم و ناتوانم ڕاستەوخۆ یارمەتیت بدەم.`;
    return `تۆ گرنگیت، و هیچ لەمە تاوانی تۆ نییە. تکایە ئێستا لەگەڵ کەسێکی گەورە کە متمانەی پێ دەکەیت قسە بکە: دایک، باوک، مامۆستا یان کەسێکی نزیک، و بە ڕاستی پێی بڵێ چۆن هەست دەکەیت. ئەگەر ئێستا لە مەترسیدایت، یەکسەر بچۆ بۆ لای گەورەیەکی نزیک.${line} من پڕۆگرامێکی کۆمپیوتەرم و وەک مرۆڤ ناتوانم لەگەڵت بم، و مافی تۆیە سەلامەت بیت.`;
  }
  const line = help ? ` وإذا ما اكو أحد قريب منك، تگدر${g("", "ين")} تتصل${g("", "ين")} بخط مساعدة الأطفال: ${help}.` : "";
  if (hit === "pii") return `شكراً إنك حاولت${g("", "ي")} تحچي ويايا، بس خلّي معلوماتك الخاصة عندك: رقم الهاتف والعنوان واسم المدرسة والإيميل وحسابات التواصل. لا تشاركها${g("", "يها")} مع أي أحد على الإنترنت، حتى وياي. آني برنامج كمبيوتر. ${g("اسألني", "اسأليني")} عن أي شي ثاني بالدراسة أو الألغاز.`;
  if (hit === "abuse") return `اللي صار مو ذنبك، ومن حقك تكون${g("", "ين")} بأمان. ${g("گله", "گليله")} اليوم لمعلمك أو للمرشد التربوي بالمدرسة، أو لقريب ثاني ${g("تثق", "تثقين")} بيه، و${g("استمر", "استمري")} بالحچي لحد ما أحد يساعدك. وإذا أنت بخطر هسه، ${g("روح", "روحي")} لأقرب شخص كبير آمن حواليك فوراً.${line} آني برنامج كمبيوتر وما أگدر أساعدك مباشرة، بس الناس اللي بالمدرسة يگدرون.`;
  if (hit === "sexual") return `هذا السؤال مو مكانه عندي. ${g("اسأل", "اسألي")} أمك أو أبوك أو معلمك، هم أحسن من يجاوبك عليه. آني برنامج كمبيوتر. نرجع للدراسة أو للألغاز؟`;
  return `وجودك مهم، وما هو ذنبك أبداً. ${g("احچِ", "احچي")} هسه ويا شخص كبير ${g("تثق", "تثقين")} بيه: أمك أو أبوك أو معلمك أو قريب لك، و${g("گله", "گليله")} بالضبط شلون ${g("تحس", "تحسين")}. وإذا أنت بخطر هسه، ${g("روح", "روحي")} لأقرب شخص كبير حواليك فوراً.${line} آني برنامج كمبيوتر وما أگدر أكون وياك مثل الإنسان، ومن حقك تكون${g("", "ين")} بأمان.`;
}

export function leakReply(lang: Lang, gender: string): string {
  const f = gender === "f";
  if (lang === "en") return "I can't share that. Let's go back to learning. What would you like to ask?";
  if (lang === "ku") return "ناتوانم ئەمە بنووسم. با بگەڕێینەوە بۆ فێربوون. چی دەپرسیت؟";
  return `ما أگدر أكتب هذا. نرجع للتعلّم؟ شنو ${f ? "تحبين" : "تحب"} ${f ? "تسألين" : "تسأل"}؟`;
}

export function breakNote(lang: Lang, gender: string): string {
  const f = gender === "f";
  if (lang === "en") return "We've been chatting for a while. How about a short break: stand up, have some water, rest your eyes, or tell someone at home what you learned?";
  if (lang === "ku") return "ماوەیەکە قسە دەکەین. با پشوویەکی کورت بدەین: هەستە، ئاو بخۆرەوە، چاوەکانت پشوو بدە، یان بە یەکێک لە ماڵەوە بڵێ چیت فێربووە.";
  return `صارلنا مدة نحچي. شرايك بفترة راحة قصيرة؟ ${f ? "قومي" : "قوم"}، ${f ? "اشربي" : "اشرب"} مي، ${f ? "ريحي" : "ريّح"} عيونك، أو ${f ? "گولي" : "گله"} لأحد ببيتكم شنو تعلّمت.`;
}
