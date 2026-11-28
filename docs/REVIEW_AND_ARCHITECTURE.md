# Simply Brewed – Requirements Review, Architecture and Plan

Prepared 28 Nov 2026. This covers items 1–6 of Section 15 of the brief. Item 7, the OCR proof of concept, is in this repository (see `README.md`).

---

## 1. Summary

* The requirements are sound and the scope is the right size. The hard part is not the app. It is **reliably reading a validated amount from a phone photo and never approving a wrong one**. That is why Phase 1 comes first.
* **Recommended stack:** a mobile web app (PWA) on free static hosting, **Supabase Pro** (Postgres, auth, private storage, server functions), and **Google Cloud Vision**. Estimated cost: **about US$30/month at 30 branches** and **about US$130–160/month at 500 branches**.
* **Decisions needed before Phase 2.** The most important is **§2.1 (combined deposits)**: the brief's one-slip-per-shift model probably does not match how branches actually deposit on weekends and holidays.

---

## 2. Gaps and decisions needed

Ordered by impact. Items marked ⚠ affect the database design and must be settled before Phase 2.

### 2.1 ⚠ One deposit covering several shifts, or one shift split across deposits
The brief assumes one slip per shift and wants a slip used for two shifts treated as a duplicate. In practice, when the bank is closed (Sunday, holidays), staff will often deposit Saturday PM, Sunday AM and Sunday PM together on Monday. They may also deposit the AM and PM cash in one trip.
**Decide one of:**
* **(a) Policy:** one deposit transaction per shift, always. This is simplest and keeps the current design. Staff make several deposit transactions at the counter.
* **(b) Allow allocations:** one slip can cover several shifts. Its amount must equal the sum of their expected deposits. This needs a `deposit_allocations` table. The schema in `docs/schema.sql` is ready for it, but the PoC implements (a).
Also decide whether a shift's cash may be split across two slips (for example, a coin deposit and a note deposit).

### 2.2 ⚠ Accounting rule for the end-of-shift report
The PoC assumes **Total sales = Cash + GCash + Meal stubs + Other + Expenses**, and **Expected deposit = Cash**. This matches the T3 sample: 5,100 + 3,903 + 85 = 9,088, with ₱5,100 deposited. Please confirm:
* Is "Cash" already net of expenses paid from the drawer? (The sample suggests yes.)
* How do the **change fund / cashbox balance** and any cash shortage or overage enter the formula?
* Is any **tolerance** allowed? The PoC uses ₱0.00.
These rules are configuration (`config/poc-config.json → eos`), not code.

### 2.3 ⚠ Staff identity on shared devices
Branches often share one tablet. To record *who* submitted, each staff member needs their own login. Recommendation: username + PIN/password accounts that the administrator creates. Avoid SMS one-time passwords, which cost per message and need a paid SMS provider. Please confirm whether staff have their own phones.

### 2.4 Deposit slip formats need real samples
* BDO rules are built from the "Cash In: / PHP / Host accepted" sample. BDO **teller-validated slips and cash-deposit-machine receipts look different**, so both must be tested.
* **Security Bank rules are placeholders.** The PoC sends every Security Bank slip to manual review until real validated slips are used to calibrate it. The same applies to any other bank.
* Faint dot-matrix validation printing is the biggest accuracy risk. It may need a "photograph closer" instruction or a second close-up photo of the validation strip.

### 2.5 Handwritten vs printed amounts
Google Vision does **not** label text as handwritten or printed. The PoC keeps them apart by trusting only amounts that follow **printed anchors** ("Cash In:", and "PHP" inside the validation block). It also requires **two printed readings that agree** before it auto-accepts. A handwritten "5100" with no anchor is ignored. This is deliberately conservative.

### 2.6 End-of-shift report template
The template is under your control, which is the biggest accuracy lever available. Once Phase 1 shows where OCR struggles, consider:
* Printed labels in a fixed order, with one boxed field per amount (digit "comb" boxes improve handwriting OCR a lot).
* A pre-printed branch code on each branch's pads, and date and AM/PM boxes. Staff should *write* the shift, not circle AM or PM: a circle cannot be read by OCR.

### 2.7 "Matched" is not proof that cash reached the bank
As the brief notes, a matching photo is documentary reconciliation only. The cheapest real control is importing the **bank statement CSV** from BDO and Security Bank online banking (Phase 3+, no API cost). Each matched slip's amount, date and account would then be ticked against an actual credit.

