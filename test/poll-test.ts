// Offline unit test of the reel poll rules (run by reels:test and by npm run poll:test). No network, dummy values only.
import { captionFor, graphemeLength, planPoll } from "../src/poll.js";

process.env.REELS_NO_MAIN = "1"; // importing src/reels.ts must not run its CLI
process.env.IG_ACCESS_TOKEN = "fake-test-token";
const reels = await import("../src/reels.js");
const { pollRoute, containerParams } = reels;

let bad = 0;
const check = (name: string, ok: boolean) => { console.log((ok ? "ok   " : "FAIL ") + name); if (!ok) bad++; };
const valid = (o: unknown, cap = "caption") => planPoll(o as never, cap)?.valid === true;
const invalid = (o: unknown, cap = "caption") => { const p = planPoll(o as never, cap); return !!p && !p.valid && p.warnings.length > 0; };
const base = { question: "Which one is it?", options: ["Option A", "Option B"], extended: false };

// ---- validation
check("no poll field means no plan at all", planPoll(undefined, "c") === null && planPoll(null, "c") === null);
check("2 options is valid", valid(base));
check("4 options is valid", valid({ ...base, options: ["a", "b", "c", "d"] }));
check("1 option is refused", invalid({ ...base, options: ["a"] }));
check("5 options is refused", invalid({ ...base, options: ["a", "b", "c", "d", "e"] }));
check("options that are not a list are refused", invalid({ ...base, options: "a,b" }));
check("an empty option is refused", invalid({ ...base, options: ["a", ""] }) && invalid({ ...base, options: ["a", "   "] }));
check("a non-text option is refused", invalid({ ...base, options: ["a", 3] }));
check("25 characters is valid, 26 is refused", valid({ ...base, options: ["x".repeat(25), "b"] }) && invalid({ ...base, options: ["x".repeat(26), "b"] }));
check("emoji count as one character (25 emoji is valid)", valid({ ...base, options: ["\u{1F600}".repeat(25), "b"] }) && graphemeLength("\u{1F600}") === 1);
check("a family emoji with joiners is one grapheme", graphemeLength("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}") === 1 && graphemeLength("e\u0301") === 1);
check("26 emoji is refused", invalid({ ...base, options: ["\u{1F600}".repeat(26), "b"] }));
check("Arabic options count by characters", valid({ ...base, options: ["\u0627".repeat(25), "b"] }) && invalid({ ...base, options: ["\u0627".repeat(26), "b"] }));
// Plain text can never reach 200 (4 x 25 characters plus the JSON keys is about 164). Quotes double when escaped, so they can.
check("four full-length plain options fit in 200", valid({ ...base, options: ["x".repeat(25), "y".repeat(25), "z".repeat(25), "w".repeat(25)] }));
check("serialized poll_attachment over 200 characters is refused (escaped quotes)", invalid({ ...base, options: ['"'.repeat(25), '"'.repeat(25), '"'.repeat(25), '"'.repeat(25)] }));
const att = planPoll({ ...base, options: ["a", "b", "c"] }, "c")?.attachment ?? "";
check("attachment is the option_a/b/c JSON (option_d absent for 3 options)", att === '{"option_a":"a","option_b":"b","option_c":"c"}');
check("attachment keeps Arabic text raw", (planPoll({ ...base, options: ["\u0646\u0639\u0645", "\u0644\u0627"] }, "c")?.attachment ?? "") === '{"option_a":"\u0646\u0639\u0645","option_b":"\u0644\u0627"}');
check("options are counted and sent trimmed", valid({ ...base, options: [" " + "x".repeat(25) + " ", "b"] }) && invalid({ ...base, options: ["x".repeat(26), "b"] }) && (planPoll({ ...base, options: ["  a ", " b"] }, "c")?.attachment ?? "") === '{"option_a":"a","option_b":"b"}' && planPoll({ ...base, options: [" a ", "b "] }, "c")?.options.join("|") === "a|b");
check("empty question is refused", invalid({ ...base, question: "" }) && invalid({ ...base, question: "   " }));
check("a missing question is refused", invalid({ options: ["a", "b"], extended: false }));
check("a two-line question is refused", invalid({ ...base, question: "line one\nline two" }) && invalid({ ...base, question: "a\rb" }));
check("tashkeel in the question is refused", invalid({ ...base, question: "\u0645\u064E\u0631\u062D\u0628\u0627" }) && invalid({ ...base, question: "x\u0670" }));
check("an em dash in the question is refused", invalid({ ...base, question: "A \u2014 B?" }));
check("extended must be a boolean when given", invalid({ ...base, extended: "yes" }) && valid({ ...base, extended: true }));
check("an object that is not a poll is refused without throwing", invalid("nope") && invalid(42) && invalid([]));
check("question plus caption over 2200 characters is refused", invalid(base, "c".repeat(2190)) && valid(base, "c".repeat(2150)));
check("every problem warns that the reel still posts", (planPoll({ ...base, options: ["a"] }, "c")?.warnings ?? []).every((w) => /posts without it/.test(w)));

