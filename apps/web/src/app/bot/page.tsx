import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

export const metadata: Metadata = {
  title: "Spooky Particles monitor: User-Agent and header",
  description:
    "Every request Spooky Particles sends carries the User-Agent SpookyParticles-Monitor/1.0 and the header X-Spooky-Monitor: 1, so you can leave it out of visit counts.",
  alternates: { canonical: "/bot" },
};

/** Source text in content/bot.md. The strings must match MONITOR_USER_AGENT and MONITOR_HEADER in lib/net-safety. */
export default function BotPage() {
  const md = readFileSync(path.join(process.cwd(), "content/bot.md"), "utf8");
  return <LegalPage markdown={md} />;
}
