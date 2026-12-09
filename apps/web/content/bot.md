# Spooky Particles monitor

Spooky checks sites its users ask it to watch. Every request it sends carries the same two marks, so you can leave Spooky out of your visit counts.

## How to spot it

```text
User-Agent: SpookyParticles-Monitor/1.0 (+https://spookyparticles.com/bot)
X-Spooky-Monitor: 1
```

Match on `X-Spooky-Monitor: 1`, or on `SpookyParticles-Monitor` in the User-Agent. Requests come from cloud servers with no fixed address, so filter by these marks, not by IP.

## What it sends

- **Uptime:** one GET of the site's main address, about every 5 minutes.
- **Page checks:** one GET of a page the owner chose, on the schedule the owner set.
- **Sitemap checks:** the sitemap and a small rotating sample of its pages, about every 6 hours.
- **Exposed key check:** the main page and its own scripts, read as text to look for leaked keys, after a new deploy and at least weekly.
- **Page reads for agents:** one GET of a page when the owner's agent asks Spooky to read it.

Every request is a plain GET over HTTPS. Spooky never posts forms, signs in or runs a page's scripts.

## Will it show up in my analytics?

Script-based analytics (Vercel Web Analytics, Google Analytics, Plausible and the like) count a visit only when the page's script runs. Spooky never runs scripts, so it never shows up there.

Counts made on the server do see it: server logs, middleware counters, and any visit count your own code keeps. Skip a request in those when it has `X-Spooky-Monitor: 1`.

```ts
if (request.headers.get("x-spooky-monitor") === "1") return; // not a visit
```

## Stop or slow it

The site's owner controls every check from their Spooky account or their agent: pause it, change how often it runs, or remove it. If Spooky is checking a site you own and you did not set it up, write to hello@spookyparticles.com with the address and we will stop it.
