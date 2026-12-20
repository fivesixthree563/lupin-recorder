# Fivesixthree Email Gateway

Netlify hosts the server-side function in `functions/send-report.mjs` and the synthetic test console in `public/index.html`. GitHub Pages continues to serve the original recorder at the repository root. No passwords, recipients or API keys belong in this repository.

## Deploy
Import `fivesixthree563/lupin-recorder` into Netlify with branch `main`. The root `netlify.toml` configures the test command, publish directory and functions.

Set these environment variables in the Netlify project settings (Functions/runtime scope, where scope is available):
- `RESEND_API_KEY`: a sending-only Resend API key scoped to mail.fivesixthree.uk.
- `GATEWAY_LUPIN_TOKEN`: an independent, random key of at least 32 characters, ideally generated on the test console (64 hex characters).
- `GATEWAY_LUPIN_TO`: the authorized destination email address.
- `GATEWAY_LUPIN_LIVE`: keep absent or false until synthetic testing is successful and the use of the external infrastructure for trial data is approved.

Deploy again after saving variables. Open the Netlify site, enter the project key in the test console, and send a test. The email contains two **synthetic** attachments. Check actual inbox receipt before connecting live data.

## API
POST `/.netlify/functions/send-report`, headers:
- Authorization: Bearer <project key>
- X-Gateway-Client: lupin
- Content-Type: application/json

Test body: `{"schema":"fivesixthree-report-v1","kind":"test","submission_id":"a-unique-random-uuid"}`

For approved live projects, use kind report and add title, summary, attachments (array of filename and base64 content; CSV, JSON, PDF and TXT accepted). Each project has its own token, fixed server-configured recipient, optional label and explicit live toggle. For future clients use environment variable prefix GATEWAY_<UPPERCASE_CLIENT_WITH_UNDERSCORES> with suffix _TOKEN, _TO, _LABEL, _LIVE. The default permitted cross-origin browser origin is the existing GitHub Pages origin; set GATEWAY_ALLOWED_ORIGINS to a comma-separated list to add others. Netlify's own origin is also allowed. CLI clients still require authentication.

No attachments are written to a repository or application storage by the function. The providers necessarily process the message and may retain it according to their service policies. Do not use for confidential research data until that handling is approved. Never log tokens, message content or raw provider errors.

The function uses Resend's 24-hour idempotency window. Clients should persist the submission ID and accepted receipt and avoid automatic resends outside that window without verification. Provider acceptance is not a guarantee of inbox delivery. The recorder integration and offline queue will be added after the dummy test is verified.

Run local tests: `node --test netlify/tests/send-report.test.mjs`.
