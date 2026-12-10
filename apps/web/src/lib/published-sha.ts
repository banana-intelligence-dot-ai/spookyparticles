/**
 * The mirror commit that the install snippets in packages/<name>/README.md pin
 * (scripts/publish-public.sh writes it into the mirror's READMEs). Pages keep `__PUBLISHED_SHA__`
 * in their source text and resolve it from here. An older sha stays valid while it contains the
 * Action; scripts/verify-live.sh checks that after each deploy. Update this value when convenient.
 */
export const PUBLISHED_SHA = "557e803bb2b530790ce3dc436c3249a2bd83a7ed";

export const resolvePublishedSha = (md: string): string => md.replaceAll("__PUBLISHED_SHA__", PUBLISHED_SHA);
