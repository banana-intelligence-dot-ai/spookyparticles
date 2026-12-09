/** Link tags: lowercase letters, digits and hyphens, 2 to 40 characters. */
export const REF_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

export function cleanRef(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  return REF_RE.test(v) ? v : null;
}
