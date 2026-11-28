# Simply Brewed – OCR Proof of Concept (Phase 1)

A test app for reading **end-of-shift reports** and **bank deposit slips** with Google Cloud Vision. It validates them and reconciles the expected cash deposit against the bank-validated amount.

* Requirements review, architecture, costs and plan: [`docs/REVIEW_AND_ARCHITECTURE.md`](docs/REVIEW_AND_ARCHITECTURE.md)
* Draft Phase 2 database schema (Supabase/Postgres): [`docs/schema.sql`](docs/schema.sql)

## Two ways to use it

| | Website (GitHub Pages) | Local server (`npm start`) |
|---|---|---|
| Interface, photo checks, parsing, reconciliation, duplicates, bank formats | ✓ | ✓ |
| **Live photo OCR with Google Vision** | ✗ (a key can't be hidden in a public page) | ✓ |
| Input for OCR | pasted OCR text or a saved Vision `.json` | camera/photo, or the same test options |
| Where data is kept | this browser only (IndexedDB) | `data/` folder on the computer |

The website is built and published automatically by `.github/workflows/pages.yml` on every push to `main`. One-time setup: in the repository, go to **Settings → Pages** and set **Source** to **GitHub Actions**. To build it locally, run `npm run build-site`; the output goes to `_site/`.

## Run it

Requires Node.js 20 or newer. There are no packages to install.

```bash
cp .env.example .env        # then paste your Vision API key into .env
```

```bash
npm start                   # http://127.0.0.1:3000
```

To test with a phone on the same Wi-Fi, set `HOST=0.0.0.0` **and** `POC_PASSWORD=...` in `.env`, then open `http://<computer-ip>:3000` on the phone. "Take photo" opens the camera.

**Private settings:** put the real deposit account numbers in `config/local.json` (git-ignored; its `bankAccounts` replaces the example numbers in `poc-config.json`). Never commit real account numbers: the repository and website may be public.

**Google Vision key:** in Google Cloud Console, create a project, enable the *Cloud Vision API*, and create an API key. **Restrict the key to the Cloud Vision API.** Then set a billing budget alert. The key stays on the server; the browser never sees it.

### Testing without paying for OCR
Under **Test options** you can:
* load a **saved Vision API response** (`.json`): every run's response is saved as `data/runs/<id>/vision.json`; or
* **paste OCR text**, for example from Google's online Vision demo. Pasted text has no word positions, so row reconstruction is weaker than with real responses.

## What happens to a photo

1. **On the phone (free):** the photo is resized to about 2,000 px JPEG and checked for blur, darkness, glare, resolution and possible cropping. A photo that fails is rejected *before* the paid OCR call. The raw metrics are shown so you can tune the thresholds.
2. **Server:** the photo goes to Vision `DOCUMENT_TEXT_DETECTION`. The image, raw response and result are saved under `data/runs/<id>/`.
3. **Layout:** text rows are rebuilt from word positions, correcting rotation and skew, so "Cash … 5,100" stays on one line.
4. **Parsing and validation**
   * *End-of-shift report:* labelled amounts; branch, date and shift cross-checked against what staff selected (including the weekday in "FriPM"); arithmetic check; expected deposit.
   * *Deposit slip:* bank detection, then bank-specific rules. The amount comes **only** from printed machine-validation anchors (BDO: `Cash In:`, cross-checked against `PHP …` in the validation block). Handwritten notes are ignored. Two printed readings must agree, and "Host accepted" must be present. The parser **never sees the expected amount**.
5. **Outcome:** `accepted`, `review` (saved, an admin must verify), or `retake` (nothing saved, and the shift slot stays free).
6. **Linking and reconciliation:** by branch + shift date + shift. The result is one of the brief's statuses, with a deposit deadline that skips closed days and holidays.
7. **Duplicates:** a second report or slip for the same shift is refused (an admin must correct it). The same slip used for another shift is caught by exact image, transaction reference, or bank validation date, time and amount. A very similar photo is flagged for review. Identical amounts alone are never treated as a duplicate.

## Bank formats page

Open **Bank formats →** from the top bar. Use it to add support for a new bank, or to fix a format after a bank changes its slips:
1. Add sample slips: take or upload photos (several at once), or paste OCR text.
2. Each slip shows its OCR lines, tagged with the phrases they match (bank, validation area, validated amount, cross-check, accepted).
3. Edit the phrases, then **Test on all saved slips** to see what each saved slip of that bank would now read.
4. Enter the correct amount for each sample (**Save ground truth**), then **Save format**.

A format can only be marked **calibrated** (allowed to auto-accept) after at least 10 slips with ground truth, at least 90% read correctly, and **no wrong amount auto-accepted**. Every save keeps the previous version in `config/bank-format-history/`. Formats are stored in `config/banks.json`.

## Measuring accuracy

After processing a real document, open **Save ground truth**, correct any wrong values, and save. Then run:

```bash
npm run evaluate            # add --verbose to list every miss
```

This re-runs the *current* rules on all saved responses at no OCR cost. It reports field accuracy, the automatic acceptance rate and **incorrect automatic approvals** (target: 0). Run it after every rule change.

## Tuning

Everything business-specific is in `config/poc-config.json`:
* **Carts and their deposit accounts**, by shift weekday: Fri → BDO, Sat–Thu → Security Bank, as printed on the report. Add your full cart list.
* **End-of-shift report:** the Summary box location, cross-checks (Cash Count total, Gcash Total), label synonyms, required fields, the total formula (Cash + GCash + Stubs + Expenses) and the expected deposit (Cash).
* **Deposit deadlines:** business days per shift, cut-off time, closed weekdays, holidays, and per-branch overrides.
* **Photo quality thresholds.** These are uncalibrated starting values.

Bank slip formats are edited on the Bank formats page. **Security Bank and other banks are marked uncalibrated** and always go to manual review until they are tested on real slips.

## Tests

```bash
npm test
```

## Layout

```
src/lib/      parsing and validation, plain JS with no dependencies (reusable in a Supabase Edge Function)
  amounts.js    peso normalisation ("5.100.00" → ₱5,100.00), with ambiguity flags
  dates.js      dates, times, AM/PM shift markers
  layout.js     Vision words → visual rows; labelled-value search
  eos.js        end-of-shift report parser and validator
  banks.js      bank formats (data from config/banks.json): compile, validate, detect
  deposit.js    deposit slip parser (independent of the expected amount)
  reconcile.js  statuses and deposit deadlines
  duplicates.js image hashes and slip fingerprints
  quality.js    on-device photo checks
src/pipeline.js parse → duplicates → link → reconcile
src/bankFormats.js  bank format editor: test drafts, calibration gate, version history
src/server.js   small HTTP server; holds the Vision key
public/         test UI (mobile-first)
scripts/        accuracy evaluation
data/           saved runs and the PoC record store (git-ignored: contains financial documents)
```

> PoC limitations: shift records are kept in a JSON file, not a database; there are no user accounts; and the perceptual hash is computed on the phone. Phase 2 moves these server-side into Supabase as described in the architecture document.