// ---- caption
const plan = planPoll(base, "Line 1\n\n#tag")!;
check("caption with a poll is the question, a blank line, then the caption", captionFor("Line 1\n\n#tag", plan) === "Which one is it?\n\nLine 1\n\n#tag");
check("caption without a poll is unchanged", captionFor("Line 1\n\n#tag", null) === "Line 1\n\n#tag");
check("caption with an invalid poll is unchanged", captionFor("Line 1", planPoll({ ...base, options: ["a"] }, "Line 1")) === "Line 1");
check("the question is trimmed before it is the first line", captionFor("c", planPoll({ ...base, question: "  Q?  " }, "c")) === "Q?\n\nc");

// ---- route and container params
const reel = {
  slug: "t", sourceFolder: "t", video: "v.mp4", cover: "", captionFile: "c.txt", caption: "My caption\n\n#tag",
  postAt: new Date().toISOString(), shareToFeed: true, thumbOffsetMs: 0,
};
const withPoll = { ...reel, poll: base } as never;
const noPoll = reel as never;
const setFb = (token: string | undefined, id: string | undefined) => {
  if (token === undefined) delete process.env.IG_FB_ACCESS_TOKEN; else process.env.IG_FB_ACCESS_TOKEN = token;
  if (id === undefined) delete process.env.IG_FB_USER_ID; else process.env.IG_FB_USER_ID = id;
};
setFb("fake-fb-token", "123");
check("fb path with a valid poll and both env values", pollRoute(withPoll).useFb === true);
check("no poll: never the fb path, even with both env values", pollRoute(noPoll).useFb === false);
check("invalid poll: never the fb path", pollRoute({ ...reel, poll: { ...base, options: ["a"] } } as never).useFb === false);
setFb(undefined, "123");
check("token missing: instagram path", pollRoute(withPoll).useFb === false);
setFb("fake-fb-token", undefined);
check("user id missing: instagram path", pollRoute(withPoll).useFb === false);
setFb("fake-fb-token", "");
check("user id empty: instagram path", pollRoute(withPoll).useFb === false);
setFb("", "123");
check("token empty: instagram path", pollRoute(withPoll).useFb === false);
setFb("fake-fb-token", "123");
const p1 = containerParams(withPoll);
check("fb params carry the poll and the question-first caption", p1.poll_attachment === '{"option_a":"Option A","option_b":"Option B"}' && p1.caption === "Which one is it?\n\nMy caption\n\n#tag" && p1.is_poll_duration_extended === undefined);
check("extended polls send is_poll_duration_extended", containerParams({ ...reel, poll: { ...base, extended: true } } as never).is_poll_duration_extended === "true");
const p0 = containerParams(withPoll, false);
check("withPoll=false gives today's params exactly", p0.caption === reel.caption && !("poll_attachment" in p0) && !("is_poll_duration_extended" in p0));
check("a reel without a poll gives today's params exactly", JSON.stringify(containerParams(noPoll)) === JSON.stringify(containerParams(noPoll, false)) && !("poll_attachment" in containerParams(noPoll)) && containerParams(noPoll).caption === reel.caption);
setFb(undefined, undefined);
check("without fb env a poll reel gets today's params (no poll, plain caption)", JSON.stringify(containerParams(withPoll)) === JSON.stringify(p0));

console.log(bad ? `${bad} poll check(s) FAILED` : "poll unit checks passed");
process.exit(bad ? 1 : 0);
