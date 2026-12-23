"use client";
import { useState } from "react";
import { buttonStyles } from "@/components/ui";
import { countClaudeAddressCopied } from "@/lib/analytics/client";
import { CLAUDE_MCP_ADDRESS, CLAUDE_SETUP_STEPS } from "@/lib/claude-setup";

export function ClaudeSetup() {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CLAUDE_MCP_ADDRESS);
      setCopied(true);
      countClaudeAddressCopied();
    } catch {
      setCopied(false);
    }
  };
  return <section className="mb-8">
    <button type="button" aria-expanded={open} aria-controls="claude-setup" className={buttonStyles.secondary} onClick={() => setOpen((value) => !value)}>Use Spooky in Claude</button>
    {open ? <div id="claude-setup" className="mt-4 max-w-xl rounded-xl border border-line-2 bg-raised p-5">
      <p className="text-[14px] text-fg-2">Add this address in Claude:</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <code className="select-text break-all text-[14px] text-fg">{CLAUDE_MCP_ADDRESS}</code>
        <button type="button" className={buttonStyles.secondary} onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <ol className="mt-5 list-decimal space-y-2 pl-5 text-[14px] text-fg-2">
        {CLAUDE_SETUP_STEPS.map((step) => <li key={step}>{step}</li>)}
      </ol>
    </div> : null}
  </section>;
}
