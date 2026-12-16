// Comment keywords that belong to a DM tool, not to this bot (16 Dec 2026, the 20K reel).
// The owner's reel asks viewers to comment "clinical" so the DM engine sends them a link.
// This bot cannot send DMs (Standard Access), and a second public reply from it would be noise.
// So a comment that is ONLY the keyword is skipped here and left to the DM engine. That covers any case,
// emoji or punctuation around it, the Arabic spellings, one-typo Latin spellings (clincal), and the keyword
// plus a few filler words ("ابعتلي clinical لو سمحت", "send me the link clinical please").
// A sentence that merely mentions the word ("the clinical presentation is classic") is still a normal comment.
// The same rules run in dm-webhook/supabase/functions/ig-dm-webhook/campaigns.ts (keywordMatches, "bare").
// Both run dm-webhook/test/keyword-cases.json. Change one, change both.
// BOT_DM_KEYWORDS (comma separated) replaces the default list; an empty value turns the skip off.

const DEFAULT_KEYWORDS = "clinical,clinicals,كلينيكال,كلينكال,كلينيكل,كلينكل,كلنيكال,كلنكال";

// Filler words a short keyword comment may hold (owner list, 16 Dec 2026).
const FILLER_WORDS = ["عايز", "عاوز", "ابعت", "ابعتلي", "ابعتهولي", "ممكن", "اللينك", "لينك", "link", "please", "pls", "plz", "send", "me", "the", "تم", "done"];
const FILLER_PHRASES = ["لو سمحت"];
const MAX_FILLER_TOKENS = 8;
const MIN_TYPO_LENGTH = 6;

function keywordList(): string[] {
  const raw = process.env.BOT_DM_KEYWORDS ?? DEFAULT_KEYWORDS;
  return raw
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

// Letters and digits only (Latin lowercased), so "Clinical!!", "clinical 🔥", and "#clinical" all reduce to "clinical".
function bare(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

// Arabic for word compare: no marks or tatweel, one alef, one ya.
function foldAr(t: string): string {
  return t
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي");
}
const FILLERS = new Set(FILLER_WORDS.map(foldAr));

function tokens(text: string): string[] {
  return foldAr(text)
    .replace(/\p{M}+/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// One insert, one delete, or one substitution apart (never equal).
function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.slice(i) === l.slice(i + 1);
}

const isLatinWord = (t: string) => /^[a-z]+$/.test(t);

function tokenIsKeyword(token: string, keyword: string): boolean {
  const k = foldAr(bare(keyword));
  if (!k) return false;
  if (token === k) return true;
  return isLatinWord(k) && k.length >= MIN_TYPO_LENGTH && isLatinWord(token) && oneEditApart(token, k);
}

function matches(text: string, keyword: string): boolean {
  const b = bare(text);
  if (!b) return false;
  if (b === bare(keyword)) return true;
  if (tokens(keyword).length !== 1) return false;
  let t = tokens(text).join(" ");
  for (const ph of FILLER_PHRASES) t = ` ${t} `.split(` ${tokens(ph).join(" ")} `).join(" ").trim();
  const parts = t.split(" ").filter(Boolean);
  if (!parts.length || parts.length > MAX_FILLER_TOKENS) return false;
  return parts.some((p) => tokenIsKeyword(p, keyword)) && parts.every((p) => tokenIsKeyword(p, keyword) || FILLERS.has(p));
}

/** The campaign keyword the comment is (the engine matches the forwarded keyword by its bare form), or null. */
export function dmKeywordIn(text: string): string | null {
  for (const k of keywordList()) if (matches(text, k)) return k;
  return null;
}
