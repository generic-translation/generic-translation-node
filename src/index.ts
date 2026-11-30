export {
  initializeGenericTranslation,
  resetGenericTranslation,
  withLocale,
  getLocale,
  getLocales,
  getDefaultLocale,
  getClient,
  DEFAULT_CACHE_TTL_MS,
} from "./state";
export type {
  GenericTranslationNodeOptions,
  GenericTranslationErrorInfo,
  TranslationMap,
  Dictionary,
  DictionaryLeaf,
  RuntimeMode,
} from "./state";

export { getGenericTranslation, getDictionary, getDictionaryEntries } from "./translate";
export type { TFunction, DFunction, TranslateValues } from "./translate";

export { msg, getMessages, clearMessages } from "./messages";
export type { RegisteredMessage, MsgOptions } from "./messages";

export { tx } from "./runtime";
export type { TxOptions } from "./runtime";

export { getTranslations, preloadTranslations, clearTranslationCache } from "./translations";

export { getRequestLocale, withRequestLocale, LOCALE_COOKIE, LOCALE_QUERY_PARAM } from "./request";
export type { RequestLike, RequestLocaleOptions } from "./request";

export { formatNum, formatCurrency, formatDateTime, formatRelativeTime, formatList } from "./format";

export { genericTranslationExpress, genericTranslationFastify, genericTranslationHono } from "./middleware";
export type {
  GenericTranslationMiddlewareOptions,
  GenericTranslationRequestExtensions,
  GenericTranslationExpressMiddleware,
  GenericTranslationHonoVariables,
  FastifyLike,
  HonoContextLike,
  ExpressLikeResponse,
} from "./middleware";
