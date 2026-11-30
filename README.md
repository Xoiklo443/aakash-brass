# Shree Aakash Bhairab Brass Traders — Website & Admin

A complete website and admin dashboard in one small app: public shop, product pages, store map, WhatsApp / Instagram / Facebook buttons, and an admin area where the owner uploads and publishes products.

- **No database server, no storage service, no API keys, no monthly third-party fees.** Products live in a built-in SQLite database and photos are stored on the server's disk, both inside one `data/` folder.
- **Zero npm dependencies.** Needs **Node.js 22.13 or newer** (Node 20 will NOT work), or Docker.
- **Photos are kept in full original quality** — never resized or re-compressed. Only a small preview is made for the shop grid.

---

## 1. Try it on your computer (2 minutes)

```bash
npm run setup     # creates .env and prints your admin password
npm start         # open http://localhost:3000
```

Admin dashboard: `http://localhost:3000/admin` (username `admin`, password from the setup step).

## 2. Put it on the internet

This app saves photos and the database to disk, so it needs a host with a **persistent disk**. Serverless hosts (Vercel, Netlify, Cloudflare Pages) will **not** work.

### Option A — Any small VPS with Docker (recommended; about US$4–6/month)
1. Create an Ubuntu server (DigitalOcean, Hetzner, Vultr, etc.) and install Docker (`curl -fsSL https://get.docker.com | sh`).
2. Point your domain's **A record** to the server's IP address.
3. Copy this project folder to the server, then inside it create a file named `.env`:
   ```
   DOMAIN=www.yourdomain.com
   ADMIN_PASSWORD=choose-a-long-password
   ```
4. Run `docker compose up -d`.

HTTPS certificates are obtained and renewed automatically (Caddy). Your data is in the `appdata` Docker volume.

