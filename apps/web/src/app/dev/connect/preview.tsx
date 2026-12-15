"use client";
import { VercelConnect } from "../../app/settings/vercel-connect";

export function VercelConnectPreview() {
  return <VercelConnect open onConnected={() => undefined} onClose={() => undefined} />;
}
