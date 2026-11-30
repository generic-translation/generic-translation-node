import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearMessages, getDictionary, getGenericTranslation, getTranslations, initializeGenericTranslation, msg, resetGenericTranslation, tx, withLocale } from "../src";
import { fakeApi, h, mapOf, tick, until } from "./helpers";

beforeEach(() => {
  resetGenericTranslation();
  clearMessages();
});

const pseudo = (source: string, locale: string) => `[${locale}] ${source}`;

function setup(options: Parameters<typeof initializeGenericTranslation>[0] = {}, api = fakeApi({ translate: pseudo, delayMs: 5 })) {
  initializeGenericTranslation({
    defaultLocale: "en",
    locales: ["es", "fr"],
    projectId: "prj_test",
    apiKey: "gt-api-secret",
    baseUrl: "https://api.test",
    fetch: api.fetch,
    loadTranslations: async (locale) => (locale === "es" ? mapOf(["Known", "Conocido"]) : {}),
    onError: () => {},
    ...options,
  });
  return api;
}

describe("runtime translation (background, default)", () => {
  it("returns the source immediately, then the translation once it arrives", async () => {
    const api = setup({ runtimeTranslation: true });
    const t = await getGenericTranslation("es");
    expect(t("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
    await until(() => t("Hello {name}", { name: "Ada" }) !== "Hello Ada");
    expect(t("Hello {name}", { name: "Ada" })).toBe("[es] Hello Ada");

    const call = api.translateCalls()[0]!;
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/v1/projects/prj_test/translate");
    expect(call.headers.get("authorization")).toBe("Bearer gt-api-secret");
    expect(call.body.targetLocale).toBe("es");
    expect(call.body.requests).toHaveLength(1);
    expect(call.body.requests[0]).toMatchObject({ source: "Hello {name}" });
  });

  it("dedupes concurrent requests for the same string and caches the result", async () => {
    const api = setup({ runtimeTranslation: true });
    const t = await getGenericTranslation("es");
    for (let i = 0; i < 20; i++) t("Dedupe me");
    const other = await getGenericTranslation("es");
    const results = await Promise.all(Array.from({ length: 10 }, () => other.resolve("Dedupe me")));
    expect(new Set(results)).toEqual(new Set(["[es] Dedupe me"]));
    expect(t("Dedupe me")).toBe("[es] Dedupe me");
    await t.resolve("Dedupe me");
    expect(api.translatedSources()).toEqual(["Dedupe me"]);
  });

  it("keeps locales and contexts separate", async () => {
    const api = setup({ runtimeTranslation: "background" });
    const es = await getGenericTranslation("es");
    const fr = await getGenericTranslation("fr");
    expect(await es.resolve("Open")).toBe("[es] Open");
    expect(await fr.resolve("Open")).toBe("[fr] Open");
    expect(await es.resolve("Open", { $context: "verb", $id: "open.verb" })).toBe("[es] Open");
    expect(api.translateCalls()).toHaveLength(3);
    expect(api.translateCalls()[2]!.body.requests[0]).toMatchObject({ source: "Open", context: "verb", id: "open.verb" });
    expect(Object.keys(await getTranslations("es")).sort()).toEqual([h("Known"), h("Open"), h("Open", "verb")].sort());
  });

  it("never calls the API for known strings or the default locale", async () => {
    const api = setup({ runtimeTranslation: true });
    const t = await getGenericTranslation("es");
    expect(t("Known")).toBe("Conocido");
    expect(await t.resolve("Known")).toBe("Conocido");
    const en = await getGenericTranslation("en");
    expect(en("Anything")).toBe("Anything");
    expect(await en.resolve("Anything")).toBe("Anything");
    await tick(20);
    expect(api.translateCalls()).toHaveLength(0);
  });

  it("does nothing when runtimeTranslation is off", async () => {
    const api = setup();
    const t = await getGenericTranslation("es");
    expect(t("Missing")).toBe("Missing");
    expect(await t.resolve("Missing")).toBe("Missing");
    await tick(20);
    expect(api.calls).toHaveLength(0);
  });

  it("falls back to the source on failure and does not hammer the API", async () => {
    let status: number | undefined = 500;
    const api = fakeApi({ translate: pseudo, status: () => status });
    const onError = vi.fn();
    setup({ runtimeTranslation: true, onError }, api);
    const t = await getGenericTranslation("es");
    expect(await t.resolve("Flaky {n}", { n: 1 })).toBe("Flaky 1");
    expect(onError).toHaveBeenCalledWith(expect.anything(), { phase: "runtime", locale: "es" });
    const attempts = api.translateCalls().length;
    expect(attempts).toBeGreaterThanOrEqual(1);
    expect(t("Flaky {n}", { n: 2 })).toBe("Flaky 2");
    expect(await t.resolve("Flaky {n}", { n: 3 })).toBe("Flaky 3");
    expect(api.translateCalls()).toHaveLength(attempts); // negative-cached

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      status = undefined;
      vi.advanceTimersByTime(61_000);
      expect(await t.resolve("Flaky {n}", { n: 4 })).toBe("[es] Flaky 4");
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles per-string failures reported by the API", async () => {
    const api = fakeApi({ translate: (s, l) => (s === "Bad" ? undefined : pseudo(s, l)) });
    setup({ runtimeTranslation: true }, api);
    const t = await getGenericTranslation("es");
    expect(await t.resolve("Bad")).toBe("Bad");
    expect(await t.resolve("Good")).toBe("[es] Good");
  });
});

describe('runtime translation ("await" mode)', () => {
  it("translates registered messages and dictionary entries before getGenericTranslation resolves", async () => {
    const api = setup({
      runtimeTranslation: "await",
      dictionary: { nav: { home: "Home", save: ["Save", { context: "button" }] }, known: "Known" },
    });
    const WELCOME = msg("Welcome, {name}!");
    const BYE = msg("Bye", { context: "farewell" });

    const t = await getGenericTranslation("es");
    expect(t(WELCOME, { name: "Ada" })).toBe("[es] Welcome, Ada!");
    expect(t(BYE)).toBe("[es] Bye");
    const d = await getDictionary("es");
    expect(d("nav.home")).toBe("[es] Home");
    expect(d("nav.save")).toBe("[es] Save");
    expect(d("known")).toBe("Conocido");

    // one batched request, only for strings that were missing
    expect(api.translateCalls()).toHaveLength(1);
    expect([...api.translatedSources()].sort()).toEqual(["Bye", "Home", "Save", "Welcome, {name}!"]);
    const sent = api.translateCalls()[0]!.body.requests as any[];
    expect(sent.find((r) => r.source === "Save")).toMatchObject({ context: "button" });

    await getGenericTranslation("es");
    expect(api.translateCalls()).toHaveLength(1);
  });

  it("shares in-flight work between concurrent requests and splits batches of 50", async () => {
    const api = setup({ runtimeTranslation: { mode: "await" } });
    for (let i = 0; i < 120; i++) msg(`Message number ${i}`);
    const [a, b] = await Promise.all([getGenericTranslation("fr"), getGenericTranslation("fr")]);
    expect(a("Message number 119")).toBe("[fr] Message number 119");
    expect(b("Message number 0")).toBe("[fr] Message number 0");
    expect(api.translateCalls().map((c) => c.body.requests.length)).toEqual([50, 50, 20]);
  });

  it("still resolves (with source text) when the API is down", async () => {
    const api = fakeApi({ status: () => 503 });
    setup({ runtimeTranslation: "await" }, api);
    const HELLO = msg("Hello there");
    const t = await getGenericTranslation("es");
    expect(t(HELLO)).toBe("Hello there");
  });
});

describe("tx", () => {
  it("translates arbitrary text for an explicit or contextual locale", async () => {
    const api = setup();
    expect(await tx("Fresh bread daily", { locale: "fr" })).toBe("[fr] Fresh bread daily");
    expect(await withLocale("es", () => tx("Fresh bread daily", { context: "bakery sign" }))).toBe("[es] Fresh bread daily");
    const requests = api.translateCalls().map((c) => c.body.requests[0]);
    expect(requests[0]).toMatchObject({ source: "Fresh bread daily", dataFormat: "STRING" });
    expect(requests[1]).toMatchObject({ source: "Fresh bread daily", dataFormat: "STRING", context: "bakery sign" });
  });

  it("dedupes, caches, and skips the default locale", async () => {
    const api = setup();
    const out = await Promise.all(Array.from({ length: 8 }, () => tx("Same text", { locale: "es" })));
    expect(new Set(out)).toEqual(new Set(["[es] Same text"]));
    await tx("Same text", { locale: "es" });
    expect(api.translateCalls()).toHaveLength(1);

    expect(await tx("Same text", { locale: "en" })).toBe("Same text");
    expect(await tx("Same text")).toBe("Same text");
    expect(await tx("", { locale: "es" })).toBe("");
    expect(api.translateCalls()).toHaveLength(1);
  });

  it("does not treat braces as ICU and returns the original text on failure", async () => {
    setup({}, fakeApi({ status: () => 500 }));
    expect(await tx("Use {curly} braces", { locale: "es" })).toBe("Use {curly} braces");
  });
});
