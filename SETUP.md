# Setting up Simply Brewed (Supabase + admin website + Android app)

About 30 minutes, once. You need: a Supabase account, this GitHub repository, and (for live OCR) a Google Cloud Vision API key.

```
 Staff Android app ──┐                         ┌── Google Cloud Vision (OCR)
                     ├──► Supabase ── server ──┤
 Admin website ──────┘   database, logins,     └── (key kept on Supabase only)
 (GitHub Pages)          private photo storage
```

## 1. Create the Supabase project
1. At https://supabase.com/dashboard click **New project**.
   - Name: `simply-brewed` · Region: **Southeast Asia (Singapore)** (closest to the Philippines).
   - Choose a strong **database password** and keep it; you need it in step 3.
   - The free plan is fine for testing. Switch to Pro (US$25/month) before real use: free projects pause when idle and have no backups.
2. **Authentication → Sign In / Providers → Email**: turn **off** "Allow new users to sign up". Logins are created only by administrators in the admin website.
3. **Project Settings → API**: copy the **Project URL** and the **anon public** key. Both are designed to be public: the database rules protect the data. Put them in `config/public.json` (or send them to Claude to do it).

## 2. Add the Google Vision key to Supabase (not GitHub)
**Edge Functions → Secrets → Add new secret**: name `GOOGLE_VISION_API_KEY`, value = your key, restricted to the Cloud Vision API in Google Cloud. The key never leaves Supabase. Without it, everything works except photo OCR.

## 3. Let GitHub deploy for you
In GitHub: **Settings → Secrets and variables → Actions → New repository secret**. Add:

| Secret | Where to get it |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | https://supabase.com/dashboard/account/tokens → Generate new token |
| `SUPABASE_PROJECT_REF` | The project ID in your project URL: `https://<THIS-PART>.supabase.co` |
| `SUPABASE_DB_PASSWORD` | The database password from step 1 |
| `ANDROID_KEYSTORE_BASE64` | The Android signing key Claude generated (`android-signing/ANDROID_KEYSTORE_BASE64.txt`) |
| `ANDROID_KEYSTORE_PASSWORD` | Its password (`android-signing/ANDROID_KEYSTORE_PASSWORD.txt`) |

**Keep a private copy of the two Android signing files.** Every future app update must be signed with the same key, or phones will refuse to update without uninstalling.

Then go to **Actions → Deploy database and server functions → Run workflow**. This creates the tables, access rules and default settings, and deploys the server functions. Every later push redeploys automatically.

## 4. Create your administrator login
1. Supabase → **Authentication → Users → Add user → Create new user**: your email and a password, with **Auto Confirm User** ticked.
2. Supabase → **SQL Editor**, run (with your email):
   ```sql
   insert into public.profiles (user_id, display_name, role)
   select id, 'Your Name', 'admin' from auth.users where email = 'you@example.com';
   ```

## 5. Set up in the admin website
Open the admin website (`https://<github-user>.github.io/<repo>/`) and sign in. Under **Settings**:
1. **Carts**: add all carts (bulk add accepts `CODE, Name` per line).
2. **Bank accounts**: add the company deposit accounts, then which account each shift deposits to (by the *shift's* weekday, e.g. Fri → BDO, Sat–Thu → Security Bank).
3. **Holidays**: add bank holidays.
4. **Logins**: create one login per cart (role *cart*, e.g. `cp360`) and logins for reviewers.

Then under **Samples**, upload batches of real slips and reports, enter the correct values, and tune **Bank formats** until accuracy is good.

## 6. Install the staff app on Android phones
Every push builds the app. Download link (open it on the phone):
`https://github.com/<github-user>/<repo>/releases/download/android-latest/simply-brewed-staff.apk`
Android will ask to allow installing from the browser the first time. Staff sign in with their cart login. The same app also works in a phone browser at `…github.io/<repo>/staff/`.
