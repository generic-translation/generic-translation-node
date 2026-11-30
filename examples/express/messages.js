import { msg } from "@generic-translation/node";

// Messages declared at module scope: registered once, rendered per request with t().
export const WELCOME = msg("Welcome back, {name}!");
export const ORDER_COUNT = msg("You have {count, plural, =0 {no orders} one {# order} other {# orders}}.");
export const DOCS_LINK = msg("Read the <0>documentation</0> to learn more.", { context: "footer" });
