import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import {
  DEFAULT_BASE_URL,
  DEFAULT_SOURCE_LOCALE,
  GenericTranslation,
  determineLocale,
  hashSourceSync,
  isValidLocale,
  requiresTranslation,
  standardizeLocale,
} from "@generic-translation/core";

/** `{ "<hash>": "<translated ICU string>" }` */
export type TranslationMap = Record<string, string>;

export type DictionaryLeaf = string | [string, { context?: string }?];
export interface Dictionary {
  [key: string]: DictionaryLeaf | Dictionary;
}

/**
 * How automatic runtime translation behaves for strings that have no translation yet.
 * - `"background"` (default): `t()` returns the source immediately and translates in the
 *   background; later calls get the translation.
 * - `"await"`: `getGenericTranslation()` / `getDictionary()` wait for every registered message
 *   (`msg()` + dictionary) to be translated before resolving.
 */
export type RuntimeMode = "await" | "background";

export interface GenericTranslationErrorInfo {
  phase: "load" | "runtime";
  locale: string;
  source?: "loader" | "dir" | "cdn";
}

export interface GenericTranslationNodeOptions {
  /** Locale your source strings are written in. Default `"en"`. */
  defaultLocale?: string;
  /** Locales you serve. The default locale is always included. */
  locales?: string[];
  /** Falls back to `GENERIC_TRANSLATION_PROJECT_ID`. */
  projectId?: string;
  /** Falls back to `GENERIC_TRANSLATION_API_KEY`. Only needed for runtime translation. */
  apiKey?: string;
  /** Falls back to `GENERIC_TRANSLATION_API_URL`, then the public Generic Translation API. */
  baseUrl?: string;
  /** Custom translation source. Highest priority. */
  loadTranslations?: (locale: string) => Promise<TranslationMap | null | undefined>;
  /** Directory holding `[locale].json` translation maps. Second priority. */
  translationsDir?: string;
  /** Nested dictionary object, or a path to a dictionary JSON file. */
  dictionary?: Dictionary | string;
  /** How long a loaded translation map is considered fresh. Default 60 000 ms. */
  cacheTtlMs?: number;
  /** Translate missing strings on demand through the Generic Translation API. */
  runtimeTranslation?: boolean | RuntimeMode | { mode?: RuntimeMode };
  /** Custom `fetch` (tests, proxies). */
  fetch?: typeof fetch;
  /** Called for load / runtime translation failures. Default: `console.warn`. */
  onError?: (error: unknown, info: GenericTranslationErrorInfo) => void;
}

export interface DictionaryEntry {
  id: string;
  source: string;
  context?: string;
  hash: string;
}

export interface ResolvedConfig {
  defaultLocale: string;
  locales: string[];
  projectId?: string;
  apiKey?: string;
  baseUrl: string;
  loadTranslations?: GenericTranslationNodeOptions["loadTranslations"];
  translationsDir?: string;
  cacheTtlMs: number;
  runtime: false | RuntimeMode;
  onError: (error: unknown, info: GenericTranslationErrorInfo) => void;
}

export interface CacheEntry {
  map: TranslationMap;
  expiresAt: number;
  refreshing?: Promise<void>;
}

export interface State {
  config: ResolvedConfig;
  client: GenericTranslation;
  /** Loaded translation maps, per locale. */
  cache: Map<string, CacheEntry>;
  /** First loads in flight, per locale. */
  inflight: Map<string, Promise<TranslationMap>>;
  /** Runtime-translated strings, per locale then hash. */
  runtime: Map<string, Map<string, string>>;
  /** Runtime translations in flight, keyed by `locale\0hash`. */
  runtimeInflight: Map<string, Promise<string | undefined>>;
  /** Timestamp of the last failed runtime translation, keyed by `locale\0hash`. */
  runtimeFailures: Map<string, number>;
  dictionary: Map<string, DictionaryEntry>;
}

export const DEFAULT_CACHE_TTL_MS = 60_000;

export const localeStorage = new AsyncLocalStorage<{ locale: string }>();

let state: State | undefined;

function cleanLocale(locale: unknown): string | undefined {
  if (typeof locale !== "string" || !locale.trim()) return undefined;
  try {
    const trimmed = locale.trim();
    if (isValidLocale(trimmed)) return standardizeLocale(trimmed);
    const std = standardizeLocale(trimmed);
    return isValidLocale(std) ? std : undefined;
  } catch {
    return undefined;
  }
}

function env(name: string): string | undefined {
  const value = typeof process !== "undefined" ? process.env?.[name] : undefined;
  return value ? value : undefined;
}

function flattenDictionary(node: Dictionary, prefix: string, out: Map<string, DictionaryEntry>): void {
  for (const [key, value] of Object.entries(node)) {
    const id = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.set(id, { id, source: value, hash: hashSourceSync({ source: value }) });
    } else if (Array.isArray(value)) {
      const [source, meta] = value;
      if (typeof source !== "string") continue;
      const context = meta && typeof meta.context === "string" && meta.context ? meta.context : undefined;
      out.set(id, { id, source, context, hash: hashSourceSync({ source, context }) });
    } else if (value && typeof value === "object") {
      flattenDictionary(value, id, out);
    }
  }
}

