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

/**
 * Checked here because the library's own error quotes the whole value, and a
 * connection string pasted into the URL variable contains the password.
 */
function isRestUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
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
  if (!isRestUrl(credentials.url)) {
    throw new Error(
      "The Redis URL variable is not a REST URL. It must look like https://<name>.upstash.io, not a redis:// address or a redis-cli command."
    );
  }

  if (!clientPromise) {
    clientPromise = import("@upstash/redis").then(
      ({ Redis: RedisCtor }) => new RedisCtor(credentials)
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
