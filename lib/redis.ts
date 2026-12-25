import type { Redis } from "@upstash/redis";

/**
 * Upstash's own variable names win over the older `KV_*` ones that Vercel's
 * integration sets. They are read as pairs, so a URL is never combined with
 * another database's token.
 */
function redisCredentials(): { url: string; token: string } | null {
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  if (UPSTASH_REDIS_REST_URL && UPSTASH_REDIS_REST_TOKEN) {
    return { url: UPSTASH_REDIS_REST_URL, token: UPSTASH_REDIS_REST_TOKEN };
  }
  const { KV_REST_API_URL, KV_REST_API_TOKEN } = process.env;
  if (KV_REST_API_URL && KV_REST_API_TOKEN) {
    return { url: KV_REST_API_URL, token: KV_REST_API_TOKEN };
  }
  return null;
}

export function redisConfigured(): boolean {
  return redisCredentials() !== null;
}

/** One unbroken run of printable ASCII: no spaces, newlines or pasted extras. */
const SINGLE_VALUE = /^[\x21-\x7e]+$/;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * The bare origin of a REST URL, or null if the value is anything else. Checked
 * here because the library's own error quotes the whole value, and a connection
 * string or `.env` block pasted into the URL variable contains the password.
 */
function restOrigin(value: string): string | null {
  if (!SINGLE_VALUE.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const httpAllowed =
    process.env.NODE_ENV !== "production" || LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && httpAllowed)) {
    return null;
  }
  const extras = url.username || url.password || url.search || url.hash;
  return extras || url.pathname !== "/" ? null : url.origin;
}

/**
 * What to log for an error that may come from Redis. The library appends the
 * full command to its message, and commands carry names, emails and settings.
 */
export function loggableError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const end = error.message.indexOf(", command was:");
  return end === -1 ? error : `${error.name}: ${error.message.slice(0, end)}`;
}

/**
 * Memoized so every store doesn't build a fresh client (and a fresh connection
 * pool) per call. Returns null when Redis isn't configured — callers fall back
 * to the local file store. Throws when it is configured wrongly: that is an
 * outage, not an empty store.
 */
let clientPromise: Promise<Redis> | null = null;

export async function getRedisClient(): Promise<Redis | null> {
  const credentials = redisCredentials();
  if (!credentials) return null;
  const url = restOrigin(credentials.url);
  if (!url) {
    throw new Error(
      "The Redis URL variable is not a REST URL. It must look like https://<name>.upstash.io, not a redis:// address or a redis-cli command."
    );
  }
  const token = credentials.token.trim();
  if (!SINGLE_VALUE.test(token)) {
    // Node's invalid-header error would quote the token.
    throw new Error(
      "The Redis token variable is not a REST token. It must hold only the token, with no spaces or extra lines."
    );
  }

  if (!clientPromise) {
    clientPromise = import("@upstash/redis").then(
      ({ Redis: RedisCtor }) => {
        try {
          return new RedisCtor({ url, token });
        } catch {
          throw new Error("The Redis client rejected its URL or token.");
        }
      }
    );
  }

  try {
    return await clientPromise;
  } catch (error) {
    // Don't cache a failed import — let the next call retry.
    clientPromise = null;
    throw error;
  }
}