function createState(options: GenericTranslationNodeOptions): State {
  const defaultLocale = cleanLocale(options.defaultLocale) ?? DEFAULT_SOURCE_LOCALE;
  if (options.defaultLocale && !cleanLocale(options.defaultLocale)) {
    throw new Error(`[generic-translation] Invalid defaultLocale: "${options.defaultLocale}"`);
  }
  const locales = [defaultLocale];
  for (const raw of options.locales ?? []) {
    const locale = cleanLocale(raw);
    if (!locale) throw new Error(`[generic-translation] Invalid locale in "locales": "${raw}"`);
    if (!locales.includes(locale)) locales.push(locale);
  }

  const rt = options.runtimeTranslation;
  const runtime: false | RuntimeMode = !rt
    ? false
    : rt === true
      ? "background"
      : typeof rt === "string"
        ? rt
        : (rt.mode ?? "background");

  const projectId = options.projectId ?? env("GENERIC_TRANSLATION_PROJECT_ID");
  const apiKey = options.apiKey ?? env("GENERIC_TRANSLATION_API_KEY");
  const baseUrl = (options.baseUrl ?? env("GENERIC_TRANSLATION_API_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");

  const dictionary = new Map<string, DictionaryEntry>();
  if (options.dictionary) {
    const tree: Dictionary =
      typeof options.dictionary === "string"
        ? (JSON.parse(readFileSync(options.dictionary, "utf8")) as Dictionary)
        : options.dictionary;
    flattenDictionary(tree, "", dictionary);
  }

  const ttl = options.cacheTtlMs;
  return {
    config: {
      defaultLocale,
      locales,
      projectId,
      apiKey,
      baseUrl,
      loadTranslations: options.loadTranslations,
      translationsDir: options.translationsDir,
      cacheTtlMs: typeof ttl === "number" && ttl >= 0 ? ttl : DEFAULT_CACHE_TTL_MS,
      runtime,
      onError:
        options.onError ??
        ((error, info) => {
          const what = info.phase === "load" ? "load translations" : "translate at runtime";
          console.warn(`[generic-translation] Failed to ${what} for "${info.locale}":`, error);
        }),
    },
    client: new GenericTranslation({
      projectId,
      apiKey,
      baseUrl,
      sourceLocale: defaultLocale,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    cache: new Map(),
    inflight: new Map(),
    runtime: new Map(),
    runtimeInflight: new Map(),
    runtimeFailures: new Map(),
    dictionary,
  };
}

/**
 * Configure Generic Translation. Call once at startup, before handling requests.
 * Calling it again replaces the configuration and drops every cache.
 */
export function initializeGenericTranslation(options: GenericTranslationNodeOptions = {}): void {
  state = createState(options);
}

/** Drop configuration and caches (mainly for tests). Messages registered with `msg()` are kept. */
export function resetGenericTranslation(): void {
  state = undefined;
}

/** Current state; lazily initialised from environment variables when `initializeGenericTranslation` was never called. */
export function getState(): State {
  if (!state) state = createState({});
  return state;
}

/** The underlying `@generic-translation/core` API client, configured from `initializeGenericTranslation`. */
export function getClient(): GenericTranslation {
  return getState().client;
}

export function getDefaultLocale(): string {
  return getState().config.defaultLocale;
}

/** Supported locales, default locale first. */
export function getLocales(): string[] {
  return [...getState().config.locales];
}

/** Best supported locale for a single requested tag, or `undefined` when nothing matches. */
export function matchLocale(requested: string | string[] | undefined | null): string | undefined {
  if (requested == null) return undefined;
  const list = (Array.isArray(requested) ? requested : [requested])
    .map(cleanLocale)
    .filter((l): l is string => !!l);
  if (!list.length) return undefined;
  try {
    return determineLocale(list, getState().config.locales) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Resolve an optional locale argument: explicit (matched against supported) > current > default. */
export function resolveLocale(locale?: string): string {
  if (locale === undefined) return getLocale();
  return matchLocale(locale) ?? getState().config.defaultLocale;
}

/** Locale bound to the current async context by `withLocale` / a middleware, else the default locale. */
export function getLocale(): string {
  return localeStorage.getStore()?.locale ?? getState().config.defaultLocale;
}

/**
 * Run `fn` with `locale` bound to the async context. Everything called inside
 * (including after `await`) sees it through `getLocale()`, `getGenericTranslation()`, `formatNum()`, ...
 * Unsupported locales fall back to the closest supported one, then the default locale.
 */
export function withLocale<T>(locale: string, fn: () => T): T {
  return localeStorage.run({ locale: resolveLocale(locale) }, fn);
}

export function needsTranslation(s: State, locale: string): boolean {
  try {
    return requiresTranslation(s.config.defaultLocale, locale);
  } catch {
    return locale !== s.config.defaultLocale;
  }
}
