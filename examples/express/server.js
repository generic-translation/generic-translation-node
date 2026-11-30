import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  formatCurrency,
  formatDateTime,
  formatList,
  formatRelativeTime,
  getDictionary,
  getLocale,
  getLocales,
  getGenericTranslation,
  initializeGenericTranslation,
  genericTranslationExpress,
  tx,
} from "@generic-translation/node";
import { DOCS_LINK, ORDER_COUNT, WELCOME } from "./messages.js";

const here = dirname(fileURLToPath(import.meta.url));

// 1. Configure once at startup.
initializeGenericTranslation({
  defaultLocale: "en",
  locales: ["es", "fr"],
  // Local translation maps: translations/[locale].json, keyed by hash.
  // Generate them with `npx generic-translation translate`, or drop this option and set
  // GENERIC_TRANSLATION_PROJECT_ID to read published translations from the Generic Translation CDN instead.
  translationsDir: join(here, "translations"),
  dictionary: join(here, "dictionary.json"),
  // Translate strings that have no translation yet on demand (needs GENERIC_TRANSLATION_API_KEY).
  runtimeTranslation: Boolean(process.env.GENERIC_TRANSLATION_API_KEY),
});

const app = express();

// 2. Negotiate the locale per request (?locale=, `generic-translation-locale` cookie, Accept-Language).
app.use(genericTranslationExpress());

// 3a. Use req.t directly in handlers.
app.get("/", (req, res) => {
  const { t } = req;
  res.json({
    locale: req.locale,
    welcome: t(WELCOME, { name: "Ada" }),
    orders: t(ORDER_COUNT, { count: 3 }),
    inline: t("Your cart is empty."),
    docs: t(DOCS_LINK, { 0: (chunks) => `<a href="/docs">${chunks}</a>` }),
  });
});

// 3b. ...or anywhere deeper in the call stack, with no request object in sight.
async function buildInvoice(order) {
  const t = await getGenericTranslation();
  const d = await getDictionary();
  return {
    locale: getLocale(),
    title: t("Invoice {number}", { number: order.number }),
    nav: [d("nav.home"), d("nav.orders")],
    save: d("actions.save"),
    total: formatCurrency(order.total, "EUR"),
    issued: formatDateTime(order.issuedAt, { dateStyle: "long" }),
    due: formatRelativeTime(14, "day"),
    items: formatList(order.items),
  };
}

app.get("/invoice", async (_req, res, next) => {
  try {
    res.json(await buildInvoice({ number: "A-1042", total: 1299.5, issuedAt: new Date(), items: ["Keyboard", "Mouse", "Monitor"] }));
  } catch (error) {
    next(error);
  }
});

// 3c. Translate user-generated content at runtime (needs GENERIC_TRANSLATION_PROJECT_ID + GENERIC_TRANSLATION_API_KEY).
app.get("/review", async (_req, res) => {
  res.json({ review: await tx("Great keyboard, the keys feel fantastic.", { context: "product review" }) });
});

// Remember the visitor's choice in the cookie the middleware reads.
app.get("/set-locale/:locale", (req, res) => {
  if (!getLocales().includes(req.params.locale)) return res.status(400).json({ error: "Unsupported locale" });
  res.cookie("generic-translation-locale", req.params.locale, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: "lax" });
  res.redirect("/");
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Listening on http://localhost:${port}`);
  console.log(`Try:  curl -H "Accept-Language: es" http://localhost:${port}/`);
  console.log(`      curl "http://localhost:${port}/invoice?locale=fr"`);
});
