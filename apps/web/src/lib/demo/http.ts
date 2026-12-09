import { connection } from "next/server";
import { ApiError } from "@/lib/api-error";
import { recordAnonymousAgentUse, recordDemoAgentUse } from "./agent-use";
import { SAMPLE_NOTE } from "./responses";

export const DEMO_CACHE_HEADERS = { "cache-control": "no-store" } as const;

export function anonymousJson(data: unknown, init: ResponseInit = {}) {
  return Response.json(data, {
    ...init,
    headers: { ...DEMO_CACHE_HEADERS, ...(init.headers ?? {}) },
  });
}

export const demoJson = anonymousJson;

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Keyless wrapper: construct the response, then schedule anonymous accounting. */
export function anonymousApi<C = unknown>(handler: Handler<C>, door: Parameters<typeof recordAnonymousAgentUse>[1]): Handler<C> {
  return async (req, ctx) => {
    await connection();
    let response: Response;
    try {
      response = await handler(req, ctx);
    } catch (err) {
      if (err instanceof ApiError) {
        response = anonymousJson({ error: { code: err.code, message: err.message } }, { status: err.status });
      } else {
        console.error("[anonymous api] unhandled", req.method, new URL(req.url).pathname, (err as Error)?.message);
        response = anonymousJson({ error: { code: "internal", message: "Internal error" } }, { status: 500 });
      }
    }
    recordAnonymousAgentUse(req, door);
    return response;
  };
}

/** Isolated demo wrapper: construct the response, then schedule anonymous accounting. */
export function demoApi<C = unknown>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    await connection();
    let response: Response;
    try {
      response = await handler(req, ctx);
    } catch (err) {
      if (err instanceof ApiError) {
        response = demoJson({ demo: true, note: SAMPLE_NOTE, error: { code: err.code, message: err.message } }, { status: err.status });
      } else {
        console.error("[demo api] unhandled", req.method, new URL(req.url).pathname, (err as Error)?.message);
        response = demoJson({ demo: true, note: SAMPLE_NOTE, error: { code: "internal", message: "Internal error" } }, { status: 500 });
      }
    }
    recordDemoAgentUse(req);
    return response;
  };
}
