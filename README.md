# Blink

A WhatsApp-style messenger built for privacy. You sign up with a username and a password, find people by
username, and chat. Every chat is **vanishing** by default: the other person reads a message once, then it
smoothly disappears from both phones and is deleted from the server. Any chat can be switched to **cover**
mode instead: messages are kept, but anyone who opens the chat on that device sees an ordinary school,
business, work or family conversation until the owner enters their private code. The whole app can also be
**disguised** as a calculator, weather or calendar app, or as an invisible icon.

Accounts, sessions, devices and chats live in **MongoDB Atlas**. The app installs on phones as a **PWA**, and the
repository also contains a **Capacitor Android project**.

> **Blink is not end-to-end encrypted.** Messages are encrypted at rest with a key held by the server, and the
> server can read them. Use HTTPS. See [Security limitations](#security-limitations).

Stack: Node.js 22 + TypeScript, Express 5, Socket.IO, MongoDB (official driver), React 19 + Vite, Capacitor 7.

---

## Contents

1. [Quick start](#quick-start)
2. [MongoDB Atlas setup](#mongodb-atlas-setup)
3. [Environment variables](#environment-variables)
4. [Scripts and tests](#scripts-and-tests)
5. [Deploy to Render](#deploy-to-render)
6. [Moving data from the older SQLite version](#moving-data-from-the-older-sqlite-version)
7. [Accounts, passwords and the three credentials](#accounts-passwords-and-the-three-credentials)
8. [Account recovery](#account-recovery)
9. [Device management](#device-management)
10. [Cover chats (per device)](#cover-chats-per-device)
11. [Disguising the app](#disguising-the-app)
12. [Install on a phone (PWA)](#install-on-a-phone-pwa)
13. [Android app (Capacitor)](#android-app-capacitor)
14. [iPhone / iOS](#iphone--ios)
15. [Data model](#data-model)
16. [Security controls](#security-controls)
17. [Security limitations](#security-limitations)
18. [Project layout and API](#project-layout-and-api)

---

## Quick start

Requires **Node.js 22.13 or newer**.

```bash
git clone https://github.com/promzy12345/Blink.git
cd Blink
npm install
cp .env.example .env        # then put your Atlas connection string in MONGO_URI (next section)
npm run dev                 # API on :3000, web app on http://localhost:5173
```

On first start Blink creates a development encryption key in `.env.local` (git-ignored). To try it with two
people, use two browsers (or a normal and a private window) and create two usernames.

**On your phone** while `npm run dev` is running: Vite prints a `Network:` address such as
`http://192.168.1.20:5173`. Open it on a phone on the same Wi-Fi.

**Production build, run locally:**

```bash
npm run build
npm start                   # serves the app and the API on http://localhost:3000
```

Blink **never falls back to another database.** If `MONGO_URI` is missing or Atlas cannot be reached, the server
refuses to start and prints what to fix (without printing the connection string). Nothing is written anywhere else.

---

## MongoDB Atlas setup

1. Create a free cluster at <https://cloud.mongodb.com>.
2. **Database Access** → *Add New Database User* → username + a strong password → role *Read and write to any
   database* (or restrict it to the `blink` database). Prefer a password without special characters, or
   URL-encode them (`@` → `%40`, `:` → `%3A`, `/` → `%2F`).
3. **Network Access** → *Add IP Address*. For Render's free plan, which has no fixed address, use
   `0.0.0.0/0` (allow from anywhere); the database user's password is then your protection, so make it long.
   On a paid plan, add Render's outbound IPs instead.
4. **Database** → *Connect* → *Drivers* → copy the `mongodb+srv://…` string. Put it in `MONGO_URI`, replacing
   `<password>`. Add the database name before the `?`, e.g. `…mongodb.net/blink?retryWrites=true&w=majority`.
5. Start Blink. On first start it creates the collections, validators and indexes itself
   (`Db.ensureSchema`, safe to run every time).

**Keep the connection string secret.** It lives only in the `MONGO_URI` environment variable: in `.env` locally
(git-ignored) or in your host's dashboard. It is never sent to the browser, never logged (error messages have it
redacted), and never belongs in GitHub. If it ever appears in a chat, issue, screenshot or commit, **change the
database user's password in Atlas straight away.**

---

## Environment variables

Copy `.env.example` to `.env`. `.env` and `.env.local` are git-ignored.

| Variable | Default | What it does |
| --- | --- | --- |
| `MONGO_URI` | **required** | Atlas connection string |
| `DATA_ENCRYPTION_KEY` | **required in production** | 32 random bytes, base64. Encrypts stored message text. Create: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Keep a copy**: without it stored messages cannot be read. Local development creates one for you in `.env.local` |
| `DATA_ENCRYPTION_KEY_OLD` | none | While rotating the key: previous key(s), comma-separated, so old messages stay readable |
| `MONGO_DB_NAME` | name in `MONGO_URI`, else `blink` | Database name |
| `PORT` | `3000` | Port (hosts such as Render set it) |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `TRUST_PROXY` | `0` | Set `1` behind Render/Railway/Nginx so HTTPS is detected and rate limits see real client addresses |
| `FORCE_HTTPS` | on when `NODE_ENV=production` and `TRUST_PROXY=1` | Redirect `http://` to `https://` |
| `CORS_ORIGINS` | none | Only if the web app is served from another domain (comma-separated origins) |
| `NATIVE_APP_ORIGINS` | `1` | Allow the installed Android app (`https://localhost`, `capacitor://localhost`) to call the API. Set `0` to disable |
| `MESSAGE_TTL_HOURS` | `168` | Unopened vanishing messages are deleted after this long |
| `OPEN_GRACE_SECONDS` | `15` | After opening, the text is kept this long so a dropped response can be retried, then deleted |
| `SESSION_IDLE_DAYS` / `SESSION_MAX_DAYS` | `30` / `180` | Idle expiry and absolute lifetime of a signed-in device |
| `TOKEN_ROTATE_HOURS` | `12` | How often a device's session token is replaced |
| `MONGO_POOL_SIZE` | `20` | Connection pool size |
| `MONGO_CONNECT_ATTEMPTS` / `MONGO_TIMEOUT_MS` | `5` / `10000` | Start-up connection retries and per-attempt timeout |
| `RATE_LIMIT_SCALE` | `1` | Multiplies request rate limits (secret-guessing limits are never loosened) |
| `DB_PATH` | `./data/blink.db` | **Only** used by the one-off SQLite migration |
| `MONGO_TEST_URI` | none | Optional, tests only: run the suite against a real MongoDB (see below) |

---

## Scripts and tests

| Command | What it does |
| --- | --- |
| `npm run dev` | API (tsx watch) + Vite dev server |
| `npm run build` | Builds the web app (`dist/client`) and server (`dist/server`) |
| `npm start` | Runs the built server |
| `npm run typecheck` | Client, server and tests/scripts type-checks |
| `npm test` | All test suites |
| `npm run build:demo` | One self-contained HTML demo with simulated contacts (`dist/demo/index.html`) |
| `npm run migrate:sqlite` | One-off import from the older SQLite database |
| `npm run android:sync` / `android:debug` / `android:bundle` | Android project (see below) |

`npm test` runs these suites, about 130 tests: **auth** (registration, login, generic errors, rate limits,
sessions), **account** (password change, recovery code rotation, legacy accounts), **private code** (set, change,
reset, lockout), **devices** (list, revoke one/others/all, socket disconnects), **cover** (per-device preferences,
deterministic cover content, unlock tokens, per-participant lifecycle), **database** (schema, indexes,
validators, failure handling, migration), and **mobile** (manifest, icons, service worker, offline page, static
headers, Android project checks).

By default the tests use an in-memory stand-in for MongoDB so they run anywhere with no setup. To run them against a
real MongoDB (strongly recommended before a release), point them at a **throwaway** cluster or local server:

```bash
MONGO_TEST_URI="mongodb://localhost:27017" npm test
```

Each run creates its own database named `blink_test_<random>` and drops it afterwards. Do not point it at your
production cluster.

---

## Deploy to Render

Blink is one process that serves the web app, the API and Socket.IO.

**With the included blueprint (`render.yaml`)**

1. Push the repository to GitHub.
2. Render → **New → Blueprint** → choose the repository.
3. When asked, paste your **`MONGO_URI`**. (`DATA_ENCRYPTION_KEY` is generated for you.)
4. Deploy. Health check: `/healthz`.

**Manually** (New → Web Service):

- Build command: `npm ci --include=dev && npm run build`
- Start command: `npm start`
- Environment: `NODE_VERSION=22`, `NODE_ENV=production`, `TRUST_PROXY=1`, `MONGO_URI`, `DATA_ENCRYPTION_KEY`
- Health check path: `/healthz`

After the first deploy:

- **Copy `DATA_ENCRYPTION_KEY`** from Render → Environment into a password manager. Losing it makes stored
  message text unreadable.
- Make sure Atlas **Network Access** allows Render (see above).
- Run **one instance only.** Unlock tokens and rate-limit counters are held in memory, so two instances would not
  share them (people would be asked for their private code again when a request lands on the other instance, and limits
  would be per instance). Scaling out needs those moved to a shared store.
- Render's free plan sleeps when idle; the first request afterwards is slow and open sockets reconnect.

Other hosts (Railway, Fly.io, a VPS, Docker) work the same: build, `npm start`, `TRUST_PROXY=1` behind a proxy.
A `Dockerfile` is included (`docker build -t blink . && docker run -p 3000:3000 --env-file .env blink`).
Behind Nginx, forward WebSocket headers:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

**Use HTTPS.** Browsers only allow "Install app" and service workers on secure origins, and Blink is not
end-to-end encrypted, so the transport is what protects messages on the wire.

---

## Moving data from the older SQLite version

If you ran the first version of Blink (SQLite, username only), your accounts and chats can be moved to MongoDB.

```bash
npm run migrate:sqlite -- --dry-run     # look, change nothing
npm run migrate:sqlite                  # do it (uses DB_PATH or ./data/blink.db)
npm run migrate:sqlite -- --file ./old.db --backup-dir ./backups
```

- The SQLite file is **backed up first** into `./backups`, and is **never changed or deleted.**
- **It cannot be run twice over the same data.** Once these accounts are in MongoDB the script refuses and changes
  nothing, so messages that were read or deleted since (and sign-ins that were revoked) can never come back. To migrate
  again from scratch, use an empty database.
- **Nothing is written if there is a clash:** a username that already belongs to a *different* account in MongoDB, or one
  that does not fit the 3–20 character rule, is listed in the report and the whole move stops for you to resolve.
- At the end it checks the counts in every collection and **decrypts every migrated message to compare it with the
  original.** Messages that were already opened or expired in SQLite are not carried over (they were due to be deleted).
- Usernames, chats, kept messages, private codes and recovery codes are carried over. Passwords didn't exist in that
  version, so those accounts are **passwordless** until their owner adds one (see below).

---

## Accounts, passwords and the three credentials

Registration needs a **username, a password and the same password again**. No phone number or email.

- Usernames are 3–20 characters, letters, digits and underscore, **unique regardless of case** (`Ada` and `ada` are the
  same). Look-alike and impersonation variants of an existing name are refused (a "skeleton" form of every
  username is indexed).
- Passwords are hashed with **scrypt** (N=32768, r=8, p=1, per-user salt). Hashes carry their parameters so the
  cost can be raised later. Password-guessing is rate-limited per account and per address, with temporary lockout.
- Login errors are generic ("Wrong username or password") and take similar time whether or not the username exists.

Blink uses three separate secrets. They are different, and one never stands in for another:

| | What it is | What it does | What it does **not** do |
| --- | --- | --- | --- |
| **A. Account password** | Chosen at sign-up | Normal login | Does not open protected chats |
| **B. Recovery code** | Generated, shown **once** | Recovers a forgotten password; with the password, authorises resetting the private code | Is not a way to sign in normally; it is **replaced with a new one every time it is used** |
| **C. Private Blink code** | You choose it, in Profile → Security | Unlocks protected (cover) chats, the disguised screens, and protected privacy settings | Does not sign you in; independent of the password |

Everything secret is stored only as a hash (the recovery and private codes with strong one-way hashing, rate
limits and lockout). **Passwords, recovery codes and private codes are never written to logs.**

---

## Account recovery

- **Forgot your password:** Sign in → *Forgot password* → username + recovery code + new password. You get a **new
  recovery code** (the old one stops working), all other devices are signed out, and your username and chats are
  kept.
- **Forgot your private code:** Profile → Security → Private code → *Reset*. This needs your **password and your
  recovery code** together, then a new private code. The recovery code is rotated again.
- **Lost the recovery code but still signed in:** Profile → Security → *New recovery code* (asks for your password).
- **Older passwordless accounts** are not locked out. They sign in with the recovery code they already have, are
  asked to **add a password**, and get a new recovery code; usernames and chats stay.
- **Lost the password *and* the recovery code:** there is no way back in. This is by design: nobody (including
  you) can talk the server into a reset.

---

## Device management

Profile → **Security & devices** → **Your devices** lists each signed-in device: name, type (phone, tablet,
computer), app (browser, installed web app, Android app), operating system, login date, last active, and a
**This device** marker.

- **Sign out** a single device, **all other devices**, or **all devices**.
- Revoking a device **disconnects its live connection at once**, blocks its protected chats, and clears its local sign-in
  state. A revoked device cannot receive messages.
- Session tokens are random, stored only as hashes, and **rotated** regularly. Full IP addresses are not stored.
- Changing the password or using the recovery code signs out the other devices.

---

## Cover chats (per device)

Open a chat → menu (⋮) → **Chat mode** → **Cover**, then pick what it looks like (School, Business, Work, Family).

- The setting is **per device**, stored per *(user, device, chat)*. Turning cover on for a chat on your phone does
  not change how it looks on your laptop, and the other person's devices are unaffected. Chats stay
  **vanishing** by default.
- Cover content is **deterministic**: which decoy line is shown depends only on the chat, the message position and
  who sent it, so the fake conversation is identical every time and the chat-list preview matches.
- **Unlock:** tap the contact's photo, enter your private code. **Re-locks** when you tap again, leave the chat, switch
  apps, lock the phone, or after inactivity (1, 2, 5, 10 or 30 minutes; default 5).
- Every message has two copies, and **each person's copy follows their own choice**: yours is kept when the chat is in
  cover mode on the device you send from; the other person's copy is kept if they have that chat in cover mode on
  any of their devices. One person switching to cover does not change how the other person's copy is handled.
- Wrong codes are rate-limited (8 in 15 minutes locks code checks for 15 minutes). A wrong code never signs you out.
- Once a private code exists, changing a chat's mode or the disguise needs it.

---

## Disguising the app

Profile → **Disguise the app**:

| Option | Home screen | When opened | Getting in |
| --- | --- | --- | --- |
| Calculator | Calculator icon and name | A working calculator | Type your private code, press = |
| Weather | Weather icon and name | A forecast | Search your code instead of a city |
| Calendar | Calendar icon and name | A month view with events | Search your code |
| Invisible *(web app only)* | A piece of your wallpaper, no name | Blink straight away | Tap where you put it |

- A disguise relocks whenever the app goes to the background and after inactivity. While a disguise is on there
  are **no message contents in notifications or the title**.
- **A web app (PWA) can't swap its home-screen icon after it is installed.** After choosing a disguise, remove the app
  from the home screen and add it again from the browser. The first screen switches immediately.
- **The Android app can change its launcher icon and name itself** (see below); **the invisible icon is
  web-only** and is hidden in the Android app. In Settings and the recent-apps list the Android app is still
  called "Blink".
- **Invisible icon (web):** take a screenshot of the page where it will sit, leave one spot empty, cover it with the
  square; the crop is uploaded as the icon and named with a blank character. If you change wallpaper, make a new one.

---

## Install on a phone (PWA)

Blink is an installable web app: web manifest with 192 / 512 and maskable icons, splash colours, standalone
display, theme colours, a service worker, an offline page, update prompts, and persistent login.

- **Android (Chrome / Edge):** open the site → **Profile → Install Blink** (or the browser menu → *Install app*).
- **iPhone / iPad (Safari):** tap **Share** → **Add to Home Screen** → **Add**. (iOS has no install button for
  web apps; Blink shows these steps in Profile.) It must be opened in **Safari**.
- **Desktop (Chrome / Edge):** the install icon in the address bar, or Profile → Install Blink.

What the service worker does, and does not do:

- It caches the **app shell only** (scripts, styles, icons) so the app opens quickly.
- It **never caches `/api`, `/socket.io`, health checks or uploaded icons**, so no messages or account data are stored by it.
- Offline, it shows a neutral page that says you are offline and that **messages cannot be read or sent**. It does not
  pretend to work.
- A new version is downloaded in the background; Blink shows **"An update is ready · Refresh"** and only reloads when you
  accept, never underneath a chat.

---

## Android app (Capacitor)

The repository contains a ready Capacitor 7 Android project in `android/`. It wraps the same web app and talks to
your deployed server.

> **Status:** the project is generated, synced and its configuration and native plugin code are covered by tests. **An APK
> or AAB has not been built or tested on a device from this repository's CI/sandbox** (that needs the Android SDK and
> Gradle). Build it on your own machine with the steps below and test on a phone before you ship it.

**Prerequisites:** Node 22, JDK 17+, Android Studio (or the Android SDK command-line tools).

```bash
# 1. Point the app at your deployed server. It must be https.
export VITE_API_URL=https://your-blink.onrender.com      # Windows PowerShell: $env:VITE_API_URL="https://..."

# 2. Build the web app and copy it into the Android project
npm install
npm run android:sync

# 3a. Debug APK  ->  android/app/build/outputs/apk/debug/app-debug.apk
npm run android:debug

# 3b. Or open Android Studio and run on a device/emulator
npm run android:open
```

`npm run android:sync` refuses to run without a valid `https` `VITE_API_URL`, so you cannot accidentally bundle an
app with no server.

**Release build (Play Store AAB):**

1. Create a signing key once and keep it somewhere safe and **outside the repository**:
   `keytool -genkey -v -keystore blink-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias blink`
2. Create `android/keystore.properties` (git-ignored; never commit it or the key):
   ```properties
   storeFile=/absolute/path/to/blink-release.jks
   storePassword=...
   keyAlias=blink
   keyPassword=...
   ```
3. `npm run android:bundle` → `android/app/build/outputs/bundle/release/app-release.aab`

**What the native app does**

- **Re-locks** when the app goes to the background; the Android **back** button navigates inside Blink (closes a
  sheet, leaves a chat) before leaving the app.
- **Blocks screenshots and screen recording** and hides the app preview in recent apps (`FLAG_SECURE`). Set
  `BLOCK_SCREENSHOTS` to `false` in `MainActivity.java` to allow screenshots.
- Switches the **launcher icon and name** between Blink, Calculator, Weather and Calendar using activity aliases
  (`AppIconPlugin`). Android may take a few seconds to refresh the launcher, and some launchers briefly close the app
  when the component changes. Home-screen shortcuts you already placed may disappear and need re-adding.
- Backups and device-to-device transfer are off (`allowBackup=false`); plain-text HTTP is not allowed; the only
  permission is `INTERNET`.
- The server accepts the app's origin automatically (`NATIVE_APP_ORIGINS`).

**Limits to know:** the app name in Android **Settings → Apps** and in recents stays "Blink"; the invisible wallpaper icon
is not available natively; the OS can still show that an app is installed. Push notifications are not implemented.

---

## iPhone / iOS

Today iPhone users use the **installable web app** (Safari → Share → Add to Home Screen). It supports the app
disguise on its first screen, but **iOS cannot change a web app's icon or name** after install, and the disguise's icon
is chosen at install time.

A native iOS app is **not** built here. To make one you need a **Mac with Xcode** and an Apple Developer account:

```bash
npm install @capacitor/ios
npx cap add ios
VITE_API_URL=https://your-blink.onrender.com npm run build:client && npx cap sync ios
npx cap open ios
```

Changing the home-screen icon in a native iOS app would use Apple's alternate-icon API, which needs extra native code
that this repository does not contain. Nothing about iOS has been built or tested here.

---

## Data model

Collections (created, validated and indexed automatically on start):

| Collection | Holds | Notable indexes |
| --- | --- | --- |
| `users` | username, normalised username, look-alike "skeleton", password hash, recovery-code hash, private-code hash, auth version, status | **unique** `normalizedUsername`; `skeleton` |
| `sessions` | per sign-in: hashed token (and previous token during rotation), user, device, metadata, last active, expiry, revoked | `tokenHash`; `(userId, deviceId)`; `(userId, revokedAt, lastActiveAt)`; **TTL** on expiry |
| `devices` | device id, name, type, app kind, OS, first/last seen | user + device id |
| `chats` | one per pair of people (why the username stays in your list) | `(participantIds, updatedAt)` |
| `messages` | encrypted body, per-participant copy state (retention, delivered/seen/read/expiry/purge) | `(recipientId, chatId, seq)`, `(senderId, chatId, seq)`, copy-expiry indexes, **TTL** |
| `deviceChatPreferences` | per *(user, device, chat)*: mode, cover theme, lock minutes | `(userId, chatId, mode)`; unique per device+chat |
| `icons` | invisible-icon images | `(userId, createdAt)` |

Validators use `$jsonSchema` (types, required fields, enums, length limits) and never forbid extra fields, so a later
version can add fields without a migration. Lists are **paginated**; the driver uses a connection pool and reconnects.

**If MongoDB is unreachable while running,** API calls return `503` with `reason: "unavailable"` and the app shows a
"temporarily unavailable" message. Nothing is written elsewhere and nothing is lost; it recovers when Atlas does.
Unreachable at start → the server exits with instructions.

---

## Security controls

- **Auth:** scrypt password hashing; hashed rotating session tokens (`Authorization: Bearer`); authenticated Socket.IO;
  revocation disconnects sockets; generic auth errors; enumeration-resistant responses.
- **Rate limits and lockout:** per account and per address on login, recovery, code checks, registration, search and
  sends; secret-guessing limits ignore `RATE_LIMIT_SCALE`.
- **Private code:** its own hash and its own lockout; unlock tokens are bound to user + session + peer, expire on
  inactivity, and die with the session.
- **Transport and browser:** HTTPS redirect (behind a proxy), `helmet` security headers, a strict Content-Security-Policy
  (`script-src 'self'`), CORS allow-list, `nosniff`, no-store on API responses.
- **Input:** schema validation on every route, request size limits, message length limits.
- **Access control:** every chat/message route checks the caller is a participant; the other participant's per-device
  settings are never exposed.
- **Secrets:** connection string and keys only from the environment; error text is redacted; `.gitignore` excludes
  `.env*`, key files, keystores and databases; no secrets in the browser bundle.
- **Logging:** no passwords, recovery codes, private codes, tokens or message text.
- **Dependencies:** `npm audit` reports 0 vulnerabilities (overrides pin `tar` and `ws` to patched versions).

---

## Security limitations

Please tell your users the truth:

- **Not end-to-end encrypted.** The server holds the key that encrypts messages at rest, so anyone with access to the server
  and its key can read stored messages. A vanishing message is readable by the server until it is opened and
  deleted. Cover messages are kept until deleted.
- **Cover mode and disguises protect against someone picking up your phone**, not against someone with technical
  access to the phone, your account, or the server.
- **Screenshots and photos of the screen:** the Android app blocks screenshots, a web app cannot. Nothing stops
  someone photographing the screen. "Vanishing" cannot make someone forget what they read.
- **Web apps cannot hide or rename themselves after install**, and cannot guarantee a notification is clean on every
  OS. Blink never puts message text in notifications while disguised, but the OS can still show that an app exists.
- **Recovery code loss is permanent** (see above).
- **Single instance:** unlock tokens and rate-limit counters live in memory.
- **Rotate secrets** if they are ever exposed, and keep the encryption key backed up.

---

## Project layout and API

```
shared/protocol.ts          types, username rules and limits shared by server and client
server/
  index.ts                  start-up (loads .env, checks config, connects to Atlas)
  app.ts                    Express, security headers, CORS, static files, cleanup timer
  routes.ts                 REST API
  realtime.ts               Socket.IO events, typing, presence
  devices.ts                device metadata parsing and naming
  security.ts               scrypt, tokens, recovery/private-code hashing, encryption vault
  rateLimit.ts              rate limiters and lockouts
  db/                       Mongo driver wrapper, schema (validators + indexes), in-memory test double port
  store/                    all database access
scripts/                    SQLite migration, PWA plugin (service worker build), native env check
client/src/                 React app (state.ts, components/, lib/)
client/public/              sw.js, offline.html, manifests, icons, boot.js
android/                    Capacitor Android project
tests/                      test suites; tests/e2e/server.ts for browser tests
render.yaml  Dockerfile  .env.example
```

REST (all under `/api`; `Authorization: Bearer <token>` except the open ones):

| Method | Path | |
| --- | --- | --- |
| GET | `/username/:name` | availability check |
| POST | `/register` | `{ username, password, confirmPassword, device }` → session + recovery code (shown once) |
| POST | `/login` | `{ username, password, device }` |
| POST | `/recover` | `{ username, recoveryCode, newPassword, confirmPassword, device }` → session + **new** recovery code |
| GET | `/me` | current user |
| POST | `/logout` | sign out this device |
| POST | `/me/password` | change / add password |
| POST | `/me/recovery-code` | new recovery code (needs password) |
| POST | `/me/code`, `/me/code/reset`, `/me/check-code` | set/change, reset (password + recovery code), verify private code |
| POST | `/me/lock` | lock all of this session's unlocked chats |
| GET / POST | `/me/devices`, `/me/devices/:id/revoke`, `/me/devices/revoke-others`, `/me/devices/revoke-all` | device management |
| GET | `/users/search?q=`, `/users/by-name/:name` | find people |
| GET | `/chats`, `/chats/:peerId` | chat list, waiting messages |
| POST | `/chats/:peerId/settings`, `/unlock`, `/reveal`, `/lock`, `/seen`, `/clear-kept` | per-device chat settings and cover control |
| POST | `/messages`, `/messages/:id/open` | send, reveal a vanishing message once |
| POST | `/me/disguise-icon` | invisible-icon crop |
| GET | `/health`, `/healthz` | health checks |

Socket.IO (server → client): `message:new`, `message:sent`, `message:delivered`, `message:opened`, `message:read`,
`message:expired`, `chat:update`, `typing`, `presence`, `session:revoked`.

To rename the app, change `APP_NAME` in `shared/protocol.ts`, the `<title>` in `client/index.html`, and the manifest.

## Ideas for next steps

- Real end-to-end encryption (device-generated keys, the server relays ciphertext only).
- Push notifications (Web Push / FCM) with neutral text.
- Photos and voice notes as view-once media.
- Redis (or Mongo) for unlock tokens and rate limits so you can run several instances.
- Blocking and reporting; account deletion.
