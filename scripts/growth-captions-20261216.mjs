// 16 Dec 2026 growth sprint (owner: "use this data and update the content we have to make us reach 100k at the end of this month").
// Source: W:/Projects/recall-engine-instagram-growth/CALENDAR-2026-12-16-to-31.md and GROWTH-PLAYBOOK.md.
// The poll question is sent as the caption's first line (src/reels.ts), so it carries each day's twist hook. The old quiz
// opener stays on 22 and 29 Dec (playbook: 2 to 3 times a week). Send line -> the calendar's send trigger. Adds a follow
// line and #امتحانات_الطب. Hooks checked against each case's caption and script (55 and 64 reworded to match the reel).
// usage: node scripts/growth-captions-20261216.mjs [--write]
import { readFileSync, writeFileSync } from "node:fs";
const SRC = "W:/Recall Engine Review/reels-week1-20261023/READY-TO-SCHEDULE";
const QUIZ = { question: "عرفت تشخص حالة النهاردة؟ 🤔", options: ["عرفتها من أول ثانية 🔥", "عرفتها بعد الإجابة 😅", "أول مرة أشوفها 🤯"] };
const HOOK_OPTS = ["عارفها من أول ثانية 🔥", "محتاج أفكر شوية 🤔", "أول مرة أشوفها 🤯"];
const PLAN = {
  "50-just-a-stone": ["حصوة في الكلى ومعاها حرارة ورعشة. تعمل إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول الحصوة عادية 🩺"],
  "51-weak-legs-after-diarrhoea": ["إسهال من 10 أيام وبعدين رجله اتقلت. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول ده مجرد إسهال 🩺"],
  "52-fine-yesterday": ["كسر في الفخذ وبيستنى العملية. بعد يومين نفسه بقى سريع. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول أي نهجان بعد كسر يبقى جلطة 🩺"],
  "53-passed-the-check": ["لاعب كورة وقع في التمرين والنبض والضغط عاديين. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول لاعب وقع يبقى إرهاق 🫀"],
  "54-small-scratch-big-pain": ["خدش صغير في رجل مريض سكر والوجع أكبر من الخدش. تعمل إيه؟ 🤔", "ابعتها لصاحبك اللي هيشوف الاحمرار الصغير ويقول خدش عادي 🦵"],
  "55-added-painkiller": ["مسكن للضهر مع دوا اكتئاب. عرق وحرارة 39 ورجلها بتنتفض. عندها إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول المسكن ده مجرد مسكن 🩺"],
  "56-shivering-and-yellow": [null, "ابعتها لصاحبك اللي هيقول مغص مرارة عادي 🩺"],
  "57-the-blood-will-not-stop": ["ولدت من نص ساعة والدم مش واقف. تفتكر السبب إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول النزيف بعد الولادة طبيعي 🩸"],
  "58-a-curtain-over-his-eye": ["ومضات نور وظل بيكبر في عين واحدة ومفيش ألم. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول النقط السودا عادية 👁️"],
  "59-the-wrong-pressure-drug": ["ضغط 230 على 120 وبعد beta blocker الضغط زاد. تعمل إيه؟ 🤔", "ابعتها لصاحبك اللي هيديله beta blocker على طول 🫀"],
  "60-he-wont-step-on-his-leg": ["طفل 5 سنين مش بيدوس على رجله وقالوا التهاب بسيط. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول الطفل بيعرج شوية وهيروق 🦴"],
  "61-he-got-up-and-said-im-fine": ["خبطة في الراس وصحي وكمل كلامه. بعد ساعتين بقى ينعس. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول اللي بيتكلم يبقى كويس 🧠"],
  "62-they-all-said-virus": ["حرارة وعرق بالليل من أسبوعين وقالوا فيروس. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول الحرارة دي فيروس 🫀"],
  "63-the-chemo-is-working": [null, "ابعتها لصاحبك اللي هيقول ده الكيماوي ضرب قلبه 🫀"],
  "64-new-medicine-rash": ["دوا جديد من أسبوعين وحرارة 39 وفمه كله جروح. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول رشح دوا ونراقب 🩺"],
  "65-renal-colic-or-aorta": ["وجع في الجنب زي المغص الكلوي والضغط 92 على 60. عنده إيه؟ 🤔", "ابعتها لصاحبك اللي هيقول ده مغص كلوي 🩺"],
};
const FOLLOW = "تابعنا كل يوم حالة جديدة قبل الامتحان 🔔";
const write = process.argv.includes("--write");
for (const [slug, [hook, send]] of Object.entries(PLAN)) {
  const f = `reels/${slug}/reel.json`; const r = JSON.parse(readFileSync(f, "utf8"));
  const [top, ...rest] = r.caption.split("⚠️"); const tail = "⚠️" + rest.join("⚠️");
  const paras = top.trim().split("\n\n");
  const i = paras.findIndex((p) => p.startsWith("ابعتها لصاحبك"));
  if (i < 0) throw new Error(`${slug}: no send line`);
  if (!paras.includes(FOLLOW)) { paras[i] = send; paras.splice(i + 1, 0, FOLLOW); } else paras[i] = send;
  let t2 = tail.replace(/#طلبة_طب(?! #امتحانات_الطب)/, "#طلبة_طب #امتحانات_الطب");
  const caption = paras.join("\n\n") + "\n\n" + t2;
  const poll = { ...r.poll, ...(hook ? { question: hook, options: HOOK_OPTS } : QUIZ) };
  for (const s of [caption, poll.question, ...poll.options]) if (/\u2014|[\u064B-\u0652\u0670]/.test(s)) throw new Error(`${slug}: em dash or tashkeel`);
  if ([...(poll.question + "\n\n" + caption)].length > 2200) throw new Error(`${slug}: caption too long`);
  console.log(`--- ${slug} ${r.postAtCairo}\nPOLL: ${poll.question}\n${paras.slice(i).join("\n")}\n${t2.split("\n").pop()}`);
  if (write) {
    r.caption = caption; r.poll = poll;
    r.note = (r.note ? r.note + " " : "") + "16 Dec 2026 growth sprint: twist-hook poll question, sharper send line, follow line, exam hashtag (owner: use the growth data).";
    writeFileSync(f, JSON.stringify(r, null, 2) + "\n");
    writeFileSync(`${SRC}/${r.sourceFolder}/${r.captionFile}`, caption + "\n");
  }
}
