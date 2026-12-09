# Expiry warnings

The Check page lists published Vercel Node.js runtime deprecations and the registration dates Vercel returns for its domains. The soonest dates appear first.

## Read expirations

`GET /api/v1/expirations` and the MCP tool `list_expirations` return the same list. A domain registered somewhere else has an unknown date.

## Alerts

Spooky alerts 30, 7 and 1 days before a known date. For an auto-renewing domain, it alerts only 7 and 1 days before the date.

How the whole loop works, from break to green check: [the fix loop](/fix-loop).
