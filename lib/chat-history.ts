import type { UIMessage } from "ai";
import { getToolNameFromPart, getToolParts, isWriteToolName } from "@/agent/action-descriptions";

/**
 * Local chat history.
 *
 * Conversations live in the browser only — no server round-trip and nothing
 * leaves the device — so the sidebar can offer past chats without adding a
 * persistence backend.
 *
 * Browsers can be shared, so chats are stored per account, and raw data read
 * from connected apps (emails, issues, channels) is never written to disk.
 */

export type StoredChat = {
  id: string;
  title: string;
  updatedAt: number;
  messages: UIMessage[];
};

const STORAGE_PREFIX = "anzen.chats.v2:";
/** Before v2, every account on the browser shared this key. */
const LEGACY_STORAGE_KEY = "anzen.chats.v1";
const UNSAVED_OUTPUT =
  "This result was not kept in the saved chat. Call the tool again if you need it.";
const MAX_CHATS = 50;

function isBrowser() {
  return typeof window !== "undefined";
}

export function newChatId(): string {
  if (isBrowser() && typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `chat-${Math.floor(performance.now() * 1000)}`;
}

/** First line of the first user message, trimmed to something sidebar-sized. */
export function deriveChatTitle(messages: UIMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  const text = firstUser ? messageText(firstUser) : "";
  const firstLine = text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
  if (!firstLine) return "New chat";
  return firstLine.length > 48 ? `${firstLine.slice(0, 47).trimEnd()}…` : firstLine;
}

export function messageText(message: UIMessage): string {
  return (message.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
}

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

/** Replace what read tools returned; write results are short confirmations. */
function withoutReadResults(message: UIMessage): UIMessage {
  const results = new Set<unknown>(
    getToolParts(message).filter(
      (part) =>
        part.state === "output-available" && !isWriteToolName(getToolNameFromPart(part))
    )
  );
  if (results.size === 0) return message;
  return {
    ...message,
    parts: message.parts.map((part) =>
      results.has(part) ? { ...part, output: UNSAVED_OUTPUT } : part
    ) as UIMessage["parts"],
  };
}

/**
 * Hand the old shared history to the first account that loads it, then delete
 * it. It never recorded an owner, so this is the last time it can be seen by
 * whoever signs in.
 */
function migrateLegacyChats(userId: string): void {
  const legacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
  if (legacy === null) return;
  const own = parseChats(window.localStorage.getItem(storageKey(userId)));
  const ownIds = new Set(own.map((chat) => chat.id));
  const chats = [...own, ...parseChats(legacy).filter((chat) => !ownIds.has(chat.id))].sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
  // Removed first: the stripped copy needs less room than the original did.
  window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  if (chats.length > 0) saveChats(userId, chats);
}

export function loadChats(userId: string): StoredChat[] {
  if (!isBrowser()) return [];
  try {
    migrateLegacyChats(userId);
    return parseChats(window.localStorage.getItem(storageKey(userId)));
  } catch {
    return [];
  }
}

function parseChats(raw: string | null): StoredChat[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as StoredChat[])
      .filter((chat) => chat && typeof chat.id === "string" && Array.isArray(chat.messages))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function saveChats(userId: string, chats: StoredChat[]): void {
  if (!isBrowser()) return;
  try {
    const safe = chats
      .slice(0, MAX_CHATS)
      .map((chat) => ({ ...chat, messages: chat.messages.map(withoutReadResults) }));
    window.localStorage.setItem(storageKey(userId), JSON.stringify(safe));
  } catch {
    // Quota or private-mode failures shouldn't break the session.
  }
}

/**
 * True when `stored` already holds this exact thread. Compares the last
 * message's content, not just its id: a reply keeps one id while it streams, so
 * an id check would mistake a half-finished answer for the finished one.
 */
export function isChatSaved(
  stored: StoredChat | undefined,
  messages: UIMessage[]
): boolean {
  return (
    stored !== undefined &&
    stored.messages.length === messages.length &&
    JSON.stringify(stored.messages.at(-1)) === JSON.stringify(messages.at(-1))
  );
}

export function removeChat(chats: StoredChat[], id: string): StoredChat[] {
  return chats.filter((chat) => chat.id !== id);
}

/** Insert or replace `chat`, keeping the list newest-first. */
export function upsertChat(chats: StoredChat[], chat: StoredChat): StoredChat[] {
  const rest = chats.filter((existing) => existing.id !== chat.id);
  return [chat, ...rest].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CHATS);
}
