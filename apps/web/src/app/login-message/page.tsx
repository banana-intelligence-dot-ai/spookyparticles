import { Suspense } from "react";
import Link from "next/link";
import { PageHeader, buttonStyles } from "@/components/ui";

export const metadata = { title: "Login unavailable", description: "This login was not added." };

type Props = { searchParams: Promise<{ message?: string }> };

export default function LoginMessagePage(props: Props) {
  return <main className="mx-auto max-w-xl px-4 py-12 sm:py-20">
    <PageHeader title="Login unavailable" lede={<Suspense fallback="Start again from Settings."><Reason {...props} /></Suspense>} />
    <Link href="/app/settings" className={buttonStyles.secondary}>Settings</Link>
  </main>;
}

async function Reason({ searchParams }: Props) {
  const { message } = await searchParams;
  return message === "cookie_too_large"
    ? "This login is too large for your browser cookie. Nothing was saved. Try again from Settings."
    : "Start again from Settings.";
}
