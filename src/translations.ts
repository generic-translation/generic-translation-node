import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getState, needsTranslation, resolveLocale, type GenericTranslationErrorInfo, type State, type TranslationMap } from "./state";

const EMPTY: TranslationMap = Object.freeze({}) as TranslationMap;

function sanitize(input: unknown): TranslationMap {
  const out: TranslationMap = {};
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === "string") out[key] = value;
    }
  }
  return out;
}

async function readDir(dir: string, locale: string): Promise<TranslationMap | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(dir, `${locale}.json`), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(raw) as TranslationMap;
}

/**
 * Try each configured source in priority order (loader > dir > CDN). A source that
 * throws, or has nothing for this locale, falls through to the next one.
 */
async function fetchLocale(s: State, locale: string): Promise<{ map: TranslationMap; ok: boolean }> {
  const { loadTranslations, translationsDir, projectId, onError } = s.config;
  const sources: Array<[NonNullable<GenericTranslationErrorInfo["source"]>, () => Promise<unknown>]> = [];
  if (loadTranslations) sources.push(["loader", () => loadTranslations(locale)]);
  if (translationsDir) sources.push(["dir", () => readDir(translationsDir, locale)]);
  if (projectId) sources.push(["cdn", () => s.client.fetchCdn(locale)]);

  let failed = false;
  for (const [source, load] of sources) {
    try {
      const result = await load();
      if (result != null) return { map: sanitize(result), ok: true };
    } catch (error) {
      failed = true;
      try {
        onError(error, { phase: "load", locale, source });
      } catch {
        /* never let a reporting hook break a request */
      }
    }
  }
  return { map: {}, ok: !failed };
}

function expiry(s: State, ok: boolean): number {
  const ttl = s.config.cacheTtlMs;
  // After a failure retry sooner than the normal TTL, but never hammer the source.
  return Date.now() + (ok ? ttl : Math.min(Math.max(ttl, 1_000), 30_000));
}

/** @internal Load (or reuse) the translation map of an already-resolved locale. Never rejects. */
export function loadLocale(s: State, locale: string): Promise<TranslationMap> | TranslationMap {
  if (!needsTranslation(s, locale)) return EMPTY;

  const entry = s.cache.get(locale);
  if (entry) {
    if (Date.now() >= entry.expiresAt && !entry.refreshing) {
      // Stale-while-revalidate: serve what we have, refresh in the background.
      entry.refreshing = fetchLocale(s, locale)
        .then(({ map, ok }) => {
          if (ok) entry.map = map;
          entry.expiresAt = expiry(s, ok);
        })
        .catch(() => {
          entry.expiresAt = expiry(s, false);
        })
        .finally(() => {
          entry.refreshing = undefined;
        });
    }
    return entry.map;
  }

  let pending = s.inflight.get(locale);
  if (!pending) {
    pending = fetchLocale(s, locale)
      .catch(() => ({ map: {} as TranslationMap, ok: false }))
      .then(({ map, ok }) => {
        s.cache.set(locale, { map, expiresAt: expiry(s, ok) });
        return map;
      })
      .finally(() => {
        s.inflight.delete(locale);
      });
    s.inflight.set(locale, pending);
  }
  return pending;
}

/** @internal Translation for a hash from the loaded map, then from runtime translations. */
export function lookup(s: State, locale: string, hash: string): string | undefined {
  const map = s.cache.get(locale)?.map;
  if (map && Object.prototype.hasOwnProperty.call(map, hash)) return map[hash];
  return s.runtime.get(locale)?.get(hash);
}

/** The translation map (`hash -> ICU string`) for a locale, loading it if needed. */
export async function getTranslations(locale?: string): Promise<TranslationMap> {
  const s = getState();
  const resolved = resolveLocale(locale);
  const map = await loadLocale(s, resolved);
  const runtime = s.runtime.get(resolved);
  return runtime?.size ? { ...Object.fromEntries(runtime), ...map } : { ...map };
}

/** Warm the cache for the given locales (default: all configured locales). */
export async function preloadTranslations(locales?: string[]): Promise<void> {
  const s = getState();
  const list = locales ? locales.map((l) => resolveLocale(l)) : s.config.locales;
  await Promise.all([...new Set(list)].map((locale) => loadLocale(s, locale)));
}

/** Drop cached translations (loaded maps and runtime translations) for one locale or all. */
export function clearTranslationCache(locale?: string): void {
  const s = getState();
  if (locale === undefined) {
    s.cache.clear();
    s.runtime.clear();
    s.runtimeFailures.clear();
    return;
  }
  const resolved = resolveLocale(locale);
  s.cache.delete(resolved);
  s.runtime.delete(resolved);
  for (const key of s.runtimeFailures.keys()) {
    if (key.startsWith(`${resolved}\0`)) s.runtimeFailures.delete(key);
  }
}
