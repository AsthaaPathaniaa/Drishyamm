# Feature checks

`features.test.js` starts the whole backend on a real, empty MySQL database and uses each
feature through the same HTTP requests the website sends. GitHub runs it on every pull request
into `main` and `production` (check name: **Features (whole backend + MySQL)**).

| # | Feature area |
|---|---|
| 1 | Database: migrations match the code |
| 2 | Access: every API route needs a sign-in |
| 3 | Sign-in |
| 4 | Cameras and recorders, settings, camera limit |
| 5 | Privacy between customers |
| 6 | Live view |
| 7 | Recordings |
| 8 | Monitor wall and sites |
| 9 | AI alerts |
| 10 | Restricted zones and room counting |
| 11 | Team roles, plans, cases, reports, admin console |
| 12 | Every list/status request answers without crashing |

Checks 1, 2 and 12 read the app's own list of tables and routes, so **new routes and tables are
covered automatically**.

## Run it locally

With the local stack's MySQL running, from `backend/`:

```bash
DB_HOST=127.0.0.1 DB_PORT=3307 DB_USER=root DB_PASSWORD=<local MySQL root password> npm run test:features
```

It creates and resets its own database, `drishyam_features_test`. Your normal data is not touched,
and no real camera, bucket or mailbox is contacted.

## Adding a feature

Add its main steps to the matching test, or a new numbered one: do the action, read it back, and
check that a second customer (`other`) cannot see it. If check 2 lists your route, add
`authenticate` to it; put it on the `PUBLIC` list only if it must work without a sign-in.

## What it does not cover

Real cameras, real video in a browser, the AI models (they have their own checks), cloud storage,
payments and email delivery.
