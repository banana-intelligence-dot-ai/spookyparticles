/** Optional limit for a connection read. An empty request uses the default. */
export function readLimitInput(body: unknown): number | undefined {
  const limit = body && typeof body === "object" && "limit" in body ? body.limit : undefined;
  return typeof limit === "number" && Number.isFinite(limit) ? limit : undefined;
}
