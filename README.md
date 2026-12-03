# StudyFlow

StudyFlow is a student planner web application with email/password authentication, Google sign-in support, and persistent study data.

**Live Website:** https://studyflow-avga.onrender.com

## Features

- Student study planner
- Email and password authentication
- Google authentication support
- Saved user data
- PostgreSQL database support using Neon
- Local development with JSON database storage

## Run Locally

### Requirements

- Node.js 20 or newer
- npm

### Installation

1. Clone the repository:

   ```bash
   git clone https://github.com/SohelyDas/study-flow_app.git
   ```

2. Open the project directory:

   ```bash
   cd study-flow_app
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

4. Start the server:

   ```bash
   npm start
   ```

5. Open the application:

   ```text
   http://localhost:3000
   ```

The local Node.js server serves both the frontend and API.

### Local Database

By default, the application uses:

```text
data/database.json
```

Local accounts and sessions are stored in this file.

Do not commit this file because it contains private account and session data.

If `DATABASE_URL` is configured, the application uses PostgreSQL instead of the local JSON database.

Opening the project with VS Code Live Server alone will not start the backend API.

## Production Deployment — Render

StudyFlow is deployed using **Render Web Services** with **Neon PostgreSQL** for persistent production database storage.

**Live Application:** https://studyflow-avga.onrender.com

### Deployment Configuration

| Setting | Value |
|---|---|
| Hosting | Render |
| Service Type | Web Service |
| Runtime | Node.js |
| Branch | `main` |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Database | Neon PostgreSQL |

### Environment Variables

Add the following environment variables in your Render dashboard under:

**Your Web Service → Environment**

| Variable | Description |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL connection string |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID (if Google sign-in is enabled) |

Keep all secrets private. Never commit database credentials, API keys, or `.env` files to GitHub.

### Database Setup

- The production application uses the existing Neon PostgreSQL database.
- Database tables are created automatically when the application first accesses the database.
- User accounts, sessions, and saved study data are stored in PostgreSQL.
- Existing local JSON accounts are not automatically migrated to Neon.

### Updating the Deployment

Render can automatically deploy new changes when commits are pushed to the connected GitHub repository.

```bash
git add .
git commit -m "Update StudyFlow"
git push origin main
```

## Optional Deployment — Vercel

The repository also includes Vercel serverless API routes under the `api/` directory.

To deploy using Vercel:

1. Import the GitHub repository into Vercel.
2. Configure the `DATABASE_URL` environment variable.
3. Add `GOOGLE_CLIENT_ID` if Google sign-in is enabled.
4. Deploy the application.
5. Test registration and login.

Vercel production API routes use Neon PostgreSQL rather than the local JSON database.

## Tests

Run the authentication API tests:

```bash
npm test
```

These tests do not require a live database connection.

## Important Notes

- Use Node.js 20 or newer.
- Never commit `.env` or private database credentials.
- Local development uses JSON storage unless `DATABASE_URL` is configured.
- Production deployment uses Neon PostgreSQL.
- Local JSON accounts are not automatically transferred to PostgreSQL.
