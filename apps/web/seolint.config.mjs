// SEO check on the public pages of the production build. Errors fail the build; warnings only print.
export default {
  host: "https://spookyparticles.com",
  inputs: [".next/server/app"],
  ignore: [
    "_*.html",         // Next.js error shells, not pages
    "app.html",        // the signed-in app, not a search page
    "app/**",
    "dev/**",          // design previews, not public
    "link.html",       // agent sign-in approve page, signed in only
    "how/?slug?.html", // the route template; the real how pages are checked
    "docs/?slug?.html", // the same for docs
    "s/?slug?.html",   // the public status route template is filled at request time
  ],
  rules: {
    // These are served by route handlers, so they are not files in the build folder.
    "site.link.exists": { ignore: ["/setup.md", "/agents.md", "/skill.md", "/llms.txt", "/.well-known/security.txt"] },
    "site.robots": false,   // src/app/robots.ts
    "site.sitemap": false,  // src/app/sitemap.ts
  },
};
