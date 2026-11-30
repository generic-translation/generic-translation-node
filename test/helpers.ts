import { hashSourceSync } from "@generic-translation/core";

export const h = (source: string, context?: string) => hashSourceSync({ source, context });

/** Build a translation map from `[source, translation, context?]` tuples. */
export function mapOf(...entries: [string, string, string?][]): Record<string, string> {
  return Object.fromEntries(entries.map(([source, translation, context]) => [h(source, context), translation]));
}

export interface FakeCall {
  method: string;
  url: string;
  path: string;
  body: any;
  headers: Headers;
}

export interface FakeApiOptions {
  /** Return the translation, or `undefined` to report a per-string failure. */
  translate?: (source: string, targetLocale: string, request: any) => string | undefined;
  cdn?: Record<string, Record<string, string>>;
  delayMs?: number;
  /** Force an HTTP status for every request. */
  status?: () => number | undefined;
}

/** An in-memory stand-in for the Generic Translation HTTP API, following SPEC.md. */
export function fakeApi(options: FakeApiOptions = {}) {
  const calls: FakeCall[] = [];
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({ method: request.method, url: request.url, path: url.pathname, body, headers: request.headers });
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));

    const forced = options.status?.();
    if (forced) return json(forced, { error: "forced failure", code: "internal" });

    const cdn = url.pathname.match(/^\/cdn\/([^/]+)\/([^/]+)\.json$/);
    if (cdn && request.method === "GET") {
      const map = options.cdn?.[decodeURIComponent(cdn[2]!)];
      return map ? json(200, map) : json(404, { error: "Not published", code: "not_found" });
    }
    if (/^\/v1\/projects\/[^/]+\/translate$/.test(url.pathname) && request.method === "POST") {
      const results = (body.requests as any[]).map((r) => {
        const hash = hashSourceSync({ source: r.source, context: r.context, dataFormat: r.dataFormat });
        const translation = options.translate?.(r.source, body.targetLocale, r);
        return translation === undefined
          ? { hash, success: false, cached: false, error: "no translation" }
          : { hash, success: true, translation, cached: false };
      });
      return json(200, { results });
    }
    return json(404, { error: "Not found", code: "not_found" });
  }) as typeof fetch;

  return {
    fetch: fetchImpl,
    calls,
    translateCalls: () => calls.filter((c) => c.path.endsWith("/translate")),
    cdnCalls: () => calls.filter((c) => c.path.startsWith("/cdn/")),
    /** Every source string sent for runtime translation, in order. */
    translatedSources: () =>
      calls.filter((c) => c.path.endsWith("/translate")).flatMap((c) => (c.body.requests as any[]).map((r) => r.source)),
  };
}

export const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait until `predicate` is true (polling), or fail after `timeoutMs`. */
export async function until(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("until(): timed out");
    await tick(5);
  }
}
