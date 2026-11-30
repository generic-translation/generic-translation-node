import {
  formatCurrency as coreFormatCurrency,
  formatDateTime as coreFormatDateTime,
  formatList as coreFormatList,
  formatNum as coreFormatNum,
  formatRelativeTime as coreFormatRelativeTime,
} from "@generic-translation/core";
import { getDefaultLocale, getLocale } from "./state";

type Locales = { locales?: string | string[] };

/** Current locale first, default locale as fallback; an explicit `locales` option wins. */
function bind<O extends Locales>(opts: O | undefined): O {
  if (opts?.locales) return opts;
  const current = getLocale();
  const fallback = getDefaultLocale();
  return { ...opts, locales: current === fallback ? [current] : [current, fallback] } as O;
}

/** Format a number in the current locale. */
export function formatNum(value: number, opts?: Parameters<typeof coreFormatNum>[1]): string {
  return coreFormatNum(value, bind(opts));
}

/** Format a currency amount in the current locale. */
export function formatCurrency(value: number, currency: string, opts?: Parameters<typeof coreFormatCurrency>[2]): string {
  return coreFormatCurrency(value, currency, bind(opts));
}

/** Format a date/time in the current locale. */
export function formatDateTime(value: Date | number | string, opts?: Parameters<typeof coreFormatDateTime>[1]): string {
  return coreFormatDateTime(value, bind(opts));
}

/** Format a relative time (`-3, "day"` -> "3 days ago") in the current locale. */
export function formatRelativeTime(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  opts?: Parameters<typeof coreFormatRelativeTime>[2],
): string {
  return coreFormatRelativeTime(value, unit, bind(opts));
}

/** Format a list ("a, b, and c") in the current locale. */
export function formatList(items: string[], opts?: Parameters<typeof coreFormatList>[1]): string {
  return coreFormatList(items, bind(opts));
}
