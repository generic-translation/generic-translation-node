# Deviations and interpretation notes — `@generic-translation/node`

Nothing here contradicts `SPEC.md`; `@generic-translation/core` matched the spec'd API as built. These are
choices made where the spec / brief left room, recorded so the integrator can reconcile.

1. **`pnpm-workspace.yaml` exists in this directory (and in `examples/express`).** It is not a
   workspace (no `packages:` key) — pnpm 10+ reads project settings from this file. It only holds
   `allowBuilds: { esbuild: false }`, copied from `packages/core`, because without it
   `pnpm install` exits non-zero with `ERR_PNPM_IGNORED_BUILDS`.
2. **`t()` is synchronous**, as in the spec's React surface (`const t = await getGenericTranslation(); t("…")`).
   The "await" flavour of runtime translation is therefore offered two ways:
   `runtimeTranslation: "await"` makes `getGenericTranslation()` / `getDictionary()` wait until every message
   registered with `msg()` and every dictionary entry is translated, and `t.resolve(message, values)`
   / `d.resolve(id, values)` return a promise for a single string. `runtimeTranslation: true` means
   `"background"`.
3. **`msg()` returns a frozen descriptor object** (`{ source, context?, id?, hash, dataFormat }`,
   with `toString()`), not a string, so the context travels with the message into `t(descriptor)`.
4. **`tx()` defaults to `dataFormat: "STRING"`** (opaque text, so braces/apostrophes in user content
   are safe). Pass `dataFormat: "ICU"` to hash it like a `t()` message. If `@generic-translation/react`'s `tx`
   uses ICU, the two will not share server-side cache entries for the same text.
5. **Source priority is "first configured source that yields a map"**: a loader that throws or
   returns `null`/`undefined`, or a missing/invalid `[locale].json`, falls through to the next
   source (dir, then CDN) instead of failing the request.
6. **`withLocale()` / `getGenericTranslation(locale)` match the given locale against the configured locales**
   (via core `determineLocale`) and fall back to the default locale; they never bind an
   unsupported locale.
7. **No peer dependencies on Express / Fastify / Hono.** Adapters are structurally typed; the
   frameworks are devDependencies for tests only. `genericTranslationFastify` marks itself non-encapsulated with
   the `skip-override` symbol rather than depending on `fastify-plugin`.
8. Extra exports beyond the brief: `withRequestLocale`, `getTranslations`, `preloadTranslations`,
   `clearTranslationCache`, `getDictionaryEntries`, `getClient`, `getLocales`, `getDefaultLocale`,
   `clearMessages`, `resetGenericTranslation`.
