import { getRequestLocale, type RequestLike, type RequestLocaleOptions } from "./request";
import { localeStorage, matchLocale } from "./state";
import { getGenericTranslation, type TFunction } from "./translate";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface GenericTranslationMiddlewareOptions<Req = any> extends RequestLocaleOptions {
  /**
   * Override locale detection (e.g. from a user profile or URL prefix). Return
   * `undefined` to fall back to the built-in negotiation.
   */
  locale?: (req: Req) => string | undefined | null;
  /** Set the `Content-Language` response header. Default `true`. */
  contentLanguage?: boolean;
}

/** Properties the adapters add to the framework's request object. */
export interface GenericTranslationRequestExtensions {
  locale: string;
  t: TFunction;
}

function detect<Req>(req: Req, lookupReq: RequestLike, options: GenericTranslationMiddlewareOptions<Req>): string {
  if (options.locale) {
    const custom = matchLocale(options.locale(req));
    if (custom) return custom;
  }
  return getRequestLocale(lookupReq, options);
}

function appendVary(res: { getHeader?: (name: string) => unknown; setHeader: (name: string, value: any) => unknown }) {
  const current = res.getHeader?.("Vary");
  const existing = Array.isArray(current) ? current.join(", ") : typeof current === "string" ? current : "";
  if (existing === "*" || /(^|,\s*)accept-language(\s*,|$)/i.test(existing)) return;
  res.setHeader("Vary", existing ? `${existing}, Accept-Language` : "Accept-Language");
}

// ---------------------------------------------------------------------------------------
// Express / Connect / plain http
// ---------------------------------------------------------------------------------------

export interface ExpressLikeResponse {
  setHeader(name: string, value: any): unknown;
  getHeader?(name: string): unknown;
}

export type GenericTranslationExpressMiddleware = (
  req: any,
  res: ExpressLikeResponse,
  next: (error?: any) => void,
) => void;

/**
 * Express / Connect middleware. For every request it negotiates the locale, loads its
 * translations, binds the locale to the async context, sets `req.locale` and `req.t`,
 * and sends `Content-Language` (+ `Vary: Accept-Language`).
 *
 *     app.use(genericTranslationExpress());
 *     app.get("/", (req, res) => res.send(req.t("Hello {name}", { name: "Ada" })));
 */
export function genericTranslationExpress(options: GenericTranslationMiddlewareOptions = {}): GenericTranslationExpressMiddleware {
  return function genericTranslationMiddleware(req, res, next) {
    let locale: string;
    try {
      locale = detect(req, req, options);
    } catch (error) {
      next(error);
      return;
    }
    getGenericTranslation(locale).then((t) => {
      req.locale = locale;
      req.t = t;
      if (options.contentLanguage !== false) {
        res.setHeader("Content-Language", locale);
        appendVary(res);
      }
      localeStorage.run({ locale }, () => next());
    }, next);
  };
}

// ---------------------------------------------------------------------------------------
// Fastify
// ---------------------------------------------------------------------------------------

export interface FastifyLike {
  decorateRequest: (...args: any[]) => any;
  addHook: (...args: any[]) => any;
}

/**
 * Fastify plugin. Adds `request.locale` and `request.t`, sends `Content-Language`,
 * and binds the locale to the async context for handlers.
 *
 *     await app.register(genericTranslationFastify);
 *     app.get("/", (request) => request.t("Hello!"));
 *
 * The plugin is not encapsulated: it applies to the whole instance it is registered on.
 */
export const genericTranslationFastify: {
  (fastify: FastifyLike, options?: GenericTranslationMiddlewareOptions): Promise<void>;
} = Object.assign(
  async function genericTranslationFastify(fastify: FastifyLike, options: GenericTranslationMiddlewareOptions = {}): Promise<void> {
    fastify.decorateRequest("locale", "");
    fastify.decorateRequest("t", null);

    fastify.addHook("onRequest", async (request: any, reply: any) => {
      const locale = detect(request, request, options);
      request.locale = locale;
      request.t = await getGenericTranslation(locale);
      if (options.contentLanguage !== false) {
        reply.header("Content-Language", locale);
        const vary = reply.getHeader?.("Vary");
        if (!vary) reply.header("Vary", "Accept-Language");
      }
    });

    // Bind as late as possible: body parsing between onRequest and preHandler can drop
    // an async context that was entered earlier.
    for (const hook of ["preValidation", "preHandler"]) {
      fastify.addHook(hook, (request: any, _reply: any, done: () => void) => {
        if (localeStorage.getStore()?.locale === request.locale) done();
        else localeStorage.run({ locale: request.locale }, done);
      });
    }
  },
  {
    // Equivalent to wrapping with `fastify-plugin`, without depending on it.
    [Symbol.for("skip-override")]: true,
    [Symbol.for("fastify.display-name")]: "@generic-translation/node",
  },
);

// ---------------------------------------------------------------------------------------
// Hono
// ---------------------------------------------------------------------------------------

export interface HonoContextLike {
  req: { raw: Request };
  set: (...args: any[]) => any;
  header: (...args: any[]) => any;
}

/** Hono `Variables` set by `genericTranslationHono()`: `new Hono<{ Variables: GenericTranslationHonoVariables }>()`. */
export type GenericTranslationHonoVariables = GenericTranslationRequestExtensions;

/**
 * Hono middleware. Sets `c.get("locale")` and `c.get("t")`, sends `Content-Language`,
 * and binds the locale to the async context.
 *
 *     const app = new Hono<{ Variables: GenericTranslationHonoVariables }>();
 *     app.use(genericTranslationHono());
 *     app.get("/", (c) => c.text(c.get("t")("Hello!")));
 */
export function genericTranslationHono(
  options: GenericTranslationMiddlewareOptions = {},
): (c: HonoContextLike, next: () => Promise<void>) => Promise<void> {
  return async function genericTranslationMiddleware(c, next) {
    const locale = detect(c, c.req.raw, options);
    const t = await getGenericTranslation(locale);
    c.set("locale", locale);
    c.set("t", t);
    if (options.contentLanguage !== false) {
      c.header("Content-Language", locale);
      c.header("Vary", "Accept-Language", { append: true });
    }
    await localeStorage.run({ locale }, next);
  };
}
