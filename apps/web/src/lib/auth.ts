/**
 * Sign-in only. Better Auth with Vercel, GitHub and Google, minimal scopes (email and
 * profile). Mailbox and provider access never comes from here: those are
 * connections with their own consent flows (src/app/api/connect).
 *
 * GitHub sign-in uses the GitHub App's own OAuth credentials. GitHub Apps ignore
 * OAuth scopes; the user token can do only what the app's permissions allow, and
 * we use it for one thing beyond sign-in: listing the user's installations of
 * our app (src/lib/github-connect.ts). The app needs the account permission
 * "Email addresses: read" so private emails resolve at sign-in.
 */
import { betterAuth } from "better-auth";
import { APIError, addOAuthServerContext, createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { getDb, schema } from "@/db";
import { track } from "./analytics/server";
import { e2eAuthorizeEndpoints, e2eOAuthOrigin, installE2EFetchRewrite } from "./auth-e2e";
import { appUrl, vercelSignInConfig } from "./env";
import { withSignInFacts } from "./sign-in-notice";
import { holdAuthLogin, rememberLoginInfo } from "./pending-login";

function createAuth() {
  const vercelConfig = vercelSignInConfig();
  // Test-only (src/lib/auth-e2e.ts): null unless SPOOKY_E2E=1, and throws anywhere production-like.
  const e2e = e2eOAuthOrigin(process.env);
  const e2eAuthorize = e2e ? e2eAuthorizeEndpoints(e2e) : null;
  if (e2e) installE2EFetchRewrite(process.env);
  return betterAuth({
    baseURL: appUrl(),
    secret: process.env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      transaction: false,
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    account: {
      // Sign-in tokens are low value (email, profile) but still encrypted at rest.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Never link an existing account implicitly during sign-in, in every environment (preview
        // included): a same-email sign-in with another provider gets account_not_linked instead.
        // Explicit linking from Settings needs the signed-in session, so email is not what joins them.
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        ...(vercelConfig ? { trustedProviders: ["vercel"] } : {}),
      },
    },
    socialProviders: {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? "",
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
        disableDefaultScope: true,
        scope: ["read:user", "user:email"],
        ...(e2eAuthorize ? { authorizationEndpoint: e2eAuthorize.github } : {}),
      },
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID ?? "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
        disableDefaultScope: true,
        scope: ["openid", "email", "profile"],
        prompt: "select_account",
        ...(e2eAuthorize ? { authorizationEndpoint: e2eAuthorize.google } : {}),
      },
      ...(vercelConfig ? {
        vercel: {
          ...vercelConfig,
          disableDefaultScope: true,
          scope: ["openid", "email", "profile"],
          ...(e2eAuthorize ? { authorizationEndpoint: e2eAuthorize.vercel } : {}),
        },
      } : {}),
    },
    databaseHooks: {
      account: { create: { before: async (account, context) => {
        if (context) await holdAuthLogin(account, context);
      } } },
      user: {
        create: {
          // No account on an email the provider did not verify: GitHub can return an unverified primary
          // email, and a stranger must not hold an admin's address. Better Auth sends the person back
          // with ?error=email_unverified.
          before: async (user) => {
            if (user.emailVerified !== true) {
              throw new APIError("FORBIDDEN", { code: EMAIL_UNVERIFIED, message: "The provider has not verified this email." });
            }
          },
          // The first server-side funnel step.
          after: async (user, context) => {
            await track(user.id, "signed_up", { provider: providerFrom(context) });
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/link-social") return;
        if (ctx.body?.idToken) throw new APIError("FORBIDDEN", { message: "Use the provider page to add a login." });
        const session = await getAuthoritativeSessionFromCtx(ctx);
        if (!session) throw new APIError("UNAUTHORIZED", { message: "Sign in again." });
        await addOAuthServerContext({ linkSessionId: session.session.id });
      }),
      // A refused sign-in comes back with ?error=. Add only the way they just tried. The existing account's
      // sign-in ways are never looked up or named: the notice is the same for every account_not_linked.
      after: createAuthMiddleware(async (ctx) => {
        if (!ctx.path.startsWith("/callback")) return;
        const location = ctx.context.responseHeaders?.get("location");
        if (!location || !location.includes("error=")) return;
        const to = withSignInFacts(location, providerFrom(ctx));
        if (to !== location) throw ctx.redirect(to);
      }),
    },
    plugins: [nextCookies()],
    user: { validateUserInfo: async ({ user, source }, context) => {
      if (source.action !== "link-account" || source.method !== "oauth") return;
      await rememberLoginInfo(user);
      const session = await getAuthoritativeSessionFromCtx(context);
      const state = await import("better-auth/api").then(({ getOAuthState }) => getOAuthState());
      if (!session || !state?.link || session.user.id !== state.link.userId || session.session.id !== state.serverContext?.linkSessionId) {
        return { error: "login_unavailable" };
      }
    } },
  });
}

/** The ?error= code a sign-up on an unverified email comes back with (src/lib/sign-in-notice.ts). */
export const EMAIL_UNVERIFIED = "email_unverified";

type HookContext = { path?: string; params?: Record<string, string | undefined>; request?: { url: string } } | null | undefined;

/** context.path is the route template ("/callback/:id"), so the provider comes from the route params, else the real request path. */
function providerFrom(context: HookContext): string | null {
  const fromUrl = context?.request?.url ? new URL(context.request.url).pathname.split("/").pop() : undefined;
  const raw = context?.path?.startsWith("/callback/") ? (context.params?.id ?? fromUrl) : fromUrl;
  return raw && !raw.startsWith(":") ? raw : null;
}

type Auth = ReturnType<typeof createAuth>;
let auth: Auth | undefined;

/** Lazy, so importing this module never touches env or the database. */
export function getAuth(): Auth {
  auth ??= createAuth();
  return auth;
}