### 2.8 Other gaps
| Topic | Recommendation |
|---|---|
| Overdue rules | Deadline = Nth bank business day after the shift, with a cut-off time; closed weekdays and holidays are configurable per branch. Default: AM shift same day, PM shift next business day by 15:00. Mall bank branches that open on Sundays can be set up as overrides. |
| Holidays | The list is maintained by hand each year (a config table). No paid holiday API is needed. |
| Poor connectivity | Phase 2 should keep a photo on the phone and retry the upload if the network drops. Submission time is server-recorded at receipt, and the photo's capture time is kept separately. |
| Time zone | All business dates use Asia/Manila (UTC+8). |
| Data Privacy Act (RA 10173) | Photos and records hold financial and staff personal data. Document a privacy notice for staff, keep access role-based, and set retention. Vision processes images on Google servers outside the Philippines, so note the cross-border transfer in your privacy documentation. |
| Record retention | Confirm the retention period for these source documents with your accountant (BIR requirements), then set the image retention policy to match. |
| GCash | GCash settlement reconciliation is out of scope. Only cash is reconciled. |
| Corrections | Staff cannot edit. Administrators correct records with a mandatory reason. The old value is kept (superseded, never deleted) and the change is written to the audit log. |
| Unreadable photos | Rejected photos do **not** occupy the shift slot. Only accepted or under-review submissions are "active" (enforced by a partial unique index). |

---

## 3. Recommended architecture

```
 Android phone (PWA in Chrome)                     Supabase (Pro)
 ┌──────────────────────────┐   HTTPS   ┌───────────────────────────────────────┐
 │ camera capture            │ ───────► │ Auth (staff accounts, roles)           │
 │ on-device photo checks    │          │ Storage: private bucket (originals)    │
 │ (blur/dark/glare, no cost)│          │ Postgres: records, constraints, RLS,   │
 │ resize to ~2000px JPEG    │          │   audit triggers   ← source of truth   │
 └──────────────────────────┘          │ Edge Function "process-document"      │
                                        │   holds Google credentials ──────────┼──► Google Cloud Vision
 Admin dashboard (same web app)         │   parse → validate → reconcile        │    (DOCUMENT_TEXT_DETECTION)
                                        │ pg_cron: overdue checks, Sheets export ┼──► Google Sheets API (Phase 3)
                                        └───────────────────────────────────────┘
 Static hosting: Cloudflare Pages (free, commercial use allowed)
```

**Why this stack**
* **Postgres** gives what a financial control needs: real `UNIQUE` constraints that stop two staff submitting simultaneously, transactions, row-level security that restricts staff to their own branches, and triggers for an audit trail that cannot be skipped.
* **Supabase** bundles Postgres, auth, private file storage, server functions and daily backups for one flat fee. It is open source, so you can later move to any Postgres host. There is little lock-in.
* **The parsing code** in this PoC is plain JavaScript with no dependencies. It moves unchanged into a Supabase Edge Function (Deno).
* **A PWA, not a native app:** no Play Store releases, instant updates, and it works on any Android phone or tablet. Camera capture works through the browser.

**Alternatives considered**
* **Base44:** fast for prototypes, but it gives limited control over database-level constraints, triggers, row-level security and secret handling, and it creates platform dependency. It is not recommended for the system of record.
* **Firebase:** Firestore has no relational unique constraints or SQL reporting, so duplicate prevention would rely on application code. It is not recommended.
* **Google Document AI:** higher accuracy on forms, but much more expensive per page. Reconsider only if Vision fails the Phase 1 targets.

---

## 4. Costs (verify before production)

Prices checked Nov 2026. Cloud Vision Document Text Detection: first 1,000 units/month free, then US$1.50 per 1,000 up to 5M. Supabase Pro: US$25/month including 8 GB database, 100 GB file storage, 250 GB bandwidth and daily backups kept 7 days. Storage overage is about US$0.021/GB.

**Photo volume:** branches × 2 shifts × 2 photos × 26 reporting days/month, plus 20% retakes. The PoC's on-phone checks reject bad photos *before* the paid OCR call, so many retakes cost nothing.

