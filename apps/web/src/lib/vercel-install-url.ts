export function vercelInstallStartUrl(ref?: string): string {
  return `/api/connect/vercel/start${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;
}
