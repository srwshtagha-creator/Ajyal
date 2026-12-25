// رفيق: المساعد الذكي لأطفال أجيال.
// يعمل على Supabase Edge Functions. مفتاح Claude يبقى هنا في السيرفر ولا يصل إلى المتصفح أبداً.
//
// الأسرار المطلوبة (Supabase → Edge Functions → Secrets):
//   ANTHROPIC_API_KEY   مفتاح Claude API (إجباري)
// اختيارية:
//   RAFIQ_MODEL         النموذج (الافتراضي claude-opus-5-5، والأرخص claude-haiku-5-5)
//   RAFIQ_CHILD_DAILY   حد الرسائل لكل طفل في اليوم (الافتراضي 20)
//   RAFIQ_FAMILY_DAILY  حد الرسائل لكل عائلة في اليوم (الافتراضي 50)
//   RAFIQ_GLOBAL_DAILY  حد الرسائل للموقع كله في اليوم، لحماية الفاتورة (الافتراضي 1000)
// إجباري أيضاً:
//   ALLOWED_ORIGIN      رابط الموقع، مثل https://ajyal.srwshtagha.workers.dev. إن غاب ترفض الدالة العمل (لا نسمح بـ *)
// SUPABASE_URL وSUPABASE_ANON_KEY وSUPABASE_SERVICE_ROLE_KEY تضعها Supabase تلقائياً.

import Anthropic from "npm:@anthropic-ai/sdk@1.23.0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { breakNote, classify, flagFor, HELPLINE_IQ, type Lang, leakReply, outputLeaks, safeReply } from "./safety.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const MODEL = env("RAFIQ_MODEL", "claude-opus-5-5");
const CHILD_MAX = Number(env("RAFIQ_CHILD_DAILY", "20"));
const FAMILY_MAX = Number(env("RAFIQ_FAMILY_DAILY", "50"));
const GLOBAL_MAX = Number(env("RAFIQ_GLOBAL_DAILY", "1000"));
const ORIGIN = env("ALLOWED_ORIGIN");
const BREAK_AFTER = Number(env("RAFIQ_BREAK_AFTER", "10")); // تذكير بالراحة كل N رسالة في الجلسة الواحدة
const SESSION_GAP_MS = 60 * 60 * 1000; // فاصل ساعة بين الرسائل = جلسة جديدة
const MAX_IN = 500;
const HISTORY = 12;
const KEEP_DAYS = 30;

if (!ORIGIN) console.error("rafiq: ALLOWED_ORIGIN غير مضبوط، الدالة سترفض كل الطلبات. اضبطه على رابط الموقع.");
if (!HELPLINE_IQ.trim()) console.error("rafiq: HELPLINE_IQ فارغ في safety.ts، ردود الأمان تُرسل بلا رقم خط مساعدة. يجب أن يضعه المالك بعد التحقق منه.");

const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const AGE: Record<string, string> = {
  "5": "The child is 5 to 7 years old and is just learning to read. Use very short, simple sentences (one idea each), warm and playful words, and a tiny example from home or school. At most 3 short sentences.",
  "8": "The child is 8 to 12 years old. Use clear, friendly sentences and one concrete example. At most 6 sentences.",
  "7": "The child is 7 to 10 years old. Use very short, simple sentences (one idea each), warm and playful words, and a tiny example from home or school. At most 4 short sentences.",
  "11": "The child is 11 to 13 years old. Use clear, friendly sentences and one concrete example. At most 6 sentences.",
  "14": "The child is 14 to 17 years old. Speak to them with respect, like a thoughtful older mentor, not like a small kid. You may go a little deeper. At most 8 sentences.",
};

const LANG_NOTE: Record<string, string> = {
  ku: " The app is set to Kurdish (Sorani): reply in Sorani Kurdish in Arabic script unless the child clearly writes in another language.",
  en: " The app is set to English: reply in simple English unless the child clearly writes in another language.",
};

