# Simply Brewed – Requirements Review, Architecture and Plan

Prepared 28 Nov 2026. This covers items 1–6 of Section 15 of the brief. Item 7, the OCR proof of concept, is in this repository (see `README.md`).

---

## 1. Summary

* The requirements are sound and the scope is the right size. The hard part is not the app. It is **reliably reading a validated amount from a phone photo and never approving a wrong one**. That is why Phase 1 comes first.
* **Recommended stack:** a mobile web app (PWA) on free static hosting, **Supabase Pro** (Postgres, auth, private storage, server functions), and **Google Cloud Vision**. Estimated cost: **about US$30/month at 30 branches** and **about US$130–160/month at 500 branches**.
* The main design decisions are now made (§2). The remaining open questions are listed at the end of this document.

---

## 2. Gaps and decisions needed

Ordered by impact. Items marked ⚠ affect the database design and must be settled before Phase 2.

### Decisions made (28 Nov 2026)
| Topic | Decision | Effect on the design |
|---|---|---|
| Combined deposits | **Never allowed.** Always one deposit slip per shift. | Keep the 1:1 model. A slip that appears for a second shift is a duplicate. |
| Accounting rule | Check total cash, GCash, meal stubs and expenses. The deposit must equal the **Cash** on that shift's report. | Total = Cash + GCash + Meal stubs + Expenses; expected deposit = Cash. Both samples balance (T3: 5,100 + 3,903 + 85 = 9,088; CP360: 10,727 + 4,210 = 14,937). |
| Cashbox balance | Disregarded. A new cashbox is only released after the previous one is deposited. | Field removed. |
| Staff logins | Not now. Jibble remains the attendance record. | One login **per cart** instead of per person. Branch restriction and "submitted by" still work at cart level. |
| New or changed bank formats | Must be manageable inside the app. | Built: the **Bank formats** page (see §6). |

### Learned from the CP360 report photo
* Branches are carts (codes like **CP360**), labelled "Cart:" on the report.
* The same words appear several times on the form ("Total:" appears four times), so figures are read from the **Summary box**. They are then **cross-checked** against the Cash Count total and the Gcash Total line. A disagreement goes to review.
* A "—" in Stubs or Expense means zero.
* **The deposit account depends on the shift's weekday:** Sat–Thu shifts go to Security Bank (SB Co Cafe Corp); Fri shifts go to BDO. A slip to the wrong bank or account for that shift's weekday gets the status "Incorrect bank account".
* Today's photos include cash, a cash-count sheet, an invoice and the report in one frame, with a timestamp-camera watermark. The app asks for one document per photo. A deposit photo that also shows the report is rejected for a retake, because the report's printed footer names both banks.

### Still open: deposit slip formats need real samples
* BDO rules are built from the "Cash In: / PHP / Host accepted" sample. BDO **teller-validated slips and cash-deposit-machine receipts look different**, so both must be tested.
* **Security Bank rules are placeholders.** The PoC sends every Security Bank slip to manual review until real validated slips are used to calibrate it. The same applies to any other bank.
* Faint dot-matrix validation printing is the biggest accuracy risk. It may need a "photograph closer" instruction or a second close-up photo of the validation strip.

### Handwritten vs printed amounts
Google Vision does **not** label text as handwritten or printed. The PoC keeps them apart by trusting only amounts that follow **printed anchors** ("Cash In:", and "PHP" inside the validation block). It also requires **two printed readings that agree** before it auto-accepts. A handwritten "5100" with no anchor is ignored. This is deliberately conservative.

### End-of-shift report template
The template is under your control, which is the biggest accuracy lever available. Once Phase 1 shows where OCR struggles, consider:
* Printed labels in a fixed order, with one boxed field per amount (digit "comb" boxes improve handwriting OCR a lot).
* A pre-printed branch code on each branch's pads, and date and AM/PM boxes. Staff should *write* the shift, not circle AM or PM: a circle cannot be read by OCR.

### "Matched" is not proof that cash reached the bank
As the brief notes, a matching photo is documentary reconciliation only. The cheapest real control is importing the **bank statement CSV** from BDO and Security Bank online banking (Phase 3+, no API cost). Each matched slip's amount, date and account would then be ticked against an actual credit.

### Other gaps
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

**Tip:** your Messenger history already holds months of report and slip photos, so the test set doesn't have to wait for new submissions.

**Exit criteria:** at least 98% amount accuracy on clear documents, **0 incorrect auto-approvals**, and an acceptable automatic-acceptance rate. Also: a template redesign if handwriting accuracy is the bottleneck.

### Phase 2 – Minimum viable application · about 4–6 weeks part-time
Supabase project with `docs/schema.sql`, one login per cart plus admin logins, the two staff submission flows, the processing Edge Function (reusing `src/lib`), automatic linking and reconciliation, database-enforced duplicate prevention, an admin exceptions dashboard (filters, original photo side by side with extracted values), and manual review and correction with reasons. CSV export.

### Phase 3 – Production readiness · about 4 weeks
Bank-account verification against assignments, overdue monitoring (pg_cron) with email alerts, Google Sheets export, bank statement CSV import (recommended), retention jobs, backup restore test, security review (row-level security tests, storage policies), load test simulating 500 branches, and calibration for remaining banks.

### Rollout
Pilot with 2–3 branches. Run the app **in parallel** with the current Messenger process for 2–4 weeks and compare results daily. Expand only when the pilot meets the targets.

---

## 7. Open questions (not blocking Phase 1)
1. **Deposit deadlines.** When must each shift be deposited? The current assumption is AM shift the same day, PM shift by 15:00 the next bank day, with Sundays and holidays skipped. Do any carts deposit at mall bank branches that open on Sundays?
2. **Account schedule.** Do the Fri→BDO and Sat–Thu→Security Bank rules apply to every cart, and do they follow the **shift's** day even when a Friday PM shift is deposited on Saturday?
3. **The "Sold to" invoice** in the photo: is it a charge or credit sale, or a supplier delivery? Does it ever change the cash that should be deposited?
4. **"Audited" line on the summary:** who fills it in, and should the app ignore it or compare it?
5. **Meal stubs:** a peso amount on the summary (assumed), or a count multiplied by a fixed value?
6. **Cart list:** the codes of all active carts, and who should get admin or reviewer access.
7. **Record retention:** how many years photos must be kept (to confirm with your accountant).
