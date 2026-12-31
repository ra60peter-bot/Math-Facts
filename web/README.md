# Auto Math Facts web app

The voice-only Next.js application at [automathfacts.com](https://automathfacts.com) uses Supabase for accounts and cross-device progress. Each student can choose addition, subtraction or multiplication, any set of facts and a round length. Students can also select a single times table or focus on their toughest 5, 10, 15, 20 or 30 practiced facts.

**Toughest 5** shows up to five facts the student has tried and has yet to master in the selected operation. Recent mistakes weigh most, followed by slower correct answers. **Next Toughest 5** uses the updated ranking after each round, while **Repeat this round** keeps the original set. A mastered fact becomes eligible again if it slips out of mastery.

## Run locally

Use Node.js 22.13 or later. From this directory, run `npm ci` and `npm run dev`, then open [localhost](http://localhost:3000). The preparation script caches the number-recognition model on first use. With no Supabase configuration, the app uses local profiles. To exercise accounts, use a development project and set the variables in [.env.example](.env.example) in your own ignored `.env.local` file.

## Accounts and deployment

- For a new database, apply [Supabase migrations](supabase/migrations) in order through `010_recoverable_deletion.sql`. Keep the service role key on the server. Configure the site URL and allow the local and deployed `/auth/callback` routes in Supabase Auth. Enable email and the administrator’s Google provider. Disable public signup.
- An administrator invites account owners. An expired link can be replaced through **Resend setup email**. Owners set a password, sign in on a device and manage their own students. Students use the family picker without a password and can practice and read their own results. See [profile access](PROFILE-ACCESS.md).
- The **Recently deleted** controls allow recovery of students and accounts for 30 days. Session deletion is a separate action.
- The production Vercel project uses this directory as its project root and deploys from the repository’s main branch. Before publishing, preserve the previous commit and any local work separately. Verify production after deployment. A code rollback should leave student records untouched.

## Practice and progress

- **Start practice** uses the selected facts. The optional daily challenge selects five facts for ten scored questions. Both paths share the [adaptive scheduler](AUTOMATICITY.md), accuracy rules, spoken timing, history and progress sync.
- The default number recognizer runs locally using Vosk. Browser recognition is a fallback and may send speech to the browser’s recognition service. The app records recognized text, timing and results. It does not upload raw audio to the app server.
- The timer starts when the question is displayed. Speech onset stops it when a usable signal is available. Recognition may finish later. Reliable correct responses within 1.50 seconds meet the speed goal. A five-second timeout counts as wrong and stays out of spoken averages. Unclear and disputed answers can be left unscored and replaced.
- **My progress** shows accuracy, timing and a practice suggestion, then a fact map, achievements, an expandable written summary and detailed records. Each operation has a separate 0–1,000 scale. Reversed facts are independent.
- For connected learners, the app keeps local checkpoints and a pending upload queue in IndexedDB, with a browser-storage fallback. Completed sessions sync in the background. Full history loads on demand. Local practice during an outage still depends on a loaded app, working speech engine and suitable device access.

## Code map

| Area | Entry points |
| --- | --- |
| Student setup and navigation | [App frame](components/app-frame.tsx), [practice setup](components/practice-setup.tsx), [fact grid](components/fact-grid.tsx) |
| Practice lifecycle | [App controller](components/math-facts-app.tsx), [recognition hook](components/use-answer-recognition.ts), [practice metrics](lib/practice-metrics.ts) |
| Learning | [Scheduler](lib/automaticity.ts), [daily challenge](lib/daily-challenge.ts), [achievements](lib/achievements.ts) |
| Reports | [Round results](components/round-results.tsx), [session history](components/session-history.tsx), [progress report](lib/progress-report.ts) |
| Data | [Sync](lib/practice-sync.ts), [checkpoints](lib/progress-checkpoint.ts), [local profiles](lib/local-profiles.ts) |
| Accounts | [Picker](components/profile-gate.tsx), [management](components/account-management.tsx), [server routes](app/api) |

## Release checks

Run these commands from this directory with the connected-account UI enabled for browser tests. The [browser test guide](BROWSER-TESTS.md) includes isolated build settings.

```sh
node --test tests/*.test.mjs
npm run build
npx tsc --noEmit --incremental false
npm run lint -- --max-warnings 0
npm run test:browser
```

From the repository root, check the design prototype and legacy desktop scoring separately.

```sh
node --test design-review/*.test.cjs
node design-review/typecheck.cjs
python -B -m unittest test_desktop_mastery
```
