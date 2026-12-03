# StudyFlow

StudyFlow is a student planner with email/Google authentication and saved study data.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000`.

The local Node server serves both the app and its API. Local accounts are stored in `data/database.json`. Do not commit that file; it contains private account and session data. Opening the page with Live Server alone does not start the API.

## Deploy on Vercel

The repository includes Vercel serverless API routes under `api/`. Production account data is stored in PostgreSQL, not in the local JSON file.

1. Connect this repository to Vercel and deploy the project.
2. Create a PostgreSQL database with a provider such as Neon.
3. Add the provider's connection string as the `DATABASE_URL` environment variable in the Vercel project. Keep it secret; do not commit it.
4. Redeploy after setting the environment variable.
5. Open the Vercel website and test account creation.

The API creates its tables automatically on first use. Without `DATABASE_URL`, API requests return a clear configuration error. Existing local JSON accounts are not automatically copied to PostgreSQL.

To enable Google sign-in, also set `GOOGLE_CLIENT_ID` in the Vercel project environment.

## Tests

Run `npm test` to test the authentication API routes without connecting to a database.
