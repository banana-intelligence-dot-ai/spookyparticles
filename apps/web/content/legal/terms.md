# Spooky Particles Terms of Service

Last updated: 9 December 2026

## Summary

Spooky Particles (spookyparticles.com) is a service from Banana Intelligence LLC. It maps your Vercel projects, schedules, domains and deployments, alongside GitHub repositories and Actions runs. It reads by default; its writes start the fix workflow and the backup workflow on GitHub, in repositories where you add them. Optional Gmail bills and renewals can provide spend figures. It is a beta, so it is provided as-is. You must be allowed to connect each account you connect. Our liability is capped. You can stop using it and delete your data at any time. By using the Service you agree to these Terms and to our [Privacy Policy](/privacy).

## 1. Who we are and what this covers

The Service is provided by Banana Intelligence LLC ("Banana Intelligence", "we", "us"). "Service" means the Spooky Particles website, app, API, MCP server and any related tools. "You" means the person using it, and any company you use it for.

If you use the Service for a company, you confirm you can bind that company to these Terms.

## 2. Eligibility

You must be 18 or older. The Service is not for children.

## 3. Your account

Keep your sign-in secure. You sign in with GitHub, Vercel or Google. You are responsible for activity on your account. Tell us at hello@spookyparticles.com if you think it was accessed without permission.

## 4. What the Service does today (beta)

In this release the Service:

- optionally reads Gmail for bills and renewals, by request only, with the read-only scope
- reads repository metadata, deployments and Actions runs on GitHub repositories you pick, through a GitHub App; its one write permission starts workflows in repositories where you add them: the fix workflow, and a backup workflow if you set one up
- reads Vercel projects, deployments, domains and schedules through an integration with Vercel's read scopes on projects you pick, or through an access token you paste; for a pasted token, our software enforces read-only access through GET requests and one read-only request history query
- records check-ins from scheduled jobs you or your agent create, and sends alerts by email or to an ntfy topic, Slack webhook or Microsoft Teams webhook you add
- builds an inventory, a cost ledger and findings, and shows a result card
- serves data to your coding agents through an API and MCP endpoint, with keys that can read, or read and report back on findings

Its changes to your accounts are starting the fix workflow and the backup workflow on GitHub, in repositories where you add them. It never deletes anything of yours. Later releases may add actions. Each action will need your approval, one action at a time, and these Terms will apply to them.

The Service is in beta. Features can change, break or be removed. Access may be limited by invitation.

## 5. You must be authorized

When you connect an inbox or account, you confirm that:

- it is yours, or you have permission from its owner to connect it
- connecting it does not break any law, contract, employer policy or provider rule
- you have the right to let us process the data in it as described in our Privacy Policy

This matters most for **work and employer inboxes**. Your employer may own that mail and may forbid third-party tools. Connect a work inbox only if you are allowed to. You are responsible for any claim that comes from connecting an account you were not authorized to connect.

You also agree to follow the terms of Google, GitHub, Vercel and any other provider you connect. Tokens you paste must be tokens you are allowed to create and use. Vercel access tokens have no read-only scope: each scope can read and write. Our software enforces read-only access.

## 6. Your data

You keep all rights in your data. You give us a limited license to process it only to run the Service for you, as described in the Privacy Policy. This includes our use of subprocessors.

We handle Google user data under the Google API Services User Data Policy, including Limited Use. See the Privacy Policy, section 5.

You can export your data as JSON at any time. You can delete connections or your account at any time. Deletion timelines are in the Privacy Policy.

## 7. Acceptable use

Do not:

- connect accounts you are not authorized to connect
- break the law or someone else's rights
- try to break, probe or overload the Service, or get around rate limits or access controls
- scrape the Service, or use it to build a competing product, beyond normal API use
- reverse engineer the Service, except where the law allows
- use the Service to attack, spam or harm other people or systems
- upload malware or content you have no right to upload
- resell or share your access in a way we did not agree to
- share result cards in a way that exposes someone else's private data

