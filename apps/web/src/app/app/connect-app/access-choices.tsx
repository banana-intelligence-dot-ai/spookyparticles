"use client";
import { useEffect, useState } from "react";
import { buttonStyles } from "@/components/ui";

type Access = "read" | "write";
export function AccessChoices({ strict }: { strict: boolean }) {
  const [access, setAccess] = useState<Access>("read");
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const choices: { value: Access; title: string; words: string }[] = [
    { value: "read", title: "Read", words: strict
      ? "Claude can look at your projects, checks, and alerts, mark a problem as being worked on, and check whether a fix worked. It can't change your setup."
      : "See projects, check-ins, and alerts." },
    { value: "write", title: "Read and write", words: strict
      ? "Claude can also add, change, and stop checks, turn a check's public page on or off, start your fix job, send a test alert, and change your alert settings. It can't delete your account or disconnect anything."
      : "Also create, change, and remove check-ins, monitors, expirations, and alert channels, acknowledge alerts, and disconnect accounts." },
  ];
  return <>
    <fieldset className="space-y-3 text-[14px] text-fg">
      <legend className="mb-3 font-medium">Access</legend>
      {choices.map((choice) => <label key={choice.value} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border p-3 ${access === choice.value ? "border-fg bg-raised" : "border-line-2 hover:border-fg-3"}`}>
        <input type="radio" name="access" value={choice.value} defaultChecked={choice.value === "read"} onChange={() => setAccess(choice.value)} />
        <span><strong>{choice.title}</strong><br />{choice.words}</span>
      </label>)}
    </fieldset>
    <p className="text-[14px] text-fg-2">Access lasts 90 days. End it on the Agents page with Revoke.</p>
    <p className="text-[14px] text-fg-2">Only approve if you just started this in Claude.</p>
    <div className="flex flex-wrap gap-3">
      <button className={buttonStyles.primary} type="submit" name="choice" value="approve">{ready ? access === "read" ? "Approve read only" : "Approve read and write" : "Approve"}</button>
      <button className={buttonStyles.secondary} type="submit" name="choice" value="cancel">Cancel</button>
    </div>
  </>;
}
