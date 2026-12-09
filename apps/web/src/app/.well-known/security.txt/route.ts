// RFC 9116 security contact. Expires is a fixed date (one year after this shipped), not computed per request;
// renew it before then. No Policy line: there is no /security page.
const EXPIRES = "2027-12-08T23:59:59Z";

const BODY = [
  "Contact: mailto:hello@spookyparticles.com",
  `Expires: ${EXPIRES}`,
  "Preferred-Languages: en",
  "Canonical: https://spookyparticles.com/.well-known/security.txt",
].join("\n") + "\n";

export function GET(): Response {
  return new Response(BODY, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
