# Adaptive automaticity scheduler

One pure scheduler in `lib/automaticity.ts` serves all three operations.

## Whole-operation progress

The scale averages every ordered fact in the current operation, regardless of
the selected practice subset. A wrong, assisted or unassessed fact earns zero
points. An unassessed fact remains distinct from an incorrect answer in history.
Each correct first answer with reliable timing earns:

- 500 points for accuracy.
- Up to 400 points for speed, calculated as `400 × min(1, 1500 / responseMs)`.
- Up to 100 points for spaced recall. Each successful qualifying check earns
  25 points. The last 25 require verified mastery over at least seven days.

The latest eligible performance determines the fact's score. Retrying, disputing
an answer, or missing a reliable timing measurement preserves prior speed evidence.
The maximum score on day one is 900. The bar can display 1,000 only when every
fact in that operation is currently verified and fast, even if rounding the
average would otherwise produce 1,000.

## Product defaults

All scheduling settings live in `lib/automaticity-config.ts`. These are configurable
product choices, not experimentally established optimal values or a claimed future
success probability.

- First substantive, unassisted correct answer at **≤1,500 ms** passes. Exactly
  1,500 passes; 1,501 does not. Faster passing answers earn identical schedules.
- A student has **5,000 ms** to begin an answer, separate from the speed target.
- Preferred training pool: at most 10 ordered prompts; reversed facts can both be active.
- No per-fact attempt limit. Every selected fact is always available for extra practice,
  including mastered facts and facts whose next check is in the future.
- Wrong/assisted: prefer 3 unrelated completions **and** 15 seconds before a retry.
- Very slow correct (>3,000 ms): prefer 4 completions **and** 20 seconds.
- Slow correct (1,501–3,000 ms): prefer 8 completions **and** 30 seconds.
- First fast training success: prefer 12 completions **and** 60 seconds. The second
  consecutive fast success moves it out of preferred training into verification;
  extra practice remains available.
- Cross-day checks use intervals of 1, 2, 4, 7, 14, then 30 days, anchored to actual
  completion timestamps. Late visits advance only one step.
- Four consecutive successful cold checks, on four distinct local dates and
  spanning at least seven actual days, establish current verified automaticity.
- In each ten presentations, four slots prioritize weak facts, three prioritize
  due checks, two prioritize unseen facts and one favors randomized maintenance.
  When no weak facts need training, the first slot favors due review and the
  other training slots favor unseen facts. The variety slot picks a random new
  fact if no maintenance is due. Every slot can borrow from another queue.

When no preferred queue can supply a question, extra practice fills the remaining
set from the selected facts. It favors less-practiced facts and avoids consecutive
identical questions when alternatives exist. A one-fact selection can repeat for the
whole set. Spacing and active-pool rules guide priority, never block practice or end
a set early. Extra attempts are recorded normally and update the latest-performance
score; wrong/slow answers return the fact to training. They cannot award cold-check
credit or advance the verification ladder. Users may immediately Repeat a completed
set as often as they want; the selected question count still defines each session.

Cold eligibility is captured before presentation. A 30-minute allowance lets a
student start a short daily round at a regular time even when the last repetition
yesterday occurred a few minutes later. A fact must be within 30 minutes of its
scheduled check or overdue. The last exposure to the ordered fact must be on a
different local date and at least 23 hours and 30 minutes ago. Other prompts with
the same answer among the last three completions can prime recall during that
interval, except for the reversed version. This rule applies across operations and
resumed sessions. Learner timezone is captured from the device on migration and
persisted. Elapsed intervals use absolute time.

## Stages and reporting

`UNASSESSED` → Not assessed; `TRAINING` → Building speed; `VERIFYING` → Fast in
practice; verifying; `MAINTENANCE` → Verified automatic.

A fast first assessment enters VERIFYING with a next-day check and **zero** cold
successes. A later slow/wrong/assisted answer returns the fact to TRAINING, resets
the current verification streak and preserves `everVerifiedAutomatic`. Reverification
requires a fresh qualifying streak. Overdue alone is not failure.

The purple/gold 0–1,000 bar uses whole-operation latest-performance credit as described
above. Stage counts, assessed coverage, due checks, cold correctness and cold
within-target correctness remain separate. Per-fact status shows pending checks
and previously verified facts needing recheck.
Session accuracy/average time remain useful history, but do not award verification.

## Storage, migration and session semantics

Apply `supabase/migrations/008_automaticity_scheduler.sql` before deploying the app.
It adds `students.automaticity` and `attempts.automaticity_audit` JSONB columns under
existing owner/admin RLS. It changes no privileges and deletes no records.

The versioned snapshot retains ordered fact records, recent exposures, current
attempts and the active session. Archived check totals contribute to reports
alongside recent attempts. Completed session history carries the original attempt
audit. No audio is stored.

