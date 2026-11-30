import { hashSourceSync, type DataFormat } from "@generic-translation/core";
import { getState, needsTranslation, resolveLocale, type State } from "./state";
import { loadLocale, lookup } from "./translations";

export interface RuntimeRequest {
  source: string;
  context?: string;
  dataFormat?: DataFormat;
  id?: string;
  hash: string;
}

/** How long a failed runtime translation is remembered before it is retried. */
const FAILURE_RETRY_MS = 60_000;
/** API limit for one runtime translate call. */
const BATCH_SIZE = 50;

const key = (locale: string, hash: string) => `${locale}\0${hash}`;

function store(s: State, locale: string, hash: string, translation: string): void {
  let map = s.runtime.get(locale);
  if (!map) s.runtime.set(locale, (map = new Map()));
  map.set(hash, translation);
}

function fail(s: State, locale: string, hash: string, error: unknown): undefined {
  s.runtimeFailures.set(key(locale, hash), Date.now());
  try {
    s.config.onError(error, { phase: "runtime", locale });
  } catch {
    /* ignore */
  }
  return undefined;
}

function recentlyFailed(s: State, k: string): boolean {
  const at = s.runtimeFailures.get(k);
  if (at === undefined) return false;
  if (Date.now() - at < FAILURE_RETRY_MS) return true;
  s.runtimeFailures.delete(k);
  return false;
}

/** Without a project or key there is nothing to call; skip the network entirely. */
function canTranslate(s: State): boolean {
  return Boolean(s.config.apiKey || s.config.projectId);
}

function metadata(req: RuntimeRequest) {
  return {
    ...(req.context ? { context: req.context } : {}),
    ...(req.dataFormat ? { dataFormat: req.dataFormat } : {}),
    ...(req.id ? { id: req.id } : {}),
  };
}

/**
 * @internal Translate one string on demand. Deduped per locale+hash, cached forever
 * (until `clearTranslationCache`), never rejects: resolves `undefined` on failure.
 */
export function translateOne(s: State, locale: string, req: RuntimeRequest): Promise<string | undefined> {
  const existing = lookup(s, locale, req.hash);
  if (existing !== undefined) return Promise.resolve(existing);

  const k = key(locale, req.hash);
  const pending = s.runtimeInflight.get(k);
  if (pending) return pending;
  if (!canTranslate(s) || recentlyFailed(s, k)) return Promise.resolve(undefined);

  const promise = Promise.resolve()
    .then(() => s.client.translate(req.source, locale, metadata(req)))
    .then((result) => {
      if (result?.success && typeof result.translation === "string") {
        store(s, locale, req.hash, result.translation);
        return result.translation;
      }
      return fail(s, locale, req.hash, new Error(result?.error ?? "Translation failed"));
    })
    .catch((error) => fail(s, locale, req.hash, error))
    .finally(() => {
      s.runtimeInflight.delete(k);
    });
  s.runtimeInflight.set(k, promise);
  return promise;
}

/** @internal Translate many strings, batching new ones and joining ones already in flight. */
export async function translateBatch(s: State, locale: string, requests: RuntimeRequest[]): Promise<void> {
  if (!canTranslate(s)) return;
  const waits: Promise<unknown>[] = [];
  const fresh: RuntimeRequest[] = [];
  const seen = new Set<string>();

  for (const req of requests) {
    if (seen.has(req.hash)) continue;
    seen.add(req.hash);
    if (lookup(s, locale, req.hash) !== undefined) continue;
    const k = key(locale, req.hash);
    const pending = s.runtimeInflight.get(k);
    if (pending) waits.push(pending);
    else if (!recentlyFailed(s, k)) fresh.push(req);
  }

  for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
    const chunk = fresh.slice(i, i + BATCH_SIZE);
    const call = Promise.resolve()
      .then(() =>
        s.client.translateMany(
          chunk.map((req) => ({ source: req.source, ...metadata(req) })),
          locale,
        ),
      )
      .then((results) => {
        chunk.forEach((req, index) => {
          const result = results?.[index];
          if (result?.success && typeof result.translation === "string") store(s, locale, req.hash, result.translation);
          else fail(s, locale, req.hash, new Error(result?.error ?? "Translation failed"));
        });
      })
      .catch((error) => {
        for (const req of chunk) fail(s, locale, req.hash, error);
      });
    for (const req of chunk) {
      const k = key(locale, req.hash);
      const promise = call
        .then(() => s.runtime.get(locale)?.get(req.hash))
        .finally(() => {
          s.runtimeInflight.delete(k);
        });
      s.runtimeInflight.set(k, promise);
    }
    waits.push(call);
  }

  await Promise.all(waits);
}

export interface TxOptions {
  /** Target locale. Default: the current locale. */
  locale?: string;
  /** Disambiguating context for the translator. */
  context?: string;
  /** `"STRING"` (default) treats the text as opaque; `"ICU"` treats it as an ICU message. */
  dataFormat?: DataFormat;
  /** Optional stable id, shown in the dashboard. */
  id?: string;
}

/**
 * Translate arbitrary text at runtime through the Generic Translation API (needs `projectId` + `apiKey`).
 * Results are cached in memory and concurrent identical calls share one request.
 * Resolves to the original text if translation is unnecessary or fails.
 */
export async function tx(text: string, options: TxOptions = {}): Promise<string> {
  const s = getState();
  const locale = resolveLocale(options.locale);
  if (!text || !needsTranslation(s, locale)) return text;
  const dataFormat = options.dataFormat ?? "STRING";
  const context = options.context || undefined;
  const hash = hashSourceSync({ source: text, context, dataFormat });
  await loadLocale(s, locale);
  const translated = await translateOne(s, locale, { source: text, context, dataFormat, id: options.id, hash });
  return translated ?? text;
}