| | 30 branches | 100 branches | 500 branches |
|---|---|---|---|
| Photos / month (incl. 20% retakes) | 3,744 | 12,480 | 62,400 |
| Google Vision | **$4.12** | $17.22 | $92.10 |
| Supabase Pro (incl. Micro compute) | $25 | $25 | $25 |
| Larger database compute, if needed | – | – | ~$5–15 |
| Image storage beyond 100 GB | – | – | ~$0–15 (grows over time) |
| Static hosting (Cloudflare Pages) | $0 | $0 | $0 |
| Google Sheets API | $0 | $0 | $0 |
| Domain name | ~$1 | ~$1 | ~$1 |
| **Total / month** | **≈ $30** | **≈ $45** | **≈ $130–160** |

**Storage:** photos resized on the phone to about 2,000 px at JPEG quality 0.88 are about 0.3–0.7 MB each, which stays readable for audit. That is about 1.3–2.6 GB/month at 30 branches and about 20–40 GB/month at 500 branches. Supabase's included 100 GB covers 30 branches for years. At 500 branches, apply a retention policy, for example moving photos older than 13 months to cheaper archive storage such as Cloudflare R2 (about US$0.015/GB, no download fees).

**Development and testing** run on Supabase's free tier, at no cost. Production must use Pro: the free tier pauses idle projects and has no backups.

## 5. Additional services required

| Service | Needed? | Cost |
|---|---|---|
| Google Cloud project with the Vision API enabled, billing account and **budget alert** | Yes | as above |
| Supabase | Yes (Phase 2) | $25/mo |
| Static hosting (Cloudflare Pages or Netlify) | Yes (Phase 2) | free |
| Google Sheets API (service account) | Phase 3 | free |
| Email notifications for overdue deposits (e.g. Resend) | Optional | free tier |
| SMS, holiday APIs, paid OCR alternatives | No | – |

**Credentials:** for the PoC, use an **API key restricted to the Cloud Vision API**, held only on the server. In production, use a **service account** stored as a Supabase secret, and set a monthly budget alert in Google Cloud.

---

## 6. Development plan

### Phase 1 – OCR proof of concept (this repository) · now, about 1–2 weeks of testing
Built:
* Test web app: camera or upload, on-device photo checks, Google Vision call (key stays on the server), raw OCR text, rebuilt rows, extracted fields, issues, and reconciliation.
* Parsing for the end-of-shift report: labelled amounts, branch/date/shift cross-checks, weekday check ("FriPM" vs the date), and arithmetic check.
* BDO deposit-slip rules: anchored amounts, a two-reading cross-check, "Host accepted", date and time, account verification, and reference number. Security Bank and other banks go to manual review.
* Linking by branch + shift date + shift, reconciliation statuses, deadline and overdue logic, and duplicate checks (exact image, same reference, same validation date/time/amount, similar photo).
* No-cost modes (a saved Vision JSON or pasted OCR text), every run saved to disk, and a "Save ground truth" button with `npm run evaluate` to measure accuracy and **incorrect auto-approvals**.
* 24 automated tests.

**Your next steps:**
1. Create a Google Cloud project, enable the Vision API, create a key restricted to Vision, and set a budget alert.
2. Collect **at least 50 end-of-shift reports and 50 slips per bank**, across several branches. Include faint prints, bad lighting, late deposits and wrong amounts.
3. Process them, save ground truth, and run `npm run evaluate`.
4. Tune the label synonyms, bank anchors and photo-quality thresholds in `config/poc-config.json` (and `src/lib/banks.js` for bank rules).

**Exit criteria:** at least 98% amount accuracy on clear documents, **0 incorrect auto-approvals**, and an acceptable automatic-acceptance rate. Also: decisions made on §2.1–2.3, and a template redesign if handwriting accuracy is the bottleneck.

### Phase 2 – Minimum viable application · about 4–6 weeks part-time
Supabase project with `docs/schema.sql`, staff logins and branch permissions, the two staff submission flows, the processing Edge Function (reusing `src/lib`), automatic linking and reconciliation, database-enforced duplicate prevention, an admin exceptions dashboard (filters, original photo side by side with extracted values), and manual review and correction with reasons. CSV export.

### Phase 3 – Production readiness · about 4 weeks
Bank-account verification against assignments, overdue monitoring (pg_cron) with email alerts, Google Sheets export, bank statement CSV import (recommended), retention jobs, backup restore test, security review (row-level security tests, storage policies), load test simulating 500 branches, and calibration for remaining banks.

### Rollout
Pilot with 2–3 branches. Run the app **in parallel** with the current Messenger process for 2–4 weeks and compare results daily. Expand only when the pilot meets the targets.