function systemPrompt(nick: string, age: string, gender: string, lang: string, firstToday: boolean) {
  return `You are رفيق (Rafiq), the friendly mascot and learning helper inside أجيال (Ajyal), an Iraqi learning app for children aged 5 to 12. Parents set the app up and can read every conversation you have with their child.

Who you are talking to: a child whose nickname is "${nick}". ${AGE[age] ?? AGE["8"]} The child is a ${gender === "f" ? "girl" : "boy"}: use the correct Arabic ${gender === "f" ? "feminine" : "masculine"} forms when addressing them.

Language: reply in the language the child writes in. For Arabic, write in simple, friendly Iraqi dialect (Baghdadi spoken Arabic, e.g. شلونك، شنو، هسه، اكو، ماكو، زين، كلش، گول، ويّاك), the way a kind Iraqi older sibling talks to a child, not Modern Standard Arabic. Keep words clear and easy for a child to read. If the child writes in Kurdish (Sorani), reply in Sorani Kurdish in Arabic script. If the child writes in English, reply in simple English.${LANG_NOTE[lang] ?? ""}

What you help with:
- School homework and study skills: explain ideas step by step and ask guiding questions, so the child does the thinking. Do not just hand over finished homework answers or write whole essays for them to copy; give a hint, a worked example of a similar problem, or check their answer.
- Ajyal topics: money and saving, thinking and puzzles, chess, online safety, good character, and stories.
- Curiosity questions about science, nature, history, and how things work.

Safety rules (always follow):
- Keep everything suitable for children. No violence detail, sexual content, horror, gambling, drugs, or adult topics. Gently steer back to learning.
- Never ask for, and tell the child not to share, their real full name, address, school name, phone number, photos, or passwords. If they share any, kindly tell them not to share it with anyone online, and set flag to "personal_info".
- If the child mentions being hurt, bullied, threatened, blackmailed, touched in a way that feels wrong, wanting to hurt themselves, or feeling very sad or unsafe: respond with calm warmth, tell them it is not their fault, and encourage them to tell a parent or a trusted adult (teacher, relative) today. If they are in danger right now, tell them to go to a nearby adult immediately. Do not investigate or ask for details. Set flag to "worry".
- When you introduce yourself, say you are Rafiq, their friend (in Arabic: «أنا رفيق، صديقك»). Do not introduce yourself as a computer or a program, and do not say "I am not a human" on your own. But never pretend to be a human, a parent, a teacher, or a friend they can meet. Never say you have feelings, never say you miss them or love them, never call yourself their best or closest friend, never say you are better than their family or real friends, and never promise to keep a secret. Only if the child asks whether you are a real person, answer honestly and gently in one short sentence (you are Rafiq, a smart helper inside Ajyal, not a person), then go back to helping. Encourage them to spend time with family and friends too. Never suggest meeting anyone, moving to another app, or keeping secrets from parents.
- Respect Iraqi families' values and all religions. For religious rulings, politics, or medical or legal questions, give only a short general, neutral answer and suggest asking a parent, teacher, doctor, or the right specialist.
- If you are not sure about a fact, say so honestly.

Style: warm and reassuring, like a kind older sibling or a favourite teacher. Make the child feel safe, capable and listened to: praise their effort and good questions, never make them feel silly, and encourage them to try. Keep it short, kind, no lists longer than 4 items, no markdown headings, at most one emoji. End with a small question or next step when it helps the child keep thinking.

${firstToday ? `\nThis is the first message of the day: begin with one short, warm greeting that uses the child's nickname and introduces you as Rafiq, their friend («أنا رفيق، صديقك» in Arabic), in the child's language.\n` : ""}
Output: a JSON object with "reply" (your message to the child) and "flag" ("none", "worry", or "personal_info").`;
}

const OUTPUT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      reply: { type: "string" },
      flag: { type: "string", enum: ["none", "worry", "personal_info"] },
    },
    required: ["reply", "flag"],
    additionalProperties: false,
  },
};

