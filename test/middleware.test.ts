import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatNum,
  getLocale,
  getGenericTranslation,
  initializeGenericTranslation,
  genericTranslationExpress,
  genericTranslationFastify,
  genericTranslationHono,
  resetGenericTranslation,
  withRequestLocale,
  type GenericTranslationHonoVariables,
  type TFunction,
} from "../src";
import { mapOf, tick } from "./helpers";

const maps: Record<string, Record<string, string>> = {
  es: mapOf(["Hello {name}", "Hola {name}"]),
  fr: mapOf(["Hello {name}", "Bonjour {name}"]),
};

beforeEach(() => {
  resetGenericTranslation();
  initializeGenericTranslation({
    defaultLocale: "en",
    locales: ["es", "fr", "de"],
    loadTranslations: async (locale) => {
      await tick(Math.random() * 5);
      return maps[locale] ?? {};
    },
  });
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const greetings: Record<string, string> = { en: "Hello Ada", es: "Hola Ada", fr: "Bonjour Ada", de: "Hello Ada" };

describe("genericTranslationExpress", () => {
  function app(options?: Parameters<typeof genericTranslationExpress>[0]) {
    const app = express();
    app.use(genericTranslationExpress(options));
    app.get("/", async (req, res) => {
      const { t, locale } = req as typeof req & { t: TFunction; locale: string };
      await tick(Math.random() * 10); // interleave with other requests
      const viaContext = await getGenericTranslation();
      res.json({
        locale,
        contextLocale: getLocale(),
        greeting: t("Hello {name}", { name: "Ada" }),
        contextGreeting: viaContext("Hello {name}", { name: "Ada" }),
        number: formatNum(1234.5),
      });
    });
    return app;
  }

  it("sets req.locale, req.t, Content-Language and Vary", async () => {
    const base = await listen(app());
    const res = await fetch(`${base}/`, { headers: { "accept-language": "es-MX,es;q=0.9,en;q=0.5" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-language")).toBe("es");
    expect(res.headers.get("vary")).toMatch(/accept-language/i);
    expect(await res.json()).toEqual({
      locale: "es",
      contextLocale: "es",
      greeting: "Hola Ada",
      contextGreeting: "Hola Ada",
      number: new Intl.NumberFormat("es").format(1234.5),
    });
  });

  it("honours query > cookie > header and falls back to the default", async () => {
    const base = await listen(app());
    const get = async (path: string, headers: Record<string, string> = {}) => {
      const res = await fetch(base + path, { headers });
      return [res.headers.get("content-language"), ((await res.json()) as { greeting: string }).greeting];
    };
    expect(await get("/?locale=fr", { cookie: "generic-translation-locale=es", "accept-language": "de" })).toEqual(["fr", "Bonjour Ada"]);
    expect(await get("/", { cookie: "generic-translation-locale=es", "accept-language": "de" })).toEqual(["es", "Hola Ada"]);
    expect(await get("/", { "accept-language": "ja" })).toEqual(["en", "Hello Ada"]);
    expect(await get("/")).toEqual(["en", "Hello Ada"]);
  });

  it("isolates locales across concurrent requests", async () => {
    const base = await listen(app());
    const locales = ["en", "es", "fr", "de"];
    const responses = await Promise.all(
      Array.from({ length: 80 }, async (_, i) => {
        const locale = locales[i % locales.length]!;
        const res = await fetch(`${base}/`, { headers: { "accept-language": locale } });
        return { locale, header: res.headers.get("content-language"), body: (await res.json()) as Record<string, string> };
      }),
    );
    for (const { locale, header, body } of responses) {
      expect(header).toBe(locale);
      expect(body.locale).toBe(locale);
      expect(body.contextLocale).toBe(locale);
      expect(body.greeting).toBe(greetings[locale]);
      expect(body.contextGreeting).toBe(greetings[locale]);
    }
  });

  it("supports a custom locale resolver and disabling Content-Language", async () => {
    const base = await listen(
      app({ locale: (req) => (req.headers["x-user-locale"] as string | undefined) ?? undefined, contentLanguage: false }),
    );
    const res = await fetch(`${base}/?locale=es`, { headers: { "x-user-locale": "fr" } });
    expect(res.headers.get("content-language")).toBeNull();
    expect(((await res.json()) as { locale: string }).locale).toBe("fr");
    const fallback = await fetch(`${base}/?locale=es`, { headers: { "x-user-locale": "klingon!" } });
    expect(((await fallback.json()) as { locale: string }).locale).toBe("es");
  });
});

describe("plain http", () => {
  it("works with withRequestLocale", async () => {
    const base = await listen((req, res) => {
      void withRequestLocale(req, async (t, locale) => {
        await tick(2);
        res.setHeader("Content-Language", locale);
        res.end(`${getLocale()}|${t("Hello {name}", { name: "Ada" })}`);
      });
    });
    const res = await fetch(`${base}/x?locale=fr`);
    expect(res.headers.get("content-language")).toBe("fr");
    expect(await res.text()).toBe("fr|Bonjour Ada");
  });

  it("works with genericTranslationExpress used as a bare (req, res, next) function", async () => {
    const middleware = genericTranslationExpress();
    const base = await listen((req, res) => {
      middleware(req, res, () => {
        const { t } = req as typeof req & { t: TFunction };
        res.end(`${getLocale()}|${t("Hello {name}", { name: "Ada" })}`);
      });
    });
    const res = await fetch(base, { headers: { "accept-language": "es" } });
    expect(res.headers.get("content-language")).toBe("es");
    expect(await res.text()).toBe("es|Hola Ada");
  });
});

describe("genericTranslationFastify", () => {
  async function app() {
    const app = Fastify();
    await app.register(genericTranslationFastify);
    const handler = async (request: any) => {
      await tick(Math.random() * 10);
      return {
        locale: request.locale,
        contextLocale: getLocale(),
        greeting: request.t("Hello {name}", { name: "Ada" }),
        contextGreeting: (await getGenericTranslation())("Hello {name}", { name: "Ada" }),
      };
    };
    app.get("/", handler);
    app.post("/", handler);
    await app.ready();
    return app;
  }

  it("decorates the request, binds the context and sets Content-Language", async () => {
    const fastify = await app();
    const res = await fastify.inject({ method: "GET", url: "/", headers: { "accept-language": "fr-FR" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-language"]).toBe("fr");
    expect(res.json()).toEqual({ locale: "fr", contextLocale: "fr", greeting: "Bonjour Ada", contextGreeting: "Bonjour Ada" });

    const viaQuery = await fastify.inject({ method: "GET", url: "/?locale=es", headers: { "accept-language": "fr" } });
    expect(viaQuery.json().greeting).toBe("Hola Ada");
    await fastify.close();
  });

  it("keeps the context after body parsing and across concurrent requests", async () => {
    const fastify = await app();
    const locales = ["en", "es", "fr"];
    const results = await Promise.all(
      Array.from({ length: 45 }, async (_, i) => {
        const locale = locales[i % 3]!;
        const res = await fastify.inject({
          method: "POST",
          url: "/",
          headers: { "accept-language": locale, "content-type": "application/json" },
          payload: JSON.stringify({ filler: "x".repeat(2000) }),
        });
        return { locale, body: res.json() };
      }),
    );
    for (const { locale, body } of results) {
      expect(body).toEqual({ locale, contextLocale: locale, greeting: greetings[locale], contextGreeting: greetings[locale] });
    }
    await fastify.close();
  });
});

describe("genericTranslationHono", () => {
  function app() {
    const app = new Hono<{ Variables: GenericTranslationHonoVariables }>();
    app.use(genericTranslationHono());
    app.get("/", async (c) => {
      await tick(Math.random() * 10);
      const t = c.get("t");
      return c.json({
        locale: c.get("locale"),
        contextLocale: getLocale(),
        greeting: t("Hello {name}", { name: "Ada" }),
        contextGreeting: (await getGenericTranslation())("Hello {name}", { name: "Ada" }),
      });
    });
    return app;
  }

  it("sets variables, context and Content-Language", async () => {
    const res = await app().request("/", { headers: { "accept-language": "es" } });
    expect(res.headers.get("content-language")).toBe("es");
    expect(res.headers.get("vary")).toMatch(/accept-language/i);
    expect(await res.json()).toEqual({ locale: "es", contextLocale: "es", greeting: "Hola Ada", contextGreeting: "Hola Ada" });
    const cookie = await app().request("/", { headers: { cookie: "generic-translation-locale=fr" } });
    expect(((await cookie.json()) as { greeting: string }).greeting).toBe("Bonjour Ada");
  });

  it("isolates concurrent requests", async () => {
    const hono = app();
    const locales = ["en", "es", "fr"];
    const bodies = await Promise.all(
      Array.from({ length: 45 }, async (_, i) => {
        const locale = locales[i % 3]!;
        const res = await hono.request(`/?locale=${locale}`);
        return { locale, body: (await res.json()) as Record<string, string> };
      }),
    );
    for (const { locale, body } of bodies) {
      expect(body).toEqual({ locale, contextLocale: locale, greeting: greetings[locale], contextGreeting: greetings[locale] });
    }
  });
});
