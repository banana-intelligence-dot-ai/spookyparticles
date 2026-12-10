/** Edge cache of GET /api/v1/public/fixes, in seconds. The public pages say how long a response can be cached; claims.txt ties that number to these. */
export const PUBLIC_FIXES_S_MAXAGE = 60;
export const PUBLIC_FIXES_SWR = 300;
export const PUBLIC_FIXES_CACHE_CONTROL = `public, max-age=0, s-maxage=${PUBLIC_FIXES_S_MAXAGE}, stale-while-revalidate=${PUBLIC_FIXES_SWR}`;
/** The longest a response can be served from cache, in minutes. */
export const publicFixesMaxCacheMinutes = (): number => (PUBLIC_FIXES_S_MAXAGE + PUBLIC_FIXES_SWR) / 60;
