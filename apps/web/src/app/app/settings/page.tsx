import { Suspense } from "react";
import { connection } from "next/server";
import { SettingsView } from "./settings-view";
import { vercelIntegrationConfig, vercelSignInConfig } from "@/lib/env";
import { connectionProviderAvailable } from "@/lib/connections";

export const metadata = { title: "Settings" };

export default function SettingsPage() {
  const integrationEnabled = Boolean(vercelIntegrationConfig());
  const vercelSignInEnabled = Boolean(vercelSignInConfig());

  return (
    <div className="max-w-5xl">
      <Suspense fallback={<p className="text-[14px] text-fg-3">Loading…</p>}>
        <SettingsContent integrationEnabled={integrationEnabled} vercelSignInEnabled={vercelSignInEnabled} />
      </Suspense>
    </div>
  );
}

async function SettingsContent({ integrationEnabled, vercelSignInEnabled }: { integrationEnabled: boolean; vercelSignInEnabled: boolean }) {
  await connection();
  let netlifyAvailable = false;
  try {
    netlifyAvailable = await connectionProviderAvailable("netlify");
  } catch {
    netlifyAvailable = false;
  }

  return <SettingsView integrationEnabled={integrationEnabled} vercelSignInEnabled={vercelSignInEnabled} netlifyAvailable={netlifyAvailable} />;
}