### Option B — Render.com
Push the project to a GitHub repository → Render → **New → Blueprint** → pick the repo. `render.yaml` sets up the disk and a generated admin password. Set `SITE_URL` to your final address. (Persistent disks need Render's paid plan.)

### Option C — cPanel (or any host that runs Node 22 with a persistent folder)
Only works if the host offers **Setup Node.js App with Node 22.13 or newer**. In that screen: set the application root to this folder, startup file `server.js`, and add environment variables:
- `DATA_DIR` = a folder **outside** the app folder, e.g. `/home/YOURUSER/aakash-data` (so updating the website files can never delete products or photos)
- `STORAGE_LIMIT_MB` = a bit under your plan's disk quota (5 GB plan → `4500`; the quota also covers the site files and anything else in the account)
- `SITE_URL` = your address, `ADMIN_PASSWORD` = a long password

Then click Restart. If the host only offers Node 20 or older, use Option A or B instead.

### What you provide
| Setting | Required | Meaning |
|---|---|---|
| `DOMAIN` / `SITE_URL` | yes (production) | Your website address |
| `ADMIN_PASSWORD` | recommended | If empty, one is generated on first start and printed once in the server log (also saved to `data/FIRST_ADMIN_LOGIN.txt`) |
| `STORAGE_LIMIT_MB` | optional | Photo budget (default 1024; 5120 in `docker-compose.yml`). Set it **below** your real disk/hosting quota (e.g. 4500 for a 5 GB plan) |
| `MAX_IMAGE_MB` | optional | Largest single photo accepted (default 40 MB, enough for iPhone originals) |

No API keys are needed.

## 3. Daily use (admin)

`/admin` → **Add product** → drop photos → fill details → **Publish product**. The website updates immediately; nothing to rebuild or redeploy. Visitors who already have the shop open see the change when they return to the tab (checked every minute and on focus) or refresh.

- **Products**: edit price and quantity inline (live instantly), feature products, unpublish, delete.
- **Featured** products appear on the home page and in the shop's Featured strip.
- **Categories**: add or rename collections. An empty collection shows *"We're currently updating this collection."*
- **Settings → Store location**: see below. Also change your password here.

### Store map (please do this once)
The supplied link `https://share.google/NWyKHZMuunAJdiMnY` is a shortened link that could not be opened while building (the build environment had no internet access), so the exact pin could not be read from it. The site therefore:
- shows **Open in Google Maps** using your exact supplied link, and
- embeds a map that searches for *Shree Aakash Bhairab Brass Traders, Indrachowk, Kathmandu*.

To pin the exact shop: open the shop in Google Maps → **Share → Embed a map** → copy the address inside `src="…"` → paste it into **Admin → Settings → Map embed link**. Do the same for **Get Directions** with a normal Maps link. No coordinates are invented.

### Storage full
When uploads would exceed `STORAGE_LIMIT_MB`, or the disk is nearly full, the admin shows exactly **"Storage ran out. Delete images or upgrade."**, nothing is published, partly uploaded images are removed, and existing images are never deleted automatically. Delete products (their photos are removed with them), or get more disk space from your host and raise `STORAGE_LIMIT_MB`, then press Publish again. Rough guide: iPhone originals are about 2–8 MB each, so 5 GB holds roughly 700–2,000 photos. Wrong file types, oversized images, permission and network problems each show their own different message.


## 4. Online payments (Khalti) and orders

Customers need **no account**. They add items to the cart, enter name, phone, and (for delivery) an address, then either **pay online with Khalti** or **reserve for pickup and pay at the store**. There is deliberately **no cash on delivery**, so fake orders cost you nothing: delivery orders are only accepted after Khalti confirms payment.

Location: on checkout the customer can tap **Share my current location** (the browser's own GPS prompt; no API key, needs the https site) or paste a Google Maps link. You see an **Open location in Google Maps** button on each order.

### Turning it on
1. **Testing first.** Create a sandbox merchant at https://test-admin.khalti.com, copy its **secret key**. Use Khalti's published test wallet numbers; no real money moves.
2. In the admin go to **Settings → Online payments**, choose **Sandbox**, paste the key, press **Save & test connection**.
3. Place a test order on the website. It appears under **Orders**.
4. **Going live.** Get the **live secret key** from your approved merchant account at https://admin.khalti.com, choose **Live**, paste it, save. (You can swap in the client's account later in the same place; nothing else changes.)
   Advanced: instead of the admin screen you can set `KHALTI_SECRET_KEY` and `KHALTI_ENV` (`sandbox` or `live`) in `.env`.
   Also make sure `SITE_URL` in `.env` is your real https address; Khalti sends customers back to it.

### Things to know
- A "business account" that only gives a QR code is not necessarily a *merchant account with API keys*. The website needs the **secret key**; check that your Khalti account provides one.
- Until Khalti completes KYC, live payments are capped at **NPR 200** per transaction. Minimum online payment is **NPR 10**.
- Security: prices are always read from the database, never the browser. An order counts as paid **only** after the server asks Khalti (lookup API) and the status is *Completed* with the exact amount. The return link alone is never trusted.
- Stock is held while the customer pays (about 70 minutes; Khalti links last 60). Unpaid orders expire and stock returns automatically, but never while Khalti says a payment is pending or cannot be reached. Pickup reservations are held 48 hours.
- If someone pays after their hold expired, the order is revived if stock remains; otherwise it is flagged so you can refund.
- **Refunds** are made in the Khalti merchant dashboard. Then press **Mark refunded** on the order.
- Delivery charge: **Settings → Online payments → Delivery charge** (0 shows "Included").
- Owner alerts: the **Orders** menu shows a badge for orders needing action, and each order has a WhatsApp button to message the customer. Email notifications are not included.

### Handling orders
**Orders** lists what needs action. Open an order to see items, customer, map location and Khalti payment details, then: *Mark out for delivery* / *Ready for pickup* → *Mark completed*, or *Cancel order* (stock returns). *Re-check with Khalti* resolves any doubt about a payment. *Print* gives a packing slip.

## 5. Backups
Everything is in the `data/` folder (or the Docker volume): `app.db` and `uploads/`. Copy it regularly. With Docker: `docker run --rm -v <project>_appdata:/data -v $PWD:/backup alpine tar czf /backup/backup.tgz /data`.


## 6. Two-step login (authenticator app)

Your admin is protected by your password **and** a 6-digit code from your phone, so a stolen or guessed password alone is not enough. It works with Google Authenticator (or Microsoft Authenticator, Authy, 1Password…). No outside service is involved.

**Turn it on (2 minutes):** sign in → **Settings → Two-step login → Set up**. Scan the QR code with the app (or type the key by hand), enter the 6-digit code it shows, press **Turn on**. You will then see **8 recovery codes, once only**. Save them somewhere safe that is not your phone (password manager or printout).

**Signing in afterwards:** username + password, then the code from the app.

**Lost your phone?** Sign in with one of the recovery codes (each works once), then set up the new phone: turn two-step login off and on again. Make new codes any time in the same card.

**Lost your phone *and* the recovery codes?** On the server run `npm run reset-admin -- "a-new-long-password"`. This sets a new password and switches two-step login off; then set it up again. (Only someone with access to the server itself can do this.)

Protections built in: each code works only once, wrong codes are limited (a ticket dies after 5 tries and the account pauses for 15 minutes after repeated failures), and turning it off requires your password plus a valid code.


## 7. Sign in with Clerk / Google (optional)

Instead of a password you can sign in to the admin through [Clerk](https://clerk.com), including **Continue with Google**. Leave the settings below empty and the normal password login (with the optional authenticator-app step, section 6) keeps working.

**Set up**
1. Create an application at clerk.com. In *User & authentication* switch on the sign-in methods you want (Google, email code…). For Google on a live (production) Clerk instance Clerk asks for your own Google sign-in credentials; its dashboard walks you through that.
2. **Close the doors.** Anyone can make a Clerk account, so in the Clerk dashboard open **Access mode** and choose **Invite-only**, then invite yourself. (This stops strangers from even signing up.)
3. From Clerk's **API keys** page copy the **Publishable key** (`pk_…`) and **Secret key** (`sk_…`).
4. Put these in `.env` (your real address in `SITE_URL`, exactly as you open the admin, with `https://`):
```
CLERK_PUBLISHABLE_KEY=pk_live_…
CLERK_SECRET_KEY=sk_live_…
CLERK_ADMIN_EMAILS=you@gmail.com
```
   Several people: `CLERK_ADMIN_EMAILS=you@gmail.com, partner@gmail.com`
5. Restart the site. `/admin` now shows Clerk's sign-in box. After the Google/email sign-in the site checks the sign-in with Clerk **and** that your email is in `CLERK_ADMIN_EMAILS`; if not, you are refused. **That list is the real lock**, because Clerk sign-in on its own proves who someone is, not that they own this shop.

**Good to know**
- All three values are needed. If one is missing the site says so in its log and keeps the password login.
- Password sign-in and the authenticator-app step are switched off while Clerk is on (Clerk handles that). To keep a spare password login as a back door, add `CLERK_ALLOW_PASSWORD_LOGIN=true`.
- **If Clerk is down or misconfigured**, remove the `CLERK_` lines from `.env` and restart: the password login returns (`npm run reset-admin -- "new-password"` sets a password if you don't have it).
- Admin sessions last 1 day. Removing an email from `CLERK_ADMIN_EMAILS` and restarting ends their access immediately.
- Clerk's sign-in code is loaded from Clerk's servers, only on the admin page; the public shop never loads anything from Clerk.
- If your admin address differs from `SITE_URL` (for example with and without `www`), add the extra one to `CLERK_EXTRA_ORIGINS=https://other-address.com`.

## 8. Forgot the admin password
`npm run reset-admin -- "a-new-long-password"` (Docker: `docker compose exec app node scripts/reset-admin.js "a-new-long-password"`). This also switches two-step login off.

## 9. Tests
`npm test` runs 83 automated checks (publishing, cache refresh, categories, 404s, links, storage-full, checkout and Khalti payments, orders, two-step login, Clerk sign-in, security).

## 10. Structure
```
server.js        HTTP server, routing, caching, security headers
src/             config, db (SQLite), auth, storage, catalog, pages, views
public/          css, js, fonts (self-hosted), logo, admin dashboard
scripts/         setup.js, reset-admin.js
test/            automated tests
Dockerfile, docker-compose.yml, Caddyfile, render.yaml   deployment
```
Fonts: Lora and DM Sans (SIL Open Font License, self-hosted). Social logos: official glyphs from Simple Icons (CC0).
