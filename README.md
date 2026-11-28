# Simply Brewed – Shift Sales & Deposit Reconciliation

Staff photograph the **end-of-shift report** and the **bank deposit slip** in an Android app. The server reads them with Google Cloud Vision, checks the figures, links both documents to one shift record and reconciles the expected cash against the bank-validated amount. Administrators manage everything and review exceptions in a website.

| Part | Where | What it does |
|---|---|---|
| **Admin website** | `apps/admin` → GitHub Pages | Shift records & exceptions, review with reasons, submission log, bulk sample upload & accuracy, bank slip formats, settings (carts, shifts, bank accounts by weekday, holidays, logins, rules), CSV export |
| **Staff app** | `apps/staff` → Android APK (Capacitor), also on the web at `/staff/` | Sign in per cart, two buttons, camera, on-phone photo check, result & status |
| **Database** | `supabase/migrations` | Tables, one-active-document-per-shift and duplicate-slip rules, audit log, row-level security, private photo storage |
| **Server** | `supabase/functions` | `process-document` (OCR, parsing, duplicates, linking, reconciliation; holds the Vision key), `admin-users` (logins) |
| **Shared logic** | `src/lib`, `src/backend` | Amount/date parsing, report & slip rules, bank formats, reconciliation, deadlines, photo quality, duplicate detection. Used by the apps, server and tests. |

**Setup:** see [SETUP.md](SETUP.md). Background and costs: [docs/REVIEW_AND_ARCHITECTURE.md](docs/REVIEW_AND_ARCHITECTURE.md).

## Development
```bash
npm ci
```
```bash
npm test                 # unit tests: parsing, reconciliation, server processing
```
```bash
npm run build            # builds dist/admin and dist/staff
```
```bash
npm run test:ui          # end-to-end browser test against an in-memory database (needs Playwright)
```
GitHub Actions run the tests, publish the admin website, build the Android APK and deploy the database and server functions on every push to `main`.

The original Phase 1 test tool still runs locally with `npm start` (no database needed).

## Controls built in
- One active report and one active slip per cart + shift date + shift, enforced by the database; rejected photos never take the slot.
- The deposit amount is read only from bank-printed validation anchors, never by looking for the expected number. Ambiguous readings go to review.
- The same slip (identical photo, reference number or bank validation date/time/amount) cannot be used for two shifts.
- Deposit account must match the account assigned for the shift's weekday.
- Original photos and OCR results cannot be changed or deleted; every change is in the audit log; reviews need a reason.
- Cart logins see only their own carts; bank account numbers are visible to administrators only.
