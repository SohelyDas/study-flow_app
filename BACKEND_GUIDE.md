# StudyFlow — Backend Guide

## 1. Architecture

```
Browser (index.html + app.js)
        │  fetch("/api/...")   Authorization: Bearer <token>
        ▼
  ┌───────────────────────────── same handler ─────────────────────────────┐
  │ lib/auth-api.js   routes, validation, password hashing, sessions        │
  └──────────────┬──────────────────────────────────────┬──────────────────┘
        local (npm start)                       production (Vercel)
        server.js                               api/[...path].js
        lib/json-store.js → data/database.json  lib/pg-store.js → PostgreSQL (Neon)
```

One API handler, two storage back-ends. Locally the data lives in a JSON file; on
Vercel it lives in PostgreSQL. Vercel's filesystem is read-only, so the JSON store
cannot be used there.

| File | Responsibility |
|---|---|
| `server.js` | Local server: runs the API and serves the public frontend files only |
| `lib/auth-api.js` | All API routes, validation, scrypt password hashing, sessions, login throttling |
| `lib/json-store.js` | Local storage (`data/database.json`) |
| `lib/pg-store.js` | PostgreSQL storage; creates tables automatically |
| `lib/google-auth.js` | Verifies Google ID tokens |
| `lib/mailer.js` | Sends the password-reset email through SMTP (nodemailer) |
| `api/[...path].js` | Vercel entry point for every `/api/*` request |
| `test/auth-api.test.js` | Automated API tests (`npm test`) |

## 2. Run locally

1. Install Node.js **20 or newer** (`node -v`). nodemailer 10 does not support Node 18.
2. In the project folder run `npm install`.
3. Copy `.env.example` to `.env` (the file name must start with a dot).
4. For email login only, no values are required. Leave `DATABASE_URL` unset locally.
5. `npm start`, then open `http://localhost:3000`.
6. `npm test` runs the API tests (no database needed).

Open the address printed in the terminal. The page calls the API on the same address. Only
when the page comes from a static server such as VS Code Live Server (ports 5500–5503, 5173,
4173) or from `file://` does `app.js` call `http://localhost:3000`, so in that case the
backend must be running on port 3000.

## 3. API reference

| Method and path | Auth | Body | Success response |
|---|---|---|---|
| `GET /api/config` | no | — | `{ googleClientId }` |
| `POST /api/auth/register` | no | `name, email, password, type, institution` | `201 { token, user, data }` |
| `POST /api/auth/login` | no | `email, password` | `{ token, user, data }` |
| `POST /api/auth/forgot-password` | no | `email` | Generic confirmation; sends a one-time reset link |
| `POST /api/auth/reset-password` | no | `email, token, password` | Updates the password and revokes existing sessions |
| `POST /api/auth/google` | no | `credential` | `{ token, user, data }` |
| `POST /api/auth/logout` | Bearer | — | `{ ok: true }` |
| `GET /api/user/me` | Bearer | — | `{ user, data }` |
| `PUT /api/user/data` | Bearer | study state object | `{ ok: true }` |

Errors always have the form `{ "error": "message" }` with a meaningful status:
400 invalid input, 401 not logged in or bad credentials, 405 wrong method, 409 email
already registered, 413 payload too large, 429 too many login attempts, 503 not configured.

## 4. How authentication works

1. Passwords are hashed with scrypt and a random salt. The plain password is never stored.
2. On login the server creates a random 256-bit token and returns it once. Only its
   SHA-256 hash is stored, so a leaked database cannot be used to impersonate users.
3. The browser sends the token as `Authorization: Bearer <token>`. Sessions last 30 days
   and are deleted on logout.
4. Login and "unknown email" take the same time and return the same message, so the API
   does not reveal which emails are registered. After 8 failed attempts the client is
   blocked for 15 minutes (per server instance).
5. `PUT /api/user/data` only accepts the known study fields (`profile, goals, tasks,
   sessions, reminders, streak, lastActiveDate, currentFilter, currentPlannerTab`) and
   rejects bodies above about 900 KB.

## 5. Google sign-in setup

1. Open Google Cloud Console → APIs & Services → OAuth consent screen. Configure it
   (External, app name, support email).
2. Credentials → Create credentials → OAuth client ID → **Web application**.
3. Authorized JavaScript origins: add `http://localhost:3000` and your production URL
   (for example `https://your-app.vercel.app`). No redirect URI is needed for the
   Google Identity Services button.
4. Copy the client ID into `.env` as `GOOGLE_CLIENT_ID` (and into Vercel, see below).
5. Restart the server. The Google button appears once `/api/config` returns the ID.

Vercel preview URLs change on every deploy and are not on the allowed-origins list, so
Google sign-in works only on the origins you added.

## 6. Deploy on Vercel with PostgreSQL (Neon)