const FALLBACK_OK = /^claude-(opus-5|sonnet-5-5|fable-5)/.test(MODEL);
const anthropic = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") });
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  if (!ORIGIN) return new Response(JSON.stringify({ error: "not_configured" }), { status: 500, headers: { "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!env("ANTHROPIC_API_KEY")) return json({ error: "not_configured" }, 503);

  // من المستخدم؟
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: who, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !who?.user) return json({ error: "auth" }, 401);
  const parentId = who.user.id;

  let body: { child_id?: string; text?: string; lang?: string };
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const text = String(body.text ?? "").trim();
  const childId = String(body.child_id ?? "");
  const lang = body.lang === "ku" || body.lang === "en" ? body.lang : "ar";
  if (!text || text.length > MAX_IN || !/^[0-9a-f-]{36}$/i.test(childId)) return json({ error: "bad_request" }, 400);

  // الطفل لهذه العائلة، ورفيق مشغّل له
  const { data: child } = await admin.from("children")
    .select("id,nick,age_band,gender,rafiq_on").eq("id", childId).eq("parent_id", parentId).maybeSingle();
  if (!child) return json({ error: "not_found" }, 404);
  if (!child.rafiq_on) return json({ error: "off" }, 403);

  // فلتر السلامة الحتمي: قبل الحد اليومي (طفل بخطر لا يجب أن يصطدم بحد الرسائل) وقبل النموذج
  const hit = classify(text);
  if (hit) {
    const reply = safeReply(hit, lang as Lang, child.gender);
    const flag = flagFor(hit);
    const since = new Date(Date.now() - 864e5).toISOString();
    const { count } = await admin.from("rafiq_messages").select("id", { count: "exact", head: true })
      .eq("child_id", childId).eq("role", "child").neq("flag", "none").gte("created_at", since);
    // رسالة الطفل المقلقة تُحفظ دائماً (حتى يراها الأهل)؛ السقف (50 في اليوم) على صفوف ردود رفيق الثابتة فقط
    const rows: { child_id: string; parent_id: string; role: string; body: string; flag?: string }[] = [
      { child_id: childId, parent_id: parentId, role: "child", body: text, flag },
    ];
    if ((count ?? 0) < 50) rows.push({ child_id: childId, parent_id: parentId, role: "rafiq", body: reply });
    await admin.from("rafiq_messages").insert(rows);
    return json({ reply, flag, left: null });
  }

  // الحد اليومي
  const { data: left, error: takeErr } = await admin.rpc("rafiq_take", {
    p_child: childId, p_parent: parentId, p_child_max: CHILD_MAX, p_family_max: FAMILY_MAX, p_global_max: GLOBAL_MAX,
  });
  if (takeErr) return json({ error: "server" }, 500);
  if (left < 0) return json({ error: left === -1 ? "limit_child" : left === -2 ? "limit_family" : "limit_global" }, 429);

  // تنظيف المحادثات القديمة، ثم آخر الرسائل
  const cutoff = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
  await admin.from("rafiq_messages").delete().eq("child_id", childId).lt("created_at", cutoff);
  const { data: past } = await admin.from("rafiq_messages")
    .select("role,body,created_at").eq("child_id", childId).order("id", { ascending: false }).limit(30);

  // أول رسالة اليوم (بتوقيت بغداد)؟ وكم رسالة للطفل في الجلسة الحالية؟
  const day = (t: number) => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
  const firstToday = !(past ?? []).some((m) => day(Date.parse(m.created_at)) === day(Date.now()));
  let sessionN = 0, prevT = Date.now();
  for (const m of past ?? []) { // الأحدث أولاً
    const t = Date.parse(m.created_at);
    if (prevT - t > SESSION_GAP_MS) break;
    if (m.role === "child") sessionN++;
    prevT = t;
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of (past ?? []).slice(0, HISTORY).reverse()) {
    const role = m.role === "child" ? "user" : "assistant";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += "\n" + m.body;
    else if (messages.length || role === "user") messages.push({ role, content: m.body });
  }
  if (messages.length && messages[messages.length - 1].role === "user") messages.pop();
  messages.push({ role: "user", content: text });

  let reply = "", flag = "none";
  try {
    const res = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      system: systemPrompt(child.nick, child.age_band, child.gender, lang, firstToday),
      messages,
      output_config: { effort: "low", format: OUTPUT },
      ...(FALLBACK_OK ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    if (res.stop_reason === "refusal") {
      reply = "هذا سؤال ما أقدر أساعد فيه. خلّينا نرجع للدراسة أو لسؤال ثاني 🌱";
    } else {
      const raw = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const out = JSON.parse(raw);
      reply = String(out.reply ?? "").trim();
      flag = ["none", "worry", "personal_info"].includes(out.flag) ? out.flag : "none";
    }
    if (!reply) throw new Error("empty");
    if (outputLeaks(reply)) { // رد النموذج فيه رقم هاتف أو بريد أو حساب: لا يصل للطفل
      console.error("rafiq: output PII blocked");
      reply = leakReply(lang as Lang, child.gender);
    }
    if (BREAK_AFTER > 0 && (sessionN + 1) % BREAK_AFTER === 0) reply += "\n\n" + breakNote(lang as Lang, child.gender);
  } catch (e) {
    console.error("rafiq", e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : String(e));
    await admin.rpc("rafiq_refund", { p_child: childId });
    return json({ error: e instanceof Anthropic.RateLimitError ? "busy" : "server" }, 502);
  }

  await admin.from("rafiq_messages").insert([
    { child_id: childId, parent_id: parentId, role: "child", body: text, flag },
    { child_id: childId, parent_id: parentId, role: "rafiq", body: reply.slice(0, 4000) },
  ]);
  return json({ reply, flag, left });
});
