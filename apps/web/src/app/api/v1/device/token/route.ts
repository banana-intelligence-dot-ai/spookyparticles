/** Agent sign-in, step 3: no auth. The script polls with its deviceCode; once approved it gets its key, once. Optional `wait` (0 to 25 s) holds the answer. */
import { deviceHandlers } from "@/lib/device-auth-db";
import { api } from "@/lib/http";

/** A long poll holds up to 25 s; never let the function run past 30. */
export const maxDuration = 30;

export const POST = api((req) => deviceHandlers.token(req));