Old sessions and card statistics remain. Their records cannot reliably distinguish
first answers, assistance, prompt exposure and qualifying cold checks, so their old
mastery badges do not become verified achievement. Legacy attempt counts/status and
latest known exposure are retained, and facts receive fresh assessment under these
rules. Old FSRS fields/module remain for historical compatibility but no longer
choose practice questions or award current verification.

Existing ranges are preserved: addition 1–9 (81 ordered prompts); subtraction
operands 1–10 with positive results only (45); multiplication 2–12 (121). IDs retain
their existing hyphen format. Reversals of addition/multiplication are independent
for achievement, exposure spacing, retry completion counts, adjacency and active-pool
selection. Practicing 7 × 9 cannot delay verification or change mastery for 9 × 7.
Other same-answer prompts still follow the existing anti-priming rules. Subtraction
remains ordered. Excluding facts does not delete their state. Historical family IDs
remain audit metadata; eligibility reads factId, so old snapshots need no migration.

Reload resumes the original session/configuration with its counts, warm streaks,
allocation position and pending retries. An interrupted prompt becomes ungraded
ABANDONED exposure; a technical retry cannot manufacture another cold check.
Open corrective feedback is conservatively treated as exposed until resume/end.
Exit ends and records the session, including early exits; Repeat explicitly starts
a new session with retained settings. Small decks and spacing constraints never
force an early finish. Existing saved sessions at the former five-attempt cap can
continue without a migration or reset.

Presentation IDs remain UUID-compatible with the existing attempts table. Duplicate
and stale result IDs do not grade again. Recognition callbacks still use the existing
recognizer-identity guard. A correction after supplied feedback preserves the original
first-answer outcome. Explicit “I don't know” and captured silence through the answer
deadline are failures; capture/network failures and detected speech without a usable
transcript are ungraded technical events.

Deleting a visible history session retains learned scheduling state.

## Practice saves and recovery

Each learner has a separate IndexedDB checkpoint. The browser stores a completed
round and its learning state together, and keeps the round queued until the
server confirms it. Normal cloud checkpoints follow the first answer, every
fifth answer, pause and finish. Reopening the learner or reconnecting retries
pending uploads. If browser storage fails, keep the page open until sync succeeds.

The server compares revisions before replacing the scheduler. Conflicting
completed rounds with the same ID keep their shared answers once and save
the different answers as another round. Only one unfinished round is
resumable at a time. The scheduler retains evidence from up to eight other
unfinished rounds. Completed answers remain in separate session history.

The five-second window applies to the start of speech. Timeouts count as
incorrect and are excluded from spoken averages. Recognition can finish
after the window closes. A partial number alone never earns a grade.

## Optional daily challenge

Each operation has its own daily challenge. The student’s stored time zone determines the day. The first start pins five ordered facts for that operation and day. The selection favors due recall checks, practice on difficult facts and new material, with least-recently reviewed facts available to fill gaps. A stable daily order breaks ties and different numerical answers are preferred. The ordinary scheduler randomizes presentation and determines which answers qualify for spaced recall.

Ten graded answers complete the challenge. A disputed or unrecognized answer left unscored gets a replacement. Students can repeat a challenge, finish early, or practice any regular selection. Completing a challenge records participation without granting automatic mastery. The preview shows the mix without revealing the five prompts.

## Achievements and reports

Achievements are separate for each student and operation. The fact map still reflects current mastery after a lapse.

| Achievement | Evidence |
| --- | --- |
| Lightning recall | Three different facts answered correctly within 1.50 seconds on the first try |
| Memory master | Three different facts recalled quickly on later qualifying checks |
| Personal best | A faster first-try average on a later day for the same set of at least three distinct facts, all correct and timed |
| Comeback | Mastering a previously missed fact |
| Perfect table | Simultaneous mastery of a complete first-operand group of at least five facts |
| Consistency | At least three different facts answered correctly on each of three days, with gaps allowed |
| Subject champion | Simultaneous mastery of every ordered fact in the operation |

Perfect table and Subject champion remain earned after a later lapse. Comparisons such as Personal best and Consistency use saved sessions, so removing history can change them. The report compares up to three recent rounds with an equal number of earlier rounds. It compares speed only with at least three matching timed, correct facts in both groups. Students can open a suggested set in practice setup and adjust the facts and question count.

## Validation

Run from `web`:

```text
node --test tests/*.test.mjs
npm run lint
npx tsc --noEmit
npm run build
```

The suite includes a fake-clock Day 0 (3800→2300→1400→1200) and Day 1/3/7/14
verification sequence followed by a maintenance speed lapse. It also covers
ten repetitions at the same time on 16 days, three weeks of daily multiplication
rounds, same-day progress limits, archived totals, resume and retry behavior,
reversals, DST, unrestricted practice, assistance and stale result IDs.

## Limits

- Stored device timezone has no new editing UI. Reliable elapsed timing assumes
  the device wall clock is reasonable; speech timing is the pre-existing mechanism.
- A captured silent window is indistinguishable from a microphone that supplies
  silence without reporting a device error. Reported technical failures remain
  ungraded; the scheduler does not redesign audio diagnostics.
