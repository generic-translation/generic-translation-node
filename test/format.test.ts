import { beforeEach, describe, expect, it } from "vitest";
import { formatCurrency, formatDateTime, formatList, formatNum, formatRelativeTime, initializeGenericTranslation, resetGenericTranslation, withLocale } from "../src";

beforeEach(() => {
  resetGenericTranslation();
  initializeGenericTranslation({ defaultLocale: "en-US", locales: ["de", "fr", "es"] });
});

const nf = (locale: string, opts?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, opts);

describe("locale-bound formatting", () => {
  it("formats with the default locale outside a context", () => {
    expect(formatNum(1234567.891)).toBe(nf("en-US").format(1234567.891));
    expect(formatList(["a", "b", "c"])).toBe(new Intl.ListFormat("en-US").format(["a", "b", "c"]));
  });

  it("formats with the context locale", async () => {
    await withLocale("de", async () => {
      await Promise.resolve();
      expect(formatNum(1234567.891)).toBe(nf("de").format(1234567.891));
      expect(formatNum(0.256, { style: "percent" })).toBe(nf("de", { style: "percent" }).format(0.256));
      expect(formatCurrency(1999.5, "EUR")).toBe(nf("de", { style: "currency", currency: "EUR" }).format(1999.5));
      expect(formatRelativeTime(-3, "day")).toBe(new Intl.RelativeTimeFormat("de").format(-3, "day"));
      expect(formatList(["Äpfel", "Birnen", "Kirschen"])).toBe(new Intl.ListFormat("de").format(["Äpfel", "Birnen", "Kirschen"]));
      const date = new Date(Date.UTC(2026, 0, 15, 12));
      const opts = { dateStyle: "long", timeZone: "UTC" } as const;
      expect(formatDateTime(date, opts)).toBe(new Intl.DateTimeFormat("de", opts).format(date));
    });
  });

  it("lets an explicit locales option win", () => {
    withLocale("de", () => {
      expect(formatNum(1234.5, { locales: "fr" })).toBe(nf("fr").format(1234.5));
    });
  });

  it("differs between concurrent contexts", async () => {
    const [de, en] = await Promise.all([
      withLocale("de", async () => formatNum(1234.5)),
      withLocale("en-US", async () => formatNum(1234.5)),
    ]);
    expect(de).toBe("1.234,5");
    expect(en).toBe("1,234.5");
  });
});
