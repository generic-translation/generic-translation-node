import { hashSourceSync } from "@generic-translation/core";

export interface MsgOptions {
  /** Disambiguating context; part of the hash. */
  context?: string;
  /** Optional stable id (not part of the hash). */
  id?: string;
}

/** A message registered with `msg()`. Pass it to `t()` wherever a string is accepted. */
export interface RegisteredMessage {
  readonly source: string;
  readonly context?: string;
  readonly id?: string;
  readonly hash: string;
  readonly dataFormat: "ICU";
  toString(): string;
}

const registry = new Map<string, RegisteredMessage>();

/**
 * Mark an ICU message at module scope so it can be collected (`getMessages()`),
 * pre-translated, and later rendered with `t(message, values)`.
 *
 *     const WELCOME = msg("Welcome back, {name}!", { context: "dashboard header" });
 *     // later, inside a request:
 *     t(WELCOME, { name });
 */
export function msg(message: string, options: MsgOptions = {}): RegisteredMessage {
  const context = options.context || undefined;
  const hash = hashSourceSync({ source: message, context });
  const existing = registry.get(hash);
  if (existing && (existing.id !== undefined || options.id === undefined)) return existing;
  const registered: RegisteredMessage = Object.freeze({
    source: message,
    ...(context ? { context } : {}),
    ...(options.id ? { id: options.id } : {}),
    hash,
    dataFormat: "ICU" as const,
    toString: () => message,
  });
  registry.set(hash, registered);
  return registered;
}

/** Every message registered with `msg()` so far, de-duplicated by hash. */
export function getMessages(): RegisteredMessage[] {
  return [...registry.values()];
}

/** Forget all registered messages (mainly for tests). */
export function clearMessages(): void {
  registry.clear();
}

export function isRegisteredMessage(value: unknown): value is RegisteredMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as RegisteredMessage).source === "string" &&
    typeof (value as RegisteredMessage).hash === "string"
  );
}
