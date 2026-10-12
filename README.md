# RealtyBooks AI

React bookkeeping app for real estate agents and loan officers. It records income and expenses, organizes business accounts, attaches receipts or invoices, and shows cash basis summaries.

## Local setup

1. Run `npm install`.
2. Copy `.env.example` to `.env.local` and set the Supabase project URL and publishable key. Never put a service-role key or database password in a `VITE_` variable.
3. Apply `supabase/migrations/202610060001_initial.sql` in the Supabase SQL Editor.
4. In Supabase Authentication URL settings, add your local and deployed origins to the redirect allow list.
5. Run `npm run dev`.

Without Supabase settings, the app shows a read-only demo with sample entries. Live financial records require Supabase.

## Deployment

Build with `npm run build`; publish `dist` as a static site. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in the hosting service. Configure custom SMTP for Supabase Auth with Resend, and verify the sending domain in Resend with Cloudflare DNS. Keep secret keys out of this repository and the browser build.

The original ChatGPT Site uses browser-local storage. Its records do not automatically move to this database. Export a backup from that Site before any migration; import tooling is a separate step.

## Banking and Plaid

Each account can import a bank CSV or text-based PDF statement. Review the extracted rows before saving. Bank activity is stored separately from book entries; match a bank row to one or more book entries, including a net commission deposit matched to gross commission, broker split, and broker fees. Enter the statement beginning and ending balances to finish a monthly reconciliation when all bank rows are matched and the cleared difference is zero.

Plaid Link uses server-only Railway variables listed in `.env.example`. `PLAID_ENV=sandbox` connects only test institutions. Do not put Plaid or Supabase server secrets in any `VITE_` variable. The server validates the user's Supabase session, encrypts Plaid access tokens with the 32-byte hex `BANK_TOKEN_ENCRYPTION_KEY`, and stores them in a table inaccessible to browser users. Production bank connections require Plaid Transactions approval and a registered OAuth redirect URI.

## Guided bookkeeping release

Apply `supabase/migrations/202610110004_assistant.sql` before deploying this version. It adds profession profiles, saved documents, atomic review/matching, an audit history, and statement protection. Run `npm test` and `npm run build` before release.

- **Overview / Review:** a short inbox of bank activity and documents. Merchant history and rules suggest categories, with optional AI suggestions. Every posting is approved by the user. Equal-amount matches remain choices; they are never silently selected.
- **Documents:** upload a PDF or photo, or use the phone camera. OpenAI reads receipts and commission statements into a strict schema. Original files remain private in Supabase. Unknown amounts remain blank. Users edit and approve the result, attach a receipt to an existing expense, or match a new entry to bank activity. File hashes prevent re-uploading the same document. AI inputs use `store:false`; provider data policies still apply.
- **Accounts:** background Plaid sync runs on startup and checks every 15 minutes for connections due for a six-hour sync. Disable Railway Serverless/sleep for uninterrupted scheduling. Database leases prevent competing manual/background refreshes. Cursor updates and imported rows commit together. Pending transactions are skipped; changes/removals are staged for user review without rewriting finalized amounts.
- **Statements:** CSV imports work without AI. PDF/image statement reading with AI extracts dates, balances, and signed bank activity. Review all extracted rows and possible duplicates before import. Text PDF parsing remains available when AI is unconfigured. Credit-card statement balances are signed liabilities (amount owed is negative). Continue from the previous statement; finish only when matched and balanced. Reopening a completed statement records an audit event.
- **Profession:** choose Realtor, Loan officer, or both in setup or Settings; forms show relevant income and expense categories. Transfers/personal money reconcile without changing business profit.

Set `OPENAI_API_KEY` privately in Railway and optionally `OPENAI_MODEL` (default `gpt-4.1`, a model supporting PDF/image inputs and structured outputs). No AI key is sent to the browser. Without it, documents still upload and accept manual entry, while AI actions report that setup is needed. AI requests require a Supabase session, enforce file ownership and a 10 MB limit, and are limited to 30 requests per user per hour per server instance. Existing Plaid Sandbox connections remain test connections until Production access is configured.

AI never posts entries, changes balances, accepts a reconciliation, invents a business purpose, or decides tax deductibility. PostgreSQL checks all monetary totals and ownership when approved actions are saved. Run the database tests with PGlite; tests use an isolated temporary database and do not touch production records.
