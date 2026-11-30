import { beforeEach, describe, expect, it } from "vitest";
import { getLocale, getLocales, getDefaultLocale, getGenericTranslation, initializeGenericTranslation, resetGenericTranslation, withLocale } from "../src";
import { mapOf, tick } from "./helpers";

beforeEach(() => {
  resetGenericTranslation();
  initializeGenericTranslation({ defaultLocale: "en", locales: ["es", "fr", "ja", "pt-BR"] });
});

describe("withLocale / getLocale", () => {
  it("returns the default locale outside any context", () => {
    expect(getLocale()).toBe("en");
    expect(getDefaultLocale()).toBe("en");
    expect(getLocales()).toEqual(["en", "es", "fr", "ja", "pt-BR"]);
  });

  it("binds the locale synchronously and returns the callback result", () => {
    const result = withLocale("fr", () => getLocale());
    expect(result).toBe("fr");
    expect(getLocale()).toBe("en");
  });

  it("keeps the locale across awaits, timers and microtasks", async () => {
    const seen = await withLocale("ja", async () => {
      const a = getLocale();
      await tick(5);
      const b = getLocale();
      await Promise.resolve();
      const c = await new Promise<string>((resolve) => setImmediate(() => resolve(getLocale())));
      return [a, b, c];
    });
    expect(seen).toEqual(["ja", "ja", "ja"]);
  });

  it("isolates many interleaved concurrent requests", async () => {
    const locales = ["en", "es", "fr", "ja", "pt-BR"];
    const jobs = Array.from({ length: 200 }, (_, i) => {
      const locale = locales[i % locales.length]!;
      return withLocale(locale, async () => {
        const observed: string[] = [getLocale()];
        for (let step = 0; step < 4; step++) {
          await tick(Math.floor(Math.random() * 8));
          observed.push(getLocale());
        }
        return { locale, observed };
      });
    });
    for (const { locale, observed } of await Promise.all(jobs)) {
      expect(observed).toEqual(Array(5).fill(locale));
    }
    expect(getLocale()).toBe("en");
  });

  it("supports nesting and restores the outer locale", async () => {
    await withLocale("es", async () => {
      expect(getLocale()).toBe("es");
      await withLocale("fr", async () => {
        await tick(1);
        expect(getLocale()).toBe("fr");
      });
      expect(getLocale()).toBe("es");
    });
  });

  it("normalises and matches the requested locale against supported locales", () => {
    expect(withLocale("pt_br", getLocale)).toBe("pt-BR");
    expect(withLocale("fr-CA", getLocale)).toBe("fr");
    expect(withLocale("de", getLocale)).toBe("en");
    expect(withLocale("not a locale!!", getLocale)).toBe("en");
  });

  it("getGenericTranslation() picks up the context locale, per concurrent request", async () => {
    resetGenericTranslation();
    const maps: Record<string, Record<string, string>> = {
      es: mapOf(["Hello", "Hola"]),
      fr: mapOf(["Hello", "Bonjour"]),
    };
    initializeGenericTranslation({
      defaultLocale: "en",
      locales: ["es", "fr"],
      loadTranslations: async (locale) => {
        await tick(Math.random() * 10);
        return maps[locale] ?? {};
      },
    });
    const run = (locale: string) =>
      withLocale(locale, async () => {
        await tick(Math.random() * 5);
        const t = await getGenericTranslation();
        await tick(Math.random() * 5);
        return `${t.locale}:${t("Hello")}`;
      });
    const out = await Promise.all(Array.from({ length: 60 }, (_, i) => run(["en", "es", "fr"][i % 3]!)));
    out.forEach((value, i) => expect(value).toBe(["en:Hello", "es:Hola", "fr:Bonjour"][i % 3]));
  });

  it("rejects invalid configuration", () => {
    expect(() => initializeGenericTranslation({ defaultLocale: "en", locales: ["!!"] })).toThrow(/Invalid locale/);
  });
});
