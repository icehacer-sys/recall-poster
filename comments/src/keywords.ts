// Comment keywords that belong to a DM tool, not to this bot (16 Dec 2026, the 20K reel).
// The owner's reel asks viewers to comment "clinical" so a Meta-approved DM tool sends them a link.
// This bot cannot send DMs (Standard Access), and a second public reply from it would be noise.
// So a comment that is ONLY the keyword (any case, with emoji or punctuation around it) is skipped here
// and left to the DM tool. A sentence that merely contains the word is still a normal comment.
// BOT_DM_KEYWORDS (comma separated) replaces the default list; an empty value turns the skip off.

const DEFAULT_KEYWORDS = "clinical,clinicals,كلينيكال,كلينكال";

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

export function dmKeywordIn(text: string): string | null {
  const b = bare(text);
  if (!b) return null;
  for (const k of keywordList()) if (bare(k) === b) return k;
  return null;
}
