# Product Hunt kit

One command renders the gallery (trace, strip, scan, agents.md) and the thumbnail from the live site.

```
node scripts/ph-kit/render.mjs --out <dir> [--config scripts/ph-kit/slides.json] [--site https://spookyparticles.com]
```

Run it on the Agent Mac after a change is merged and live. It reads the live site, so a render shows only what is deployed. Use `--site <preview url>` to render a preview.

Slide 3 (the first-run card) returns only if a public, signed-out page shows that card with real data. Accounts never go into scripts.
