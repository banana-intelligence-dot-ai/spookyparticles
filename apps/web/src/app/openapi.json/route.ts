import { discoveryGet } from "@/lib/discovery/http";
import { openApiDocument } from "@/lib/discovery/openapi";

export const GET = discoveryGet(openApiDocument);
