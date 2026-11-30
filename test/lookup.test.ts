import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearMessages,
  getDictionary,
  getDictionaryEntries,
  getGenericTranslation,
  getMessages,
  getTranslations,
  initializeGenericTranslation,
  msg,
  resetGenericTranslation,
  withLocale,
} from "../src";
import { h, mapOf } from "./helpers";

beforeEach(() => {
  resetGenericTranslation();
  clearMessages();
});

const es = mapOf(
  ["Hello {name}", "Hola {name}"],
  ["You have {count, plural, one {# message} other {# messages}}.", "Tienes {count, plural, one {# mensaje} other {# mensajes}}."],
  ["Save", "Guardar", "button"],
  ["Save", "Ahorrar", "finance"],
  ["Read the <0>docs</0> now", "Lee la <0>documentación</0> ahora"],
  ["Broken {name}", "Roto {name"],
  ["Home", "Inicio"],
  ["{count, plural, one {# item} other {# items}} in cart", "{count, plural, one {# artículo} other {# artículos}} en el carrito", "cart"],
);

function init(extra: Parameters<typeof initializeGenericTranslation>[0] = {}) {
  initializeGenericTranslation({
    defaultLocale: "en",
    locales: ["es", "fr"],
    loadTranslations: async (locale) => (locale === "es" ? es : {}),
    ...extra,
  });
}

describe("getGenericTranslation / t", () => {
  it("looks translations up by hash and formats ICU", async () => {
    init();
    const t = await getGenericTranslation("es");
    expect(t.locale).toBe("es");
    expect(t("Hello {name}", { name: "Ada" })).toBe("Hola Ada");
    const plural = "You have {count, plural, one {# message} other {# messages}}.";
    expect(t(plural, { count: 1 })).toBe("Tienes 1 mensaje.");
    expect(t(plural, { count: 5 })).toBe("Tienes 5 mensajes.");
  });

  it("uses $context as part of the key and strips $-metadata from values", async () => {
    init();
    const t = await getGenericTranslation("es");
    expect(t("Save", { $context: "button" })).toBe("Guardar");
    expect(t("Save", { $context: "finance", $id: "bank.save" })).toBe("Ahorrar");
    expect(t("Save")).toBe("Save"); // no context => different hash => source
  });

  it("falls back to the formatted source when a translation is missing", async () => {
    init();
    const t = await getGenericTranslation("es");
    expect(t("Goodbye {name}", { name: "Ada" })).toBe("Goodbye Ada");
    const fr = await getGenericTranslation("fr");
    expect(fr("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
  });

  it("falls back to the source when the translation is malformed, and to raw text when both are", async () => {
    init();
    const t = await getGenericTranslation("es");
    expect(t("Broken {name}", { name: "x" })).toBe("Broken x");
    expect(t("Unclosed {name", { name: "x" })).toBe("Unclosed {name");
  });

  it("strips tags unless a tag function is given", async () => {
    init();
    const t = await getGenericTranslation("es");
    expect(t("Read the <0>docs</0> now")).toBe("Lee la documentación ahora");
    expect(t("Read the <0>docs</0> now", { 0: (chunks: string) => `<a href="/docs">${chunks}</a>` })).toBe(
      'Lee la <a href="/docs">documentación</a> ahora',
    );
  });

  it("does not load or translate for the default locale", async () => {
    const loader = vi.fn(async () => es);
    init({ loadTranslations: loader });
    const t = await getGenericTranslation("en");
    expect(t("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
    expect((await getGenericTranslation())("Home")).toBe("Home");
    expect(loader).not.toHaveBeenCalled();
  });

  it("defaults to the context locale and falls back for unsupported ones", async () => {
    init();
    expect(await withLocale("es", async () => (await getGenericTranslation())("Home"))).toBe("Inicio");
    const t = await getGenericTranslation("de");
    expect(t.locale).toBe("en");
    expect((await getGenericTranslation("es-MX")).locale).toBe("es");
  });

  it("works without initializeGenericTranslation (source passthrough)", async () => {
    const t = await getGenericTranslation();
    expect(t("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
  });

  it("exposes the loaded map through getTranslations", async () => {
    init();
    expect(await getTranslations("es")).toEqual(es);
    expect(await getTranslations("en")).toEqual({});
  });
});

describe("msg / getMessages", () => {
  it("registers messages once and renders them through t()", async () => {
    init();
    const HELLO = msg("Hello {name}");
    const SAVE = msg("Save", { context: "button", id: "actions.save" });
    msg("Hello {name}"); // duplicate
    expect(getMessages()).toHaveLength(2);
    expect(getMessages().map((m) => m.source)).toEqual(["Hello {name}", "Save"]);
    expect(SAVE).toMatchObject({ source: "Save", context: "button", id: "actions.save", hash: h("Save", "button"), dataFormat: "ICU" });
    expect(`${HELLO}`).toBe("Hello {name}");

    const t = await getGenericTranslation("es");
    expect(t(HELLO, { name: "Ada" })).toBe("Hola Ada");
    expect(t(SAVE)).toBe("Guardar");
    expect(t(SAVE, { $context: "finance" })).toBe("Ahorrar");
    expect((await getGenericTranslation("en"))(SAVE)).toBe("Save");
  });
});

describe("getDictionary", () => {
  const dictionary = {
    nav: { home: "Home", deep: { greeting: "Hello {name}" } },
    actions: { save: ["Save", { context: "button" }] as [string, { context: string }] },
    cart: { items: ["{count, plural, one {# item} other {# items}} in cart", { context: "cart" }] as [string, { context: string }] },
    untranslated: "Only in English",
  };

  it("resolves dot paths, contexts and values", async () => {
    init({ dictionary });
    const d = await getDictionary("es");
    expect(d("nav.home")).toBe("Inicio");
    expect(d("nav.deep.greeting", { name: "Ada" })).toBe("Hola Ada");
    expect(d("actions.save")).toBe("Guardar");
    expect(d("cart.items", { count: 1 })).toBe("1 artículo en el carrito");
    expect(d("cart.items", { count: 3 })).toBe("3 artículos en el carrito");
    expect(d.locale).toBe("es");
  });

  it("falls back to source text, and to the id for unknown paths", async () => {
    init({ dictionary });
    const d = await getDictionary("es");
    expect(d("untranslated")).toBe("Only in English");
    expect(d("nope.missing")).toBe("nope.missing");
    expect(d("nav")).toBe("nav");
    expect(d.has("nav.home")).toBe(true);
    expect(d.has("nav")).toBe(false);
    const en = await withLocale("en", () => getDictionary());
    expect(en("cart.items", { count: 2 })).toBe("2 items in cart");
  });

  it("loads a dictionary from a JSON file path and lists its entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "generic-translation-dict-"));
    const file = join(dir, "dictionary.json");
    writeFileSync(file, JSON.stringify(dictionary));
    init({ dictionary: file });
    expect((await getDictionary("es"))("actions.save")).toBe("Guardar");
    expect(getDictionaryEntries()).toContainEqual({ id: "actions.save", source: "Save", context: "button", hash: h("Save", "button") });
    expect(getDictionaryEntries()).toHaveLength(5);
  });
});