We may suspend access if you break these rules or put the Service or others at risk. We will try to tell you why.

## 8. Costs and findings

The Service may show costs and renewals from optional Gmail bills. These are figures extracted from your own emails. They can be wrong or out of date. Models can misread a message. Providers can change prices.

We give no warranty that a figure is accurate, complete or achievable. Check a figure against your provider before you rely on it. You decide what to cancel, change or pay. Nothing here is financial, tax or legal advice.

## 9. Beta, as-is, no warranty

THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE" DURING BETA. TO THE FULLEST EXTENT THE LAW ALLOWS, WE DISCLAIM ALL WARRANTIES, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, ACCURACY AND NON-INFRINGEMENT. WE DO NOT PROMISE THE SERVICE WILL BE UNINTERRUPTED, ERROR-FREE OR SECURE, OR THAT DATA WILL NEVER BE LOST. Keep your own records of anything important.

Some places do not allow some of these limits, so they may not apply to you.

## 10. Limit of liability

TO THE FULLEST EXTENT THE LAW ALLOWS:

**(a)** Banana Intelligence is not liable for indirect, incidental, special, consequential or punitive damages, or for lost profits, revenue, data, goodwill or business, even if we were told they could happen.

**(b)** Our total liability for all claims about the Service or these Terms is limited to the **greater of (i) the fees you paid us in the 12 months before the event that gave rise to the claim, or (ii) 100 US dollars.**

**(c)** These limits apply to everything the Service does or fails to do. That includes actions the Service takes in your connected accounts on your behalf in later releases, which you approve one action at a time, and any result of those actions, whether or not you relied on our figures or findings. Approving an action means you accept responsibility for choosing it.

**(d)** These limits do not cover liability that cannot be limited by law, such as for fraud or willful misconduct. If you are a consumer, your local law may give you rights that these limits cannot reduce.

## 11. Indemnity

If you are using the Service for a business, you will cover losses from claims caused by your breach of Section 5 or 7, or by your data. We will tell you about the claim promptly and let you help defend it. This section does not apply to consumers where the law forbids it.

## 12. Fees

The beta is free unless we tell you otherwise in writing. If we add paid plans, we will show the price before you pay. Paid plans may have their own terms. Fees paid are generally not refundable except where the law requires it or we say so.

## 13. Our property

We own the Service, its software, design and brand. We give you a limited, revocable, non-transferable right to use it under these Terms. If you send feedback, we may use it without owing you anything.

## 14. Third-party services

The Service depends on providers such as Google, GitHub and Vercel. We do not control them. They can change or end access. We are not responsible for their services, outages, or terms.

## 15. Termination

You can stop using the Service and delete your account at any time.

We can suspend or end your access if you break these Terms, if the law requires it, or if we end the beta or the Service. Where we can, we will give notice and time to export your data.

When access ends, Section 5 (your confirmations), 8, 9, 10, 11, 13, 17 and 18 continue to apply. Data is deleted on the timelines in the Privacy Policy.

## 16. Changes

We may update these Terms. If a change is material, we will tell you in the product or by email before it takes effect. If you keep using the Service after that date, you accept the update. If you do not agree, delete your account.

## 17. Governing law and disputes

These Terms are governed by the laws of the State of Delaware, United States, without regard to conflict of law rules. Courts located in Delaware have exclusive jurisdiction, and you and we consent to them, except where your local consumer law says otherwise.

## 18. General

These Terms and the Privacy Policy are the whole agreement between you and us about the Service. If a part is unenforceable, the rest stays in force. Not enforcing a right is not giving it up. You may not transfer these Terms without our consent. We may transfer them in a merger or sale. Neither side is liable for delays caused by events outside its control.

## 19. Contact

Banana Intelligence LLC
131 Continental Dr, Suite 305, Newark, DE 19713, US
Email: hello@spookyparticles.com
