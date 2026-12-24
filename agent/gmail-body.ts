/**
 * Pull readable text out of a Gmail message payload.
 *
 * Input is untrusted third-party mail, so everything here is linear-time and
 * returns plain text only.
 */

/** The parts of Gmail's `Schema$MessagePart` this module reads. */
export type MailPart = {
  mimeType?: string | null;
  filename?: string | null;
  body?: { data?: string | null } | null;
  parts?: MailPart[] | null;
};

function findBody(part: MailPart | undefined, mimeType: string): string {
  if (!part) return "";
  // A filename means an attachment, not the message itself.
  if (part.mimeType === mimeType && part.body?.data && !part.filename) {
    return Buffer.from(part.body.data, "base64url").toString("utf8");
  }
  for (const child of part.parts ?? []) {
    const found = findBody(child, mimeType);
    if (found.trim()) return found;
  }
  return "";
}

/** Drop everything from `open` through `close`, or to the end if unclosed. */
function dropBlocks(html: string, open: string, close: string): string {
  const lower = html.toLowerCase();
  let result = "";
  let position = 0;
  while (true) {
    const start = lower.indexOf(open, position);
    if (start === -1) return result + html.slice(position);
    result += html.slice(position, start);
    const end = lower.indexOf(close, start + open.length);
    if (end === -1) return result;
    position = end + close.length;
  }
}

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  zwnj: "\u200c",
  zwj: "\u200d",
  shy: "\u00ad",
};

function decodeEntity(match: string, name: string): string {
  if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? match;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

/**
 * Newsletters pad their preview line with long runs of invisible characters,
 * which would use up the length limit. Only runs are collapsed: a single joiner
 * is meaningful in some scripts and in emoji.
 */
const INVISIBLE = "\\u00ad\\u034f\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff";
const BLANK_RUN = new RegExp(`[\\s${INVISIBLE}]{2,}|\\s`, "g");
const ONLY_BLANK = new RegExp(`^[\\s${INVISIBLE}]*$`);

function htmlToText(html: string): string {
  let text = dropBlocks(html, "<!--", "-->");
  text = dropBlocks(text, "<style", "</style>");
  text = dropBlocks(text, "<script", "</script>");
  return text
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^<>]*>/gi, "\n")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, decodeEntity);
}

/** Message text, preferring the plain-text part. Empty if there is none. */
export function extractEmailText(
  payload: MailPart | undefined,
  maxChars: number
): { text: string; truncated: boolean } {
  const raw =
    findBody(payload, "text/plain") || htmlToText(findBody(payload, "text/html"));
  const text = raw
    .split("\n")
    .map((line) => line.replace(BLANK_RUN, " ").trim())
    .filter((line) => !ONLY_BLANK.test(line))
    .join("\n");
  return text.length > maxChars
    ? { text: text.slice(0, maxChars), truncated: true }
    : { text, truncated: false };
}
