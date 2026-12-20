# Kasibites

An installable web app (PWA) for finding places to eat within 5 km, open right now.

- Customers open the app and see open food businesses within 5 km of their live location. No choosing a location. It updates as they travel, as long as the phone has data.
- Owners create an account, post what they sell with photos or video, and can share a live location.
- Installs to the home screen like an app, on Android and iPhone.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `app.js` | The app |
| `config.js` | Where you paste your two Supabase values |
| `supabase-setup.sql` | Creates the database, rules and photo/video storage |
| `manifest.webmanifest`, `sw.js`, `icon-*.png` | Make it installable |

## Set it up (about 20 minutes)

### 1. Create the database (free)
1. Go to supabase.com, create an account and a new project. Pick a region close to your users (for South Africa, choose Cape Town if offered).
2. Open **SQL Editor > New query**, paste everything from `supabase-setup.sql`, press **Run**. It should say success.
3. Open **Authentication > Providers > Email**. For testing, turn off "Confirm email" so new owners can sign in straight away. Turn it back on before a public launch.
4. Open **Project Settings > API**. Copy the **Project URL** and the **publishable key** (it starts with `sb_publishable_`). Click **Connect** at the top of the project, or open **Settings > API Keys**. Never use a "secret" key.

5. **Make yourself a reviewer.** Open the app and create an account with your email (My business tab). Then in Supabase open **SQL Editor > New query**, paste the following with your own email, and run it:

   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```

   Close and reopen the app. A **Review** tab appears for you.

### 2. Connect the app
Open `config.js` and paste the two values between the quotes.

### 3. Put it online (HTTPS is required)
Location and "Add to Home Screen" only work on a secure (https) address. Any static host works. The easiest:
- **Netlify**: sign in, go to Sites, and drag the whole `kasibites-app` folder onto the page.
- Or Cloudflare Pages, GitHub Pages or Vercel.

You get an address like `https://something.netlify.app`.

### 4. Install it on a phone
- **Android (Chrome)**: open the address, tap the menu, then **Install app**.
- **iPhone (Safari)**: open the address, tap Share, then **Add to Home Screen**.

The first time it opens, the phone asks to allow location. Tap Allow. After that it is automatic.

## Things to know

- **Live location only updates while the app is open.** Web apps can't track a phone in the background. A food cart owner who shares live location needs Kasibites open on their screen. Background tracking needs a full Android or iPhone app.
- **Photos and videos** are limited to 4 per business, with videos up to 20 MB. Photos are shrunk automatically.
- **Free plan limits:** Supabase's free plan has limited storage and pauses a project after a week with no activity. Upgrade before a public launch.
- **Every new listing is reviewed before customers see it.** New listings are hidden until a reviewer approves them in the **Review** tab. Owners see a "Waiting for approval" message. If an owner later changes their business name, photos, description, hours or phone, the listing goes back for review. Moving the spot, opening or closing, and live location do not need review.
- **Customers can report a listing.** Each card has a "Report this listing" link (not a food business, offensive photos or video, wrong location, scam or fake, other). Reported listings show in the Review tab with the reasons. For each one you can **Dismiss reports**, **Hide** it from customers, or **Remove** it for good (this also deletes its photos and videos).
- **Adding more reviewers:** run the `insert into public.admins ...` line from step 5 again with their email. They must have created an account first.
- **Already ran version 1 of `supabase-setup.sql`?** Run the new file once more. It is safe to repeat. Listings made earlier become hidden until you approve them in the Review tab.
- **Owners' spots are public.** Anyone within 5 km can see the exact point an owner saves. Owners should set it at their shop or stall, not their home.
- **Updating the app:** after you upload new files, change `VERSION` in `sw.js` (for example to `kasibites-v2`) so phones pick up the new version.
