import { formatMessage, hashSourceSync } from "@generic-translation/core";
import { getMessages, isRegisteredMessage, type RegisteredMessage } from "./messages";
import { translateBatch, translateOne, type RuntimeRequest } from "./runtime";
import { getState, needsTranslation, resolveLocale, type State } from "./state";
import { loadLocale, lookup } from "./translations";

/** Interpolation values, plus `$context` / `$id` metadata. */
export type TranslateValues = Record<string, unknown> & { $context?: string; $id?: string };

export interface TFunction {
  /** Translate and format an ICU message synchronously. Falls back to the source text. */
  (message: string | RegisteredMessage, values?: TranslateValues): string;
  /**
   * Like `t()`, but when runtime translation is enabled and the string is missing,
   * waits for the on-demand translation instead of returning the source.
   */
  resolve(message: string | RegisteredMessage, values?: TranslateValues): Promise<string>;
  /** Locale this function translates into. */
  readonly locale: string;
}

export interface DFunction {
  /** Translate and format the dictionary entry at dot path `id`. Unknown ids return the id. */
  (id: string, values?: Record<string, unknown>): string;
  /** Like `d()`, but waits for on-demand translation when runtime translation is enabled. */
  resolve(id: string, values?: Record<string, unknown>): Promise<string>;
  /** Whether the dictionary has an entry at `id`. */
  has(id: string): boolean;
  readonly locale: string;
}

const HASH_CACHE_LIMIT = 20_000;
const hashCache = new Map<string, string>();

function hashOf(source: string, context: string | undefined): string {
  const k = context ? `${context}\0${source}` : source;
  let hash = hashCache.get(k);
  if (hash === undefined) {
    hash = hashSourceSync({ source, context });
    if (hashCache.size >= HASH_CACHE_LIMIT) hashCache.clear();
    hashCache.set(k, hash);
  }
  return hash;
}

function prepare(
  message: string | RegisteredMessage,
  values: TranslateValues | undefined,
): { req: RuntimeRequest; values: Record<string, unknown> | undefined } {
  let rest: Record<string, unknown> | undefined = values;
  let context: string | undefined;
  let id: string | undefined;
  if (values && ("$context" in values || "$id" in values)) {
    const { $context, $id, ...others } = values;
    rest = others;
    if (typeof $context === "string" && $context) context = $context;
    if (typeof $id === "string" && $id) id = $id;
  }
  if (isRegisteredMessage(message)) {
    if (context === undefined || context === message.context) {
      return {
        req: { source: message.source, context: message.context, id: id ?? message.id, hash: message.hash },
        values: rest,
      };
    }
    return {
      req: { source: message.source, context, id: id ?? message.id, hash: hashOf(message.source, context) },
      values: rest,
    };
  }
  const source = String(message);
  return { req: { source, context, id, hash: hashOf(source, context) }, values: rest };
}

function render(
  s: State,
  locale: string,
  source: string,
  translated: string | undefined,
  values: Record<string, unknown> | undefined,
): string {
  const defaultLocale = s.config.defaultLocale;
  if (translated !== undefined) {
    try {
      return formatMessage(translated, values, { locales: [locale, defaultLocale] });
    } catch {
      /* broken translation: fall back to the source */
    }
  }
  try {
    // Untranslated text is in the default locale, so use its plural rules.
    const locales = translated === undefined ? [defaultLocale] : [locale, defaultLocale];
    return formatMessage(source, values, { locales });
  } catch {
    return source;
  }
}

function translateSync(s: State, locale: string, req: RuntimeRequest, values: Record<string, unknown> | undefined) {
  if (!needsTranslation(s, locale)) return render(s, locale, req.source, req.source, values);
  const translated = lookup(s, locale, req.hash);
  if (translated === undefined && s.config.runtime && req.source) {
    void translateOne(s, locale, req); // background; never rejects
  }
  return render(s, locale, req.source, translated, values);
}

async function translateAsync(
  s: State,
  locale: string,
  req: RuntimeRequest,
  values: Record<string, unknown> | undefined,
): Promise<string> {
  if (!needsTranslation(s, locale)) return render(s, locale, req.source, req.source, values);
  await loadLocale(s, locale);
  let translated = lookup(s, locale, req.hash);
  if (translated === undefined && s.config.runtime && req.source) {
    translated = await translateOne(s, locale, req);
  }
  return render(s, locale, req.source, translated, values);
}

/** Load translations and, in `"await"` mode, translate every registered message that is missing. */
async function prepareLocale(s: State, locale: string): Promise<void> {
  if (!needsTranslation(s, locale)) return;
  await loadLocale(s, locale);
  if (s.config.runtime !== "await") return;
  const missing: RuntimeRequest[] = [];
  for (const m of getMessages()) {
    if (lookup(s, locale, m.hash) === undefined) missing.push(m);
  }
  for (const entry of s.dictionary.values()) {
    if (lookup(s, locale, entry.hash) === undefined) missing.push(entry);
  }
  if (missing.length) await translateBatch(s, locale, missing);
}

/**
 * Get a translate function for `locale` (default: the current request locale).
 *
 *     const t = await getGenericTranslation();
 *     t("Hello {name}", { name: "Ada" });
 *     t("Save", { $context: "button label" });
 */
export async function getGenericTranslation(locale?: string): Promise<TFunction> {
  const s = getState();
  const resolved = resolveLocale(locale);
  await prepareLocale(s, resolved);

  const t = ((message, values) => {
    const p = prepare(message, values);
    return translateSync(s, resolved, p.req, p.values);
  }) as TFunction;
  (t as { resolve: TFunction["resolve"] }).resolve = (message, values) => {
    const p = prepare(message, values);
    return translateAsync(s, resolved, p.req, p.values);
  };
  Object.defineProperty(t, "locale", { value: resolved, enumerable: true });
  return t;
}

/**
 * Get a dictionary lookup function for `locale` (default: the current request locale).
 * The dictionary comes from the `dictionary` option of `initializeGenericTranslation`.
 *
 *     const d = await getDictionary();
 *     d("nav.home");
 *     d("cart.items", { count: 3 });
 */
export async function getDictionary(locale?: string): Promise<DFunction> {
  const s = getState();
  const resolved = resolveLocale(locale);
  await prepareLocale(s, resolved);

  const d = ((id, values) => {
    const entry = s.dictionary.get(id);
    return entry ? translateSync(s, resolved, entry, values) : id;
  }) as DFunction;
  const extras = d as { resolve: DFunction["resolve"]; has: DFunction["has"] };
  extras.resolve = async (id, values) => {
    const entry = s.dictionary.get(id);
    return entry ? translateAsync(s, resolved, entry, values) : id;
  };
  extras.has = (id) => s.dictionary.has(id);
  Object.defineProperty(d, "locale", { value: resolved, enumerable: true });
  return d;
}

/** Flattened dictionary entries (`id`, `source`, `context`, `hash`), e.g. to submit for translation. */
export function getDictionaryEntries(): { id: string; source: string; context?: string; hash: string }[] {
  return [...getState().dictionary.values()].map((entry) => ({ ...entry }));
}
