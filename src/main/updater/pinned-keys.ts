import type { PinnedKeys } from "./manifest";

declare const __NB_RELEASE_KEYS__: { keys: Record<string, string>; revoked: string[] } | undefined;

/** Compile-time pinned release keys (injected by scripts/build.mjs from release-keys.json). */
export const PINNED_KEYS: PinnedKeys = Object.freeze(
  typeof __NB_RELEASE_KEYS__ !== "undefined" && __NB_RELEASE_KEYS__
    ? { keys: Object.freeze({ ...__NB_RELEASE_KEYS__.keys }), revoked: Object.freeze([...__NB_RELEASE_KEYS__.revoked]) }
    : { keys: Object.freeze({}), revoked: Object.freeze([]) },
) as PinnedKeys;

export const hasPinnedKeys = (): boolean => Object.keys(PINNED_KEYS.keys).length > 0;
