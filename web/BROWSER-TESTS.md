# Browser regression checks

Run the browser suite from `web` after a production build. Use Node 22.13 or later and a desktop Chrome installation or Playwright Chromium.

## Run locally

1. Run `npm ci`. To use Playwright’s browser, run `npx playwright-core install chromium`. The runner uses that installation when available and otherwise launches installed Chrome. You can select an installed browser with `QA_BROWSER=chrome` or `QA_BROWSER=msedge`.
2. Build the connected-account UI with `npm run build`. The public Supabase settings must be present at **build time**. For an isolated build, set `NEXT_PUBLIC_SUPABASE_URL=https://project.example.invalid` and `NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-anon-key` in the current shell only. Keep these placeholder values out of deployment settings. The first build may download the 40 MB speech model.
3. Run `npm run test:browser`. Repeat the build when application code changes. The suite uses the current `.next` output and requires no running server.

If you already have the dependencies and build, the direct command is `node --test --test-concurrency=1 tests/e2e/*.test.mjs`. To run one case, use a title fragment such as `node --test --test-name-pattern="interrupted" tests/e2e/practice.test.mjs`.

## What the suite exercises

- Owner and student switching, delayed progress responses, the password prompt and the read-only student history.
- A 1,050-answer history, cached page loads, timeouts, answer details, subject filtering and on-demand Admin requests.
- Speech permission and capture errors, retry, automatic advance on correct answers, manual advance on incorrect answers and repeat practice. A simulated clock separates speech onset from final transcription and checks the five-second silence deadline.
- A paused round resumed after refresh, including the original student, question count, ordered fact and prior answers.
- Disputed and unintelligible answers, replacement questions, offline storage, an interrupted upload and a single successful sync after reload.
- A suggested fact sent back to practice, the full summary, achievements and daily challenge completion by subject. Checks cover first-use microphone setup, interrupted rounds, repeat practice and resuming after refresh.
- Setup at 1280 × 720, 390 × 844 and 320 × 650, legible student names, usable controls, selection changes and mobile access to Start after scrolling.

Each test gets a fresh, disposable browser context. Playwright serves the built page and static assets from disk under a reserved `.invalid` origin, blocks external requests and substitutes an in-memory family and API. The browser uses real React rendering, IndexedDB, local storage and controls. Synthetic speech events exercise the browser-recognition path without a microphone. All fixtures live in `tests/e2e`. There is no test login, fixture endpoint or synthetic speech mode in the deployed app.

## Check separately before a release

Use a dedicated test family for any connected checks.

- Confirm that a real owner can unlock their account, switch to a student and see only that student’s history. Check server authorization and database migrations with the existing backend tests.
- On a phone running Safari and Chrome, grant microphone permission and answer several questions in succession. Check single words, multi-word numbers, five seconds of silence and resuming after an interruption.
- On desktop Chrome and Edge, check both local number recognition and browser recognition. Listen for success audio and confirm that motion and music preferences work with a real celebration.
- On a small screen, open a long report, change subjects, return to practice and verify that the fact grid and action buttons are comfortable to use.

The automated checks cover simulated service failures and browser layout. Physical devices, microphone hardware, live speech engines, provider sign-in and the deployed API each need their own verification.
