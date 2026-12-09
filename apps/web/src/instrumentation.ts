import { assertE2EAllowed } from "@/lib/auth-e2e";

/** Server start. Refuses to boot with SPOOKY_E2E=1 anywhere production-like (src/lib/auth-e2e.ts). */
export function register() {
  assertE2EAllowed(process.env);
}
