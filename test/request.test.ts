import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { beforeEach, describe, expect, it } from "vitest";
import { getLocale, getRequestLocale, initializeGenericTranslation, resetGenericTranslation, withRequestLocale } from "../src";

beforeEach(() => {
  resetGenericTranslation();
  initializeGenericTranslation({ defaultLocale: "en", locales: ["es", "fr", "de", "pt-BR", "zh-CN"] });
});

function incoming(url: string, headers: Record<string, string> = {}): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  req.url = url;
  for (const [k, v] of Object.entries(headers)) req.headers[k.toLowerCase()] = v;
  return req;
}

describe("getRequestLocale", () => {
  it("negotiates Accept-Language by quality", () => {
    expect(getRequestLocale(incoming("/", { "Accept-Language": "fr-CH, fr;q=0.9, en;q=0.8" }))).toBe("fr");
    expect(getRequestLocale(incoming("/", { "Accept-Language": "ja;q=0.9, de;q=0.8, es;q=0.95" }))).toBe("es");
    expect(getRequestLocale(incoming("/", { "Accept-Language": "pt-BR,pt;q=0.9" }))).toBe("pt-BR");
  });

  it("falls back to the default locale", () => {
    expect(getRequestLocale(incoming("/"))).toBe("en");
    expect(getRequestLocale(incoming("/", { "Accept-Language": "ja, ko;q=0.5" }))).toBe("en");
    expect(getRequestLocale(incoming("/", { "Accept-Language": "*" }))).toBe("en");
    expect(getRequestLocale(incoming("/", { "Accept-Language": ";;;,,,###" }))).toBe("en");
    expect(getRequestLocale({})).toBe("en");
  });

  it("prefers the cookie over Accept-Language", () => {
    const req = incoming("/", { "Accept-Language": "fr", Cookie: "theme=dark; generic-translation-locale=de; other=1" });
    expect(getRequestLocale(req)).toBe("de");
  });

  it("prefers the query parameter over cookie and header", () => {
    const req = incoming("/page?x=1&locale=es", { "Accept-Language": "fr", Cookie: "generic-translation-locale=de" });
    expect(getRequestLocale(req)).toBe("es");
  });

  it("ignores unsupported or malformed explicit choices and keeps negotiating", () => {
    expect(getRequestLocale(incoming("/?locale=ja", { Cookie: "generic-translation-locale=de" }))).toBe("de");
    expect(getRequestLocale(incoming("/?locale=%3Cscript%3E", { "Accept-Language": "fr" }))).toBe("fr");
    expect(getRequestLocale(incoming("/?locale=", { Cookie: "generic-translation-locale=../../etc" }))).toBe("en");
  });

  it("normalises locale spelling", () => {
    expect(getRequestLocale(incoming("/?locale=pt_br"))).toBe("pt-BR");
    expect(getRequestLocale(incoming("/", { Cookie: "generic-translation-locale=ZH-cn" }))).toBe("zh-CN");
  });

  it("works with a Fetch Request", () => {
    expect(getRequestLocale(new Request("https://x.test/a", { headers: { "accept-language": "de-AT,de;q=0.9" } }))).toBe("de");
    expect(getRequestLocale(new Request("https://x.test/a?locale=fr", { headers: { "accept-language": "de" } }))).toBe("fr");
    expect(getRequestLocale(new Request("https://x.test/a", { headers: { cookie: "generic-translation-locale=es" } }))).toBe("es");
  });

  it("works with Express-like objects (parsed query / cookies, originalUrl)", () => {
    expect(getRequestLocale({ headers: { "accept-language": "de" }, query: { locale: "fr" }, url: "/" })).toBe("fr");
    expect(getRequestLocale({ headers: { "accept-language": "de" }, cookies: { "generic-translation-locale": "es" }, url: "/" })).toBe("es");
    expect(getRequestLocale({ headers: {}, query: {}, originalUrl: "/mounted?locale=de", url: "/" })).toBe("de");
    expect(getRequestLocale({ headers: { "accept-language": ["fr;q=0.5", "de"] } })).toBe("de");
  });

  it("supports custom cookie and query names", () => {
    const req = incoming("/?lang=fr&locale=de", { Cookie: "lng=es" });
    expect(getRequestLocale(req, { queryParam: "lang" })).toBe("fr");
    expect(getRequestLocale(incoming("/", { Cookie: "lng=es" }), { cookieName: "lng" })).toBe("es");
  });

  it("withRequestLocale binds the negotiated locale", async () => {
    const result = await withRequestLocale(incoming("/?locale=fr"), async (t, locale) => {
      await Promise.resolve();
      return [locale, getLocale(), t.locale, t("Hi")];
    });
    expect(result).toEqual(["fr", "fr", "fr", "Hi"]);
  });
});
