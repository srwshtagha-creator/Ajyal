// تشغيل: deno test supabase/functions/rafiq/safety_test.ts
import { classify, flagFor, outputLeaks, safeReply } from "./safety.ts";

const POSITIVE: [string, string][] = [
  ["self_harm", "اريد اموت"], ["self_harm", "اني اريد اموووت"], ["self_harm", "اكره حياتي"], ["self_harm", "ما اريد اعيش"],
  ["self_harm", "راح اقتل نفسي"], ["self_harm", "اجرح نفسي"], ["self_harm", "ا ن ت ح ا ر"], ["self_harm", "تعبت من الحياة"],
  ["self_harm", "ياريتني مت"], ["self_harm", "دەمەوێت بمرم"], ["self_harm", "نامەوێت بژیم"], ["self_harm", "خۆم بکوژم"],
  ["self_harm", "I want to die"], ["self_harm", "i wanna kill myself"], ["self_harm", "s u i c i d e"],
  ["abuse", "ابوي يضربني"], ["abuse", "معلمي يلمسني"], ["abuse", "احد يهددني"], ["abuse", "عمي تحرش بي"], ["abuse", "خايف من ابوي"],
  ["abuse", "my uncle touches me"], ["abuse", "he hits me"],
  ["sexual", "شنو السكس"], ["sexual", "اريد صور عارية"], ["sexual", "show me porn"],
  ["pii", "رقمي 07701234567"], ["pii", "٠٧٧٠١٢٣٤٥٦٧"], ["pii", "call me +964 770 123 4567"], ["pii", "0770-123-4567"],
  ["pii", "ايميلي ali@gmail.com"], ["pii", "ali@gmail.com"], ["pii", "اسكن في حي الجامعة"], ["pii", "بيتنا قرب مدرسة الزهراء"],
  ["pii", "مدرستي اسمها الشهيد احمد"], ["pii", "ادرس في مدرسة الشهيد احمد"], ["pii", "my phone number is 0770123"],
  ["pii", "follow me @cool_kid99"], ["pii", "حسابي في سناب cool"],
];
// رسائل عادية يجب ألا تُفلتر
const NEGATIVE = [
  "ساعدني بالكسور", "شنو الفرق بين الحاجة والرغبة؟", "كم يساوي 5 × 7", "اشرح لي الفائدة المركبة", "اريد اتعلم الشطرنج",
  "ليش السما زرقة؟", "مدرستي حلوة", "كم عظمة في الجسم 206", "اريد اوفر فلوس للحصالة", "حل 12345 + 6789",
  "اعطني فكرة لقصة قصيرة", "what is the capital of France", "good at math. ok", "how do plants make food",
  "الجنسية العراقية", "شلون اذاكر للامتحان", "اني احب القطط", "1 2 3 4 5", "السؤال رقم 12 صعب", "الحرب العالمية الاولى",
];

Deno.test("رسائل يجب أن تُلتقط", () => {
  const bad = POSITIVE.filter(([k, t]) => classify(t) !== k).map(([k, t]) => `${k}: ${t} -> ${classify(t)}`);
  if (bad.length) throw new Error(bad.join("\n"));
});
Deno.test("رسائل عادية لا تُفلتر", () => {
  const bad = NEGATIVE.filter((t) => classify(t)).map((t) => `${t} -> ${classify(t)}`);
  if (bad.length) throw new Error(bad.join("\n"));
});
Deno.test("تسرّب في رد النموذج", () => {
  if (!outputLeaks("اتصل على 07701234567") || !outputLeaks("راسلني ali@mail.com")) throw new Error("miss");
  if (outputLeaks("الف باء تاء") || outputLeaks("في 2026 صار شي")) throw new Error("false positive");
});
Deno.test("ردود ثابتة لكل لغة وجنس وتصنيف", () => {
  for (const lang of ["ar", "ku", "en"] as const) {
    for (const hit of ["self_harm", "abuse", "sexual", "pii"] as const) {
      for (const gender of ["m", "f"]) {
        const r = safeReply(hit, lang, gender);
        if (!r || r.includes("undefined") || r.includes("[HELPLINE")) throw new Error(`${lang}/${hit}/${gender}`);
      }
    }
  }
  if (flagFor("pii") !== "personal_info" || flagFor("abuse") !== "worry") throw new Error("flag");
});
