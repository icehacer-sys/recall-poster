// One guard for every secret read from the environment (IG_ACCESS_TOKEN, ANTHROPIC_API_KEY,
// OPENAI_API_KEY, YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN).
// On 30 Nov 2026 a GitHub secret saved with a leading BOM (U+FEFF) broke a reel publish: Node refused the
// Authorization header ("character at index 7 has a value of 65279"). A BOM or stray spaces at the ends are
// stripped. Anything non-printable that remains (control characters, zero-width characters, a BOM inside the
// value) is refused with an error that names the variable and the character code, never the value.
// This module imports nothing from the project, so config.ts and the YouTube client can both use it.

// C0/C1 controls, zero-width and other format characters (includes U+FEFF), and line/paragraph separators.
const NON_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Clean a raw secret value. Returns "" when it is empty after stripping. Throws (naming `name` only) on a bad character. */
export function cleanSecret(name: string, raw: string | undefined): string {
  // Leading BOM first, then every kind of edge whitespace (trim also removes a BOM, but be explicit).
  const v = (raw ?? "").replace(/^\uFEFF+/, "").trim();
  const bad = NON_PRINTABLE.exec(v);
  if (bad) {
    const code = "U+" + (bad[0].codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
    throw new Error(
      `Env var ${name} contains a non-printable character (${code}) at position ${bad.index}. ` +
        `Re-save the secret from plain text with no hidden characters. The value is not shown.`,
    );
  }
  return v;
}

/** Read and clean an env var. "" when unset or empty. Throws on a non-printable character. */
export function secretEnv(name: string): string {
  return cleanSecret(name, process.env[name]);
}
