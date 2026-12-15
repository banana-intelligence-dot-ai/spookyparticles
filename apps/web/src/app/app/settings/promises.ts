export const PROMISES = {
  // All providers, under Settings.
  accounts: "Read only toward your accounts; nothing is ever deleted on them.",
  // Vercel integration.
  vercelScope: "Vercel sets what this can read, and you pick the projects.",
  // Vercel token access.
  vercelRead: "Vercel cannot make a token read-only, so read-only is enforced in our code.",
  // Vercel project data.
  vercelValues: "Vercel includes environment variable values in its project response; they are dropped in memory and never stored or logged.",
  // Vercel token storage.
  vercelToken: "The token is encrypted at rest. To revoke, delete it at Vercel; revoking here wipes our copy.",
  // GitHub scope.
  githubScope: "Metadata and deployments, read.",
  // Gmail scope.
  gmailScope: "One scope, gmail.readonly.",
  // Vercel token access, as master worded it.
  vercelRole: "Vercel tokens cannot be made read-only; they carry your role.",
  vercelGet: "So read-only is enforced on our side: the code that holds this token sends GET requests plus one read-only query of request history to see whether schedules ran, and it keeps projects, deployments and domains.",
  vercelSchedule: "Read-only in code: GET plus one schedule-history query.",
  // Cloudflare token access and storage.
  cloudflareLead: "Spooky only reads.",
  cloudflareEdit: "A token with any Edit permission is refused when Cloudflare shows it, and the code that holds this token sends GET requests only.",
  cloudflareRefuse: "A read-only token; Spooky refuses one that can edit.",
  cloudflareToken: "The token is encrypted at rest. To revoke, delete it at Cloudflare; revoking here wipes our copy.",
  // Sign-in methods.
  signIn: "Any of these signs you in to this same account.",
  // Daily digest consent.
  digest: "One email each morning. Off unless you turn it on.",
  // Account export.
  download: "Tokens and secret values are never in it.",
  // All providers, empty state.
  empty: "Access is read-only, and you can revoke it here.",
  // Stopped projects.
  stopped: "Nothing is deleted, and you can turn it back on here.",
  // GitHub, Gmail and Vercel connection notice.
  connected: "Read-only.",
  // Alert channels.
  channels: "Stored encrypted, shown masked, removable here.",
  // ntfy topics.
  ntfy: "Anyone who knows this topic can read your alerts on ntfy.sh, so use a long random one and keep it private.",
  // Google sign-in.
  google: "Connecting an inbox adds its Google account here on its own.",
  // Public fix feed.
  feed: "Anonymous. Each row is only a time, the kind of break and how long the fix took, like Nov 14 · 10:09 · Deploy failed · 10 min. Never a project, repo, name or error. Turn it off any time.",
  // Product email consent.
  marketing: "Occasional emails about new features. Off unless you turn it on. Unsubscribe any time.",
} as const;
