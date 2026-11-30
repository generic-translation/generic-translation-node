import { parseAcceptLanguage } from "@generic-translation/core";
import { getDefaultLocale, localeStorage, matchLocale } from "./state";
import { getGenericTranslation, type TFunction } from "./translate";

export const LOCALE_COOKIE = "generic-translation-locale";
export const LOCALE_QUERY_PARAM = "locale";

/**
 * Anything request-shaped: Node `IncomingMessage`, Fetch `Request`, Express / Fastify
 * requests, or a plain `{ headers, url }` object.
 */
export interface RequestLike {
  headers?: unknown;
  url?: string;
  originalUrl?: string;
  query?: unknown;
  cookies?: unknown;
}

export interface RequestLocaleOptions {
  /** Cookie to read. Default `"generic-translation-locale"`. */
  cookieName?: string;
  /** Query parameter to read. Default `"locale"`. */
  queryParam?: string;
}

function header(req: RequestLike, name: string): string | undefined {
  const headers = req.headers as
    | { get?: (name: string) => string | null | undefined }
    | Record<string, string | string[] | undefined>
    | undefined;
  if (!headers || typeof headers !== "object") return undefined;
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get: (name: string) => string | null | undefined }).get(name) ?? undefined;
  }
  const bag = headers as Record<string, string | string[] | undefined>;
  const value = bag[name] ?? bag[name.toLowerCase()];
  if (Array.isArray(value)) return value.join(name === "cookie" ? "; " : ", ");
  return typeof value === "string" ? value : undefined;
}

function queryValue(req: RequestLike, param: string): string | undefined {
  const query = req.query;
  if (query && typeof query === "object") {
    const value = (query as Record<string, unknown>)[param];
    if (typeof value === "string") return value;
    if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  }
  const url = typeof req.originalUrl === "string" ? req.originalUrl : req.url;
  if (typeof url !== "string" || !url.includes("?")) return undefined;
  try {
    return new URL(url, "http://localhost").searchParams.get(param) ?? undefined;
  } catch {
    return undefined;
  }
}

function cookieValue(req: RequestLike, name: string): string | undefined {
  const cookies = req.cookies;
  if (cookies && typeof cookies === "object") {
    const value = (cookies as Record<string, unknown>)[name];
    if (typeof value === "string") return value;
  }
  const raw = header(req, "cookie");
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

/**
 * Negotiate the locale for a request. Priority: `?locale=` query parameter,
 * `generic-translation-locale` cookie, `Accept-Language` header, then the default locale.
 * Each candidate is matched against the configured locales.
 */
export function getRequestLocale(req: RequestLike, options: RequestLocaleOptions = {}): string {
  if (req && typeof req === "object") {
    const fromQuery = matchLocale(queryValue(req, options.queryParam ?? LOCALE_QUERY_PARAM));
    if (fromQuery) return fromQuery;

    const fromCookie = matchLocale(cookieValue(req, options.cookieName ?? LOCALE_COOKIE));
    if (fromCookie) return fromCookie;

    const accept = header(req, "accept-language");
    if (accept) {
      let requested: string[] = [];
      try {
        requested = parseAcceptLanguage(accept);
      } catch {
        /* malformed header */
      }
      const fromHeader = matchLocale(requested);
      if (fromHeader) return fromHeader;
    }
  }
  return getDefaultLocale();
}

/**
 * Framework-free helper: negotiate the locale of `req`, load its translations and run
 * `fn` with the locale bound to the async context.
 *
 *     http.createServer((req, res) =>
 *       withRequestLocale(req, (t, locale) => {
 *         res.setHeader("Content-Language", locale);
 *         res.end(t("Hello!"));
 *       }));
 */
export async function withRequestLocale<T>(
  req: RequestLike,
  fn: (t: TFunction, locale: string) => T | Promise<T>,
  options?: RequestLocaleOptions,
): Promise<T> {
  const locale = getRequestLocale(req, options);
  const t = await getGenericTranslation(locale);
  return localeStorage.run({ locale }, () => fn(t, locale));
}
