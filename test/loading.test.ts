import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTranslationCache, getGenericTranslation, initializeGenericTranslation, preloadTranslations, resetGenericTranslation } from "../src";
import { fakeApi, mapOf, until } from "./helpers";

beforeEach(() => resetGenericTranslation());
afterEach(() => vi.useRealTimers());

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("translation loading and caching", () => {
  it("calls the loader once per locale and dedupes concurrent first loads", async () => {
    const loader = vi.fn(async (locale: string) => {
      await new Promise((r) => setTimeout(r, 10));
      return mapOf(["Hello", `Hello-${locale}`]);
    });
    initializeGenericTranslation({ locales: ["es", "fr"], loadTranslations: loader });

    const ts = await Promise.all(Array.from({ length: 25 }, (_, i) => getGenericTranslation(i % 2 ? "es" : "fr")));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(ts[0]!("Hello")).toBe("Hello-fr");
    expect(ts[1]!("Hello")).toBe("Hello-es");

    await getGenericTranslation("es");
    await getGenericTranslation("es");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("serves stale data while revalidating after the TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let version = 1;
    const loader = vi.fn(async () => mapOf(["Hello", `v${version}`]));
    initializeGenericTranslation({ locales: ["es"], loadTranslations: loader, cacheTtlMs: 1000 });

    const t1 = await getGenericTranslation("es");
    expect(t1("Hello")).toBe("v1");

    version = 2;
    vi.advanceTimersByTime(999);
    expect((await getGenericTranslation("es"))("Hello")).toBe("v1");
    expect(loader).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2);
    const stale = await getGenericTranslation("es"); // triggers background refresh, returns stale immediately
    expect(loader).toHaveBeenCalledTimes(2);
    await getGenericTranslation("es"); // refresh in flight: not started twice
    expect(loader).toHaveBeenCalledTimes(2);
    await flush();
    // existing t functions see refreshed data too
    expect(stale("Hello")).toBe("v2");
    expect(t1("Hello")).toBe("v2");
    expect((await getGenericTranslation("es"))("Hello")).toBe("v2");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("keeps stale translations when a refresh fails, then retries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let fail = false;
    const onError = vi.fn();
    const loader = vi.fn(async () => {
      if (fail) throw new Error("boom");
      return mapOf(["Hello", "Hola"]);
    });
    initializeGenericTranslation({ locales: ["es"], loadTranslations: loader, cacheTtlMs: 1000, onError });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola");

    fail = true;
    vi.advanceTimersByTime(1001);
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola");
    await flush();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), { phase: "load", locale: "es", source: "loader" });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola");

    fail = false;
    vi.advanceTimersByTime(1001);
    await getGenericTranslation("es");
    await flush();
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it("falls back to source text when the first load fails, without throwing", async () => {
    const onError = vi.fn();
    initializeGenericTranslation({
      locales: ["es"],
      onError,
      loadTranslations: async () => {
        throw new Error("offline");
      },
    });
    const t = await getGenericTranslation("es");
    expect(t("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("clearTranslationCache forces a reload; preloadTranslations warms all locales", async () => {
    const loader = vi.fn(async (_locale: string) => ({}));
    initializeGenericTranslation({ locales: ["es", "fr"], loadTranslations: loader });
    await preloadTranslations();
    expect(loader.mock.calls.map((c) => c[0]).sort()).toEqual(["es", "fr"]);
    await getGenericTranslation("es");
    expect(loader).toHaveBeenCalledTimes(2);
    clearTranslationCache("es");
    await getGenericTranslation("es");
    await getGenericTranslation("fr");
    expect(loader).toHaveBeenCalledTimes(3);
    clearTranslationCache();
    await preloadTranslations(["fr"]);
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it("ignores non-string values from a loader", async () => {
    const map = { ...mapOf(["Hello", "Hola"]), junk: 42 as unknown as string };
    initializeGenericTranslation({ locales: ["es"], loadTranslations: async () => map });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola");
  });
});

describe("translation sources", () => {
  function dirWith(files: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "generic-translation-node-"));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
    }
    return dir;
  }

  it("reads [dir]/[locale].json", async () => {
    const dir = dirWith({ "es.json": mapOf(["Hello", "Hola (dir)"]) });
    initializeGenericTranslation({ locales: ["es", "fr"], translationsDir: dir });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola (dir)");
    expect((await getGenericTranslation("fr"))("Hello")).toBe("Hello"); // no fr.json, no error
  });

  it("fetches from the CDN when only a projectId is configured", async () => {
    const api = fakeApi({ cdn: { es: mapOf(["Hello", "Hola (cdn)"]) } });
    initializeGenericTranslation({ locales: ["es"], projectId: "prj_test", baseUrl: "https://api.test", fetch: api.fetch });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola (cdn)");
    await getGenericTranslation("es");
    expect(api.cdnCalls()).toHaveLength(1);
    expect(api.cdnCalls()[0]!.url).toBe("https://api.test/cdn/prj_test/es.json");
    expect(api.cdnCalls()[0]!.headers.get("authorization")).toBeNull();
  });

  it("prioritises loader > dir > CDN", async () => {
    const api = fakeApi({ cdn: { es: mapOf(["Hello", "Hola (cdn)"]) } });
    const dir = dirWith({ "es.json": mapOf(["Hello", "Hola (dir)"]) });
    const base = { locales: ["es"], projectId: "prj_test", baseUrl: "https://api.test", fetch: api.fetch };

    initializeGenericTranslation({ ...base, translationsDir: dir, loadTranslations: async () => mapOf(["Hello", "Hola (loader)"]) });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola (loader)");

    initializeGenericTranslation({ ...base, translationsDir: dir });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola (dir)");
    expect(api.calls).toHaveLength(0);
  });

  it("falls through to the next source when one fails or has nothing", async () => {
    const api = fakeApi({ cdn: { es: mapOf(["Hello", "Hola (cdn)"]), fr: mapOf(["Hello", "Bonjour (cdn)"]) } });
    const dir = dirWith({ "es.json": "{ not json" });
    const onError = vi.fn();
    initializeGenericTranslation({
      locales: ["es", "fr"],
      projectId: "prj_test",
      baseUrl: "https://api.test",
      fetch: api.fetch,
      translationsDir: dir,
      loadTranslations: async () => null,
      onError,
    });
    expect((await getGenericTranslation("es"))("Hello")).toBe("Hola (cdn)"); // loader: nothing, dir: invalid JSON
    expect(onError).toHaveBeenCalledWith(expect.anything(), { phase: "load", locale: "es", source: "dir" });
    expect((await getGenericTranslation("fr"))("Hello")).toBe("Bonjour (cdn)"); // dir: missing file
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("survives a CDN 404 and retries later instead of caching the miss for the full TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const cdn: Record<string, Record<string, string>> = {};
    const api = fakeApi({ cdn });
    const onError = vi.fn();
    initializeGenericTranslation({ locales: ["es"], projectId: "prj_test", baseUrl: "https://api.test", fetch: api.fetch, onError, cacheTtlMs: 3_600_000 });
    const t = await getGenericTranslation("es");
    expect(t("Hello")).toBe("Hello");
    expect(onError).toHaveBeenCalledTimes(1);

    cdn.es = mapOf(["Hello", "Hola (cdn)"]);
    vi.advanceTimersByTime(31_000);
    await getGenericTranslation("es");
    vi.useRealTimers();
    await until(() => t("Hello") === "Hola (cdn)");
    expect(api.cdnCalls()).toHaveLength(2);
  });
});
