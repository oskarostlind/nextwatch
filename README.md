![NextWatch](docs/readme/banner.webp)

# NextWatch

Swipe through films and series on the streaming services you already pay for. Do it alone, or in a group until enough of you like the same title.

[nextwatch.se](https://www.nextwatch.se) · [App Store](https://apps.apple.com/se/app/id6778179190) · [Google Play](https://play.google.com/store/apps/details?id=com.nextwatch.app)

## What it does

- **Swipe deck** filtered by your streaming services, age limit and taste.
- **Group mode.** Join with a code and swipe the same deck. The services are pooled, and the age limit follows the youngest member.
- **"Pick for me".** One suggestion instead of a hundred, with a short reason.
- **Watchlist, ratings, friends and push notifications.**
- Web, iOS and Android from one codebase, in Swedish and English.

## How the recommendations work

The core is [`lib/unifiedRecs.ts`](lib/unifiedRecs.ts) and [`lib/tasteModel.ts`](lib/tasteModel.ts).

1. **Load** profiles, ratings and watchlists for everyone in the session.
2. **Fetch candidates** from TMDB, limited to the available streaming services and the age limit.
3. **Score** each title on stated genres, swipe behaviour, a Bayesian quality rating and recency. Old dislikes fade over time.
4. **Personalise** with keyword and people overlap against titles you liked and disliked.
5. **Diversify** with maximal marginal relevance, so the deck is not ten versions of the same film.

A [benchmark](docs/recs-benchmark-2026-08-14.md) (in Swedish) showed that 55% of a test deck was titles the user had already turned down. The deck now caps recycled titles at 20%.

"Pick for me" ([`lib/aiPick`](lib/aiPick)) sends the top candidates to Claude and asks for one. The answer is checked against the list that was sent, so it cannot suggest a title that is not there. If the call fails, a deterministic ranking picks instead.

## Stack

| | |
|---|---|
| App | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, Framer Motion |
| Native | Capacitor 8 for iOS and Android |
| Data | PostgreSQL, Prisma, TMDB API |
| Auth | Signed session cookies, Sign in with Apple |
| Payments | Stripe on the web, Apple and Google in-app purchases verified on the server |
| Tests | Playwright, run against the Vercel deployment |

## Run it locally

You need Node.js, a PostgreSQL database and a [TMDB](https://www.themoviedb.org/settings/api) API key.

```bash
npm install
npx prisma db push
npm run dev
```

Put these in `.env`:

| Variable | Used for |
|---|---|
| `DATABASE_URL` | PostgreSQL |
| `TMDB_V4_TOKEN`, `TMDB_API_KEY` | Titles and streaming availability |
| `SESSION_SECRET` | Signing session cookies |
| `ANTHROPIC_API_KEY` | "Pick for me" (optional) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments (optional) |

Run the end-to-end tests against any deployed URL:

```bash
E2E_BASE_URL=https://your-preview-url npm run test:e2e
```

## Where things are

```
app/         pages and API routes
lib/         recommendations, sessions, billing, push
components/  shared UI
prisma/      database schema
e2e/         Playwright tests
ios/ android/  Capacitor projects
```

This product uses the TMDB API but is not endorsed or certified by TMDB.
