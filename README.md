# @loqua/node

> **Not on npm yet.** The `@loqua/*` packages are built and verified for publishing but have not been published to the npm registry yet, so the `npm install` / `npx @loqua/cli` commands below will not work until they are. The command-line tool is the `@loqua/cli` package (the unscoped name `loqua` is taken on npm by an unrelated project); once installed it provides a `loqua` binary. Until release, clone [JacobFV/loqua](https://github.com/JacobFV/loqua) with `--recurse-submodules`, run `pnpm run bootstrap`, and link the packages (for example `pnpm add link:/path/to/loqua/packages/react`) or run the CLI with `node /path/to/loqua/packages/cli/dist/cli.js`.

Server-side internationalization for Node backends. Translate API responses, emails,
notifications and server-rendered HTML with [Loqua](https://loqua-web.jacobfv123.workers.dev) —
in Express, Fastify, Hono, or a plain `http` server.

- Request-scoped locale through `AsyncLocalStorage`: no `req` threading through your call stack.
- ICU MessageFormat (plurals, selects, numbers, dates, tags), keyed by content hash — the source
  string *is* the key.
- Translations from a custom loader, local JSON files, or the Loqua CDN, cached in memory with
  stale-while-revalidate.
- Optional on-demand translation of strings that have not been translated yet.
- ESM + CJS + types. One runtime dependency (`@loqua/core`, itself dependency-free). Node >= 20.

## Install

```sh
pnpm add @loqua/node
```

## Quick start (Express)

```ts
import express from "express";
import { initializeLoqua, loquaExpress, getLoqua, formatCurrency } from "@loqua/node";

initializeLoqua({
  defaultLocale: "en",
  locales: ["es", "fr", "ja"],
  projectId: process.env.LOQUA_PROJECT_ID, // published translations come from the Loqua CDN
});

const app = express();
app.use(loquaExpress());

app.get("/", (req, res) => {
  res.send(req.t("Hello {name}, you have {count, plural, one {# message} other {# messages}}.", {
    name: "Ada",
    count: 3,
  }));
});

// Anywhere deeper in the call stack — no request object needed:
async function orderSummary(total: number) {
  const t = await getLoqua();
  return t("Your total is {total}", { total: formatCurrency(total, "EUR") });
}

app.listen(3000);
```

```sh
curl -H "Accept-Language: es" localhost:3000/
curl "localhost:3000/?locale=fr"
```

A runnable version lives in [`examples/express`](./examples/express).

## Configuration

Call `initializeLoqua(options)` once at startup, before handling requests. Calling it again
replaces the configuration and drops all caches.

| Option | Type | Default | Description |
|---|---|---|---|
| `defaultLocale` | `string` | `"en"` | Locale your source strings are written in. |
| `locales` | `string[]` | `[]` | Locales you serve. The default locale is always included. |
| `projectId` | `string` | `LOQUA_PROJECT_ID` | Loqua project. Enables the CDN source. |
| `apiKey` | `string` | `LOQUA_API_KEY` | Project API key. Only needed for runtime translation (`translations:generate`). |
| `baseUrl` | `string` | `LOQUA_API_URL`, then the public API | API / CDN origin. |
| `loadTranslations` | `(locale) => Promise<Record<string, string>>` | — | Custom source. Highest priority. |
| `translationsDir` | `string` | — | Directory containing `[locale].json` maps. |
| `dictionary` | `object \| string` | — | Nested dictionary, or a path to its JSON file. |
| `cacheTtlMs` | `number` | `60000` | How long a loaded map stays fresh. `Infinity` never refreshes. |
| `runtimeTranslation` | `boolean \| "background" \| "await" \| { mode }` | `false` | Translate missing strings on demand. |
| `fetch` | `typeof fetch` | global `fetch` | Custom fetch (proxies, tests). |
| `onError` | `(error, info) => void` | `console.warn` | Load / runtime-translation failures. `info` is `{ phase, locale, source? }`. |

Keep `apiKey` on the server. Never expose it to a browser.

### Where translations come from

A translation map is a flat JSON object, `{ "<hash>": "<translated ICU string>" }`, the same
payload `@loqua/cli` writes and the CDN serves. For each locale the sources are tried in
priority order, and the first one that yields a map wins:

1. **`loadTranslations(locale)`** — your own function (database, S3, bundled import, ...).
2. **`translationsDir`** — reads `[dir]/[locale].json`.
3. **CDN** — `GET {baseUrl}/cdn/{projectId}/{locale}.json`, when `projectId` is set. No API key involved.

A source that throws, returns `null`/`undefined`, or has no file for the locale falls through to
the next one. If every source fails, `t()` returns source text and the load is retried shortly
(at most 30 s later) instead of waiting out the full TTL. Loading never throws into your request.

### Caching

- The first request for a locale loads its map; concurrent first requests share one load.
- Within `cacheTtlMs`, the cached map is used with no I/O.
- After the TTL, the **stale map is served immediately** and a single background refresh runs.
  Already-created `t` functions see the refreshed data.
- If a refresh fails, the stale map is kept and the refresh is retried later.
- Nothing is loaded for the default locale.

`preloadTranslations(locales?)` warms the cache at startup; `clearTranslationCache(locale?)`
drops it (for example from a webhook handler for `project.published`).

## Locale

### `withLocale(locale, fn)`

Runs `fn` with `locale` bound to the async context and returns its result. Everything called
inside — including after `await`, timers and I/O — sees that locale. Concurrent calls are isolated
from each other. The locale is matched against your configured locales (`fr-CA` → `fr`); if
nothing matches, the default locale is bound.

```ts
await withLocale(user.locale, async () => {
  const t = await getLoqua();
  await sendEmail(user.email, t("Your order has shipped"));
});
```

Useful for queue workers, cron jobs and anything else that has no HTTP request.

### `getLocale()`

The locale bound to the current context, or the default locale outside any context.
Also: `getLocales()` (supported locales, default first) and `getDefaultLocale()`.

### `getRequestLocale(req, options?)`

Negotiates the locale for a request, in this order:

1. `?locale=` query parameter
2. `loqua-locale` cookie
3. `Accept-Language` header (by quality)
4. the default locale

Each candidate is matched against the configured locales; unsupported or malformed values are
skipped. `req` can be a Node `IncomingMessage`, a Fetch `Request`, an Express or Fastify request
(parsed `req.query` / `req.cookies` are used when present), or any `{ headers, url }` object.
`options` is `{ queryParam?: string; cookieName?: string }`.

### `withRequestLocale(req, fn, options?)`

For servers without a middleware layer: negotiates the locale, loads its translations and runs
`fn(t, locale)` inside the locale context.

```ts
import { createServer } from "node:http";
import { withRequestLocale } from "@loqua/node";

createServer((req, res) =>
  withRequestLocale(req, (t, locale) => {
    res.setHeader("Content-Language", locale);
    res.end(t("Hello!"));
  }),
).listen(3000);
```

## Translating

### `getLoqua(locale?)` → `t`

Async: resolves once the locale's translations are loaded. `locale` defaults to the current one.

```ts
const t = await getLoqua();

t("Welcome back!");
t("Hello {name}", { name });
t("{count, plural, =0 {No results} one {# result} other {# results}}", { count });
t("Save", { $context: "button label" });          // disambiguate for the translator
t("Close", { $context: "verb", $id: "modal.close" }); // optional stable id
t("Read the <0>docs</0>", { 0: (chunks) => `<a href="/docs">${chunks}</a>` });
```

- The first argument is an ICU message in your default locale. Its hash (source + context) is the
  lookup key, so there are no key files to maintain.
- `$context` is part of the hash; `$id` is not. Neither is passed to the formatter.
- Tags are stripped to their inner text unless you pass a function for that tag.
- If a translation is missing or malformed, the source message is formatted instead. If the
  source itself is not valid ICU, it is returned as-is. `t()` never throws.
- `t.locale` is the locale it translates into.
- `t.resolve(message, values)` returns a promise; see [runtime translation](#runtime-translation).

**Extraction.** `npx @loqua/cli translate` (or `extract`) scans your Node sources for calls that
come from this package and registers their strings, so you do not have to maintain key files. It
recognises:

- `t("literal", values)` where `t` comes from `getLoqua()` imported from `@loqua/node`
  (`const t = await getLoqua()`), including the `$context` / `$id` values;
- `msg("literal", options)` imported from `@loqua/node`;
- entries in dictionary files.

The first argument must be a string literal (a template literal without `${}` is fine). A
variable, a concatenation or an interpolated template cannot be analysed statically, so it is
reported and skipped; such strings are not translated ahead of time and fall back to the source
text (or to [runtime translation](#runtime-translation) if you enable it). `tx()` is
runtime-only and is never extracted. Extraction follows imports from `@loqua/node` as written, so
`t` values that come from elsewhere (for example the `req.t` helper added by the middleware, or a
function you wrap around `t`) may not be detected; prefer `getLoqua()` and `msg()` where you
want strings picked up. Check the CLI's own README for the current list of supported patterns.

### `msg(message, options?)` and `getMessages()`

Declare messages at module scope, where there is no request yet:

```ts
import { msg, getLoqua } from "@loqua/node";

const SUBJECT = msg("Your invoice for {month}");
const CTA = msg("Pay now", { context: "email button", id: "invoice.cta" });

export async function invoiceEmail(month: string) {
  const t = await getLoqua();
  return { subject: t(SUBJECT, { month }), button: t(CTA) };
}
```

`msg()` returns a frozen descriptor `{ source, context?, id?, hash, dataFormat }` that `t()`
accepts in place of a string (its context travels with it). `getMessages()` returns everything
registered so far, de-duplicated by hash — handy for submitting strings for translation:

```ts
import { getMessages, getClient } from "@loqua/node";

await getClient().submitEntries({ entries: getMessages() });
```

### `getDictionary(locale?)` → `d`

For teams that prefer keyed strings. The dictionary is nested JSON whose leaves are either a
message or `[message, { context }]`; ids are dot paths.

```json
{
  "nav": { "home": "Home", "orders": "Orders" },
  "actions": { "save": ["Save", { "context": "button label" }] },
  "cart": { "items": "{count, plural, one {# item} other {# items}}" }
}
```

```ts
initializeLoqua({ defaultLocale: "en", locales: ["es"], dictionary: "./dictionary.json" });

const d = await getDictionary();
d("nav.home");
d("cart.items", { count: 2 });
d.has("nav.home"); // true
```

Entries are stored by hash like every other string, so the dictionary shares translations with
`t()` calls that use the same source text and context. An unknown id returns the id itself.
`getDictionaryEntries()` lists the flattened entries.

### Runtime translation

Runtime translation asks the Loqua API to translate a string the moment it is first needed. It
needs `projectId` and an `apiKey` with the `translations:generate` permission.

```ts
initializeLoqua({
  defaultLocale: "en",
  locales: ["es", "fr"],
  projectId: process.env.LOQUA_PROJECT_ID,
  apiKey: process.env.LOQUA_API_KEY,
  runtimeTranslation: true, // or "background" | "await"
});
```

Two modes decide what happens when `t()` meets a string with no translation:

| Mode | Behaviour |
|---|---|
| `"background"` (`true`) | `t()` returns the source text immediately and starts a translation in the background. Later calls return the translation. Requests are never slowed down. |
| `"await"` | `getLoqua()` / `getDictionary()` wait until every message registered with `msg()` and every dictionary entry is translated (batched, 50 per request). Inline `t("...")` literals still behave as in background mode. |

In either mode you can wait for a single string explicitly:

```ts
const t = await getLoqua();
const text = await t.resolve("A brand new string {n}", { n: 1 });
```

Guarantees:

- **Deduplicated** — concurrent requests for the same string and locale share one API call.
- **Cached** — a translated string is kept in memory until `clearTranslationCache()`.
- **Failure-tolerant** — on an API error the source text is used and that string is not retried
  for 60 seconds.
- Nothing is sent for the default locale or for strings that already have a translation.

#### `tx(text, options?)`

Translates arbitrary text — user-generated content, database rows — regardless of the
`runtimeTranslation` setting.

```ts
const review = await tx(row.reviewText, { context: "product review" });
const forSpanish = await tx("Fresh bread daily", { locale: "es" });
```

`options`: `locale` (default: current), `context`, `id`, and `dataFormat` — `"STRING"` by default,
meaning the text is opaque and braces or apostrophes need no escaping. Resolves to the original
text when no translation is needed or the call fails.

## Formatting

Thin wrappers over `Intl`, bound to the current locale (falling back to the default locale).
Pass `locales` in the options to override.

```ts
import { formatNum, formatCurrency, formatDateTime, formatRelativeTime, formatList } from "@loqua/node";

formatNum(1234567.891);                          // "1.234.567,891" in de
formatNum(0.42, { style: "percent" });
formatCurrency(1999.5, "EUR");
formatDateTime(new Date(), { dateStyle: "long" });
formatRelativeTime(-3, "day");                   // "3 days ago"
formatList(["Ada", "Grace", "Linus"]);           // "Ada, Grace, and Linus"
```

## Framework adapters

None of the adapters import their framework; they are structurally typed, so `@loqua/node` adds
no framework dependency. All accept the same options:

```ts
{
  locale?: (req) => string | undefined; // custom detection; undefined falls back to negotiation
  contentLanguage?: boolean;            // set Content-Language (+ Vary). Default true
  queryParam?: string;                  // default "locale"
  cookieName?: string;                  // default "loqua-locale"
}
```

### Express / Connect — `loquaExpress(options?)`

Sets `req.locale` and `req.t`, sends `Content-Language` and `Vary: Accept-Language`, and runs the
rest of the request inside the locale context.

```ts
app.use(loquaExpress());
app.get("/", (req, res) => res.send(req.t("Hello!")));
```

TypeScript users can declare the added properties once:

```ts
import type { LoquaRequestExtensions } from "@loqua/node";

declare global {
  namespace Express {
    interface Request extends LoquaRequestExtensions {}
  }
}
```

Resolve the locale from a signed-in user:

```ts
app.use(loquaExpress({ locale: (req) => req.user?.locale }));
```

### Fastify — `loquaFastify`

```ts
import Fastify from "fastify";
import { loquaFastify, type LoquaRequestExtensions } from "@loqua/node";

declare module "fastify" {
  interface FastifyRequest extends LoquaRequestExtensions {}
}

const app = Fastify();
await app.register(loquaFastify);
app.get("/", (request) => ({ message: request.t("Hello!") }));
```

`request.locale` and `request.t` are available from `onRequest` onwards; the async context
(`getLocale()`, `getLoqua()` without arguments, formatters) is bound from `preValidation`, so it
is in place for validation, `preHandler` hooks and handlers. The plugin applies to the whole
instance it is registered on.

### Hono — `loquaHono(options?)`

```ts
import { Hono } from "hono";
import { loquaHono, type LoquaHonoVariables } from "@loqua/node";

const app = new Hono<{ Variables: LoquaHonoVariables }>();
app.use(loquaHono());
app.get("/", (c) => c.text(c.get("t")("Hello!")));
```

The locale context relies on `AsyncLocalStorage`, so run Hono on Node, Bun, Deno, or Cloudflare
Workers with the `nodejs_compat` flag.

### Plain `http`

Use [`withRequestLocale`](#withrequestlocalereq-fn-options), or call the Express middleware
directly — it only needs `(req, res, next)`.

## Other exports

| Export | Purpose |
|---|---|
| `getTranslations(locale?)` | The merged `hash → translation` map for a locale (e.g. to hand to a client). |
| `preloadTranslations(locales?)` | Warm the cache. |
| `clearTranslationCache(locale?)` | Drop loaded and runtime translations. |
| `getClient()` | The configured `@loqua/core` `Loqua` API client. |
| `getDictionaryEntries()` | Flattened dictionary entries with hashes. |
| `clearMessages()`, `resetLoqua()` | Test helpers. |
| `LOCALE_COOKIE`, `LOCALE_QUERY_PARAM`, `DEFAULT_CACHE_TTL_MS` | Constants. |

Types: `LoquaNodeOptions`, `TFunction`, `DFunction`, `TranslateValues`, `RegisteredMessage`,
`MsgOptions`, `TxOptions`, `TranslationMap`, `Dictionary`, `RuntimeMode`, `RequestLike`,
`RequestLocaleOptions`, `LoquaMiddlewareOptions`, `LoquaRequestExtensions`, `LoquaHonoVariables`,
`LoquaErrorInfo`.

## Testing your app

Give `initializeLoqua` a `loadTranslations` function and no `projectId`, and nothing touches the
network:

```ts
import { hashSourceSync } from "@loqua/core";
import { initializeLoqua, getLoqua, resetLoqua } from "@loqua/node";

beforeEach(() => {
  resetLoqua();
  initializeLoqua({
    locales: ["es"],
    loadTranslations: async () => ({ [hashSourceSync({ source: "Hello" })]: "Hola" }),
  });
});

test("greets in Spanish", async () => {
  expect((await getLoqua("es"))("Hello")).toBe("Hola");
});
```

## Development

```sh
pnpm install
pnpm build      # tsup -> dist (ESM, CJS, .d.ts)
pnpm test       # vitest
pnpm typecheck
```

`@loqua/core` is linked from `../core` and must be built first.

## License

MIT