1. Push the project to GitHub. Confirm that `.env`, `node_modules/` and
   `data/database.json` are **not** in the repository.
2. Create a free project at neon.tech. Copy the connection string. For serverless, the
   **pooled** string (host contains `-pooler`) is recommended. It must end with
   `?sslmode=require`.
3. In Vercel, import the GitHub repository. No build command is needed.
4. Project → Settings → Environment Variables, add for Production (and Preview):
   - `DATABASE_URL` = the Neon string
   - `GOOGLE_CLIENT_ID` = your client ID (optional)
5. **Redeploy.** Environment variables apply only to new deployments.
6. Verify:
   - `https://YOUR-APP.vercel.app/api/config` returns JSON (not an HTML page and not a 503).
   - Create an account on the site, then check Neon → Tables: `users` and `sessions` exist.
7. If something fails, open Vercel → Deployments → Functions/Logs for the error.

Local accounts in `data/database.json` are not copied to PostgreSQL automatically.
Users simply register again on the live site.

## 7. Password recovery email

Password recovery requires an SMTP account. Set these environment variables locally
in `.env` and in Vercel's project settings, then redeploy:

- `APP_URL` = the public app origin, such as `https://your-app.vercel.app`
- `SMTP_HOST`, `SMTP_PORT` (`587` for STARTTLS, `465` for implicit TLS), `SMTP_USER`, `SMTP_PASS`
- `SMTP_FROM` = the verified sender address

The app emails a single-use link that expires after 15 minutes. Reset tokens are stored
as hashes, and a successful password reset revokes the user's existing sessions. Until
SMTP and `APP_URL` are configured, the recovery form reports that the feature is not
configured. For Gmail, enable 2-step verification and use an **App password** as
`SMTP_PASS` (your normal password will be rejected). If a send fails, the visitor still sees
the generic confirmation (so account existence is not revealed); the reason is printed in the
server log (`Could not send password reset email: ...`). Passwords are never saved in browser storage; “Remember me” stores only the
login session token.

## 8. Security checklist

- [ ] `.env` and `data/database.json` are in `.gitignore` and were never committed
- [ ] The repository contains a real `.gitignore` (not `_gitignore`)
- [ ] `server.js` serves only the files in `PUBLIC_FILES` / `assets/`
- [ ] `DATABASE_URL` is set only in Vercel's settings, never in code
- [ ] If a secret was ever committed, rotate it (new Neon password, new Google client) because deleting the file does not remove it from git history
- [ ] Always serve over HTTPS (Vercel does this automatically)
- [ ] When you add a new frontend file, add it to `PUBLIC_FILES` in `server.js`

## 9. Troubleshooting

**First step for any connection problem: run `npm run doctor`.** It checks Node, the files, the
dependencies, the port, starts a temporary server and tests it the way the browser does, and tells
you exactly what to fix.


| Symptom | Cause and fix |
|---|---|
| `Cannot find module './lib/auth-api'` | The `lib/` folder is missing from the project or the repository |
| Works on `http://localhost:3000` but not when you double-click `index.html` | Open the app through the server address, not the file. (Development builds also allow `file://`; production never does.) |
| "Could not connect to StudyFlow" | The server is not running. Check the terminal: `Cannot find module './lib/auth-api'` means the `lib/` folder is missing; `EADDRINUSE` means the port is taken |
| `/api/...` returns the website's HTML | `api/` folder missing or not deployed |
| Create Account reports that the API route was not found (404) | Start the local backend with `npm start` and open `http://localhost:3000`, or redeploy the Vercel project with the `api/` folder included |
| Password recovery says it is not configured | Set the SMTP variables and `APP_URL`, then restart or redeploy |
| 503 "DATABASE_URL is missing" | Variable not set, or you did not redeploy afterwards |
| Google button says "not configured" | `GOOGLE_CLIENT_ID` not set, or server not restarted |
| Google button missing but no error | Current origin not in Authorized JavaScript origins |
| 429 on login | Too many wrong passwords; wait 15 minutes |
| Changes not saved after logging out and in | Check the Network tab for a failing `PUT /api/user/data` |

## 10. Limits to know about

- The login throttle lives in memory, so on serverless it is per instance, not global.
  For a stronger guarantee use a shared store (for example Upstash Redis).
- Study data is saved as one JSON document per user. That is simple and fine for a
  planner; if you later need queries across tasks (analytics, sharing), move tasks into
  their own table.
- "Forgot password?" is throttled (3 emails per address and 10 requests per IP per hour), but
  like the login throttle the counters live in memory. Sending the email takes slightly longer
  for real accounts, which a determined attacker could measure.
- Auth tokens are kept in `localStorage`, so any XSS bug can read them. Keep escaping all
  user text (`escHtml`) before using `innerHTML`.
