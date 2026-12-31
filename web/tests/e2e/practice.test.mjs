import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { begin, button, choose, launch, learnerA, learnerB, listen, say, speechError, startBrowser } from "./fixture.mjs";

let browser;
before(async () => { browser = await startBrowser(); });
after(async () => { await browser?.close(); });

const hasName = (page, name) => page.getByRole("heading", { name }).waitFor();
const speakAnswer = async page => {
  await listen(page);
  const expression = await page.getByRole("region", { name: "Current question" }).innerText();
  const [, a, op, b] = expression.match(/(\d+)\s*([+×−])\s*(\d+)/);
  const result = op === "+" ? Number(a) + Number(b) : op === "×" ? a * b : a - b;
  await say(page, String(result));
};
async function enterStudent(page) {
  await button(page, /Test Bo.*practice/i).click();
  await button(page, /^Start practice/).waitFor();
}

test("Toughest 5 refreshes from the student's latest result and survives a reload", async t => {
  const { page, api } = await launch(t, browser);
  const seed = api.rounds.get(learnerA)[0];
  api.rounds.set(learnerB, [{ ...seed, id: "33333333-3333-4333-8333-000000000001",
    attempts: seed.attempts.slice(0, 6).map((attempt, i) => ({
      ...attempt, fact: `${i + 2} × 2`, correct: false, answerCorrect: false, heard: "zero", responseMs: 1000,
    })),
  }]);
  await enterStudent(page);
  await button(page, /Multiplication$/).click();
  await choose(page, /toughest facts/i, "Toughest 5");
  const list = page.getByRole("region", { name: "My toughest 5" }).getByRole("listitem");
  await list.first().waitFor();
  const initial = await list.allTextContents();
  assert.deepEqual(initial, ["2 × 2", "3 × 2", "4 × 2", "5 × 2", "6 × 2"]);
  await button(page, /^Start practice/).click();
  await speakAnswer(page);
  await page.getByText(/Correct!/).first().waitFor();
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const answered = api.rounds.get(learnerB)[0].attempts[0].fact;
  assert.ok(initial.includes(answered));
  const updated = [...initial.filter(fact => fact !== answered), "7 × 2"];
  await button(page, /Next Toughest 5/).click();
  await listen(page);
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const saved = api.uploads.at(-1).progress.automaticity.session;
  assert.deepEqual(saved.factIds, updated.map(fact => "mul-" + fact.replace(" × ", "-")));
  await page.reload();
  await enterStudent(page);
  await list.first().waitFor();
  assert.deepEqual(await list.allTextContents(), updated);
});

test("an owner can switch during loading, and student access stays read-only", async t => {
  const { page, api } = await launch(t, browser);
  await begin(page);
  await button(page, /Multiplication$/).click();
  const hold = Promise.withResolvers();
  t.after(() => hold.resolve());
  api.pauseSnapshot = id => id === learnerB ? hold.promise : undefined;
  await choose(page, /^Student$/, "Test Bo");
  await page.getByText(/Loading progress/).waitFor();
  assert.equal(await button(page, /^Start practice/).count(), 0);
  assert.equal(await page.getByRole("progressbar", { name: /Multiplication/ }).count(), 0);
  await choose(page, /^Student$/, "Test Ada");
  await button(page, /^Start practice/).waitFor();
  hold.resolve();
  await button(page, /History$/).click();
  await page.getByRole("region", { name: "Test Ada history and progress" }).waitFor();
  assert.equal(await button(page, /Delete session from/).count(), 21);
  await button(page, /Switch User/i).click();
  await button(page, /QA Parent.*Password required/i).click();
  await page.getByLabel("Password", { exact: true }).waitFor();
  await button(page, /Back to people/).click();
  await button(page, /Test Bo.*practice/i).click();
  await button(page, /^Start practice/).waitFor();
  assert.equal(await button(page, /Family controls|Admin/).count(), 0);
  assert.equal(await page.getByRole("combobox", { name: /^Student$/ }).count(), 0);
  await button(page, /History$/).click();
  await page.getByText("No sessions yet.").waitFor();
  assert.equal(await button(page, /Delete|View questions/).count(), 0);
  assert.equal(api.uploads.length, 0);
});

test("1,050 answers are paged on demand, cached across visits and attributed to the right operation", async t => {
  const { page, api } = await launch(t, browser);
  const pages = () => api.requests.filter(r => r.query.has("history")).length;
  await begin(page);
  await button(page, /Multiplication$/).click();
  assert.equal(pages(), 0);
  await button(page, /See my progress/).click();
  await page.getByRole("progressbar", { name: "Multiplication progress" }).waitFor();
  assert.equal(pages(), 3);
  await page.getByRole("tab", { name: "Sessions", exact: true }).click();
  const view = button(page, /View questions for Multiplication/);
  assert.equal(await view.count(), 21);
  assert.equal(await page.getByRole("row", { name: /Multiplication 50 50% 1\.00s/ }).count(), 21);
  await view.last().click();
  assert.equal(await page.getByRole("cell", { name: "Time ran out" }).count(), 25);
  await page.reload();
  await hasName(page, /^Students$/);
  await begin(page);
  await button(page, /Multiplication$/).click();
  const focus = page.getByRole("combobox", { name: /toughest facts|worst facts/i });
  await focus.selectOption({ index: 1 });
  await page.getByText(/2 facts selected|2 multiplication facts chosen|Only 2 facts/i).first().waitFor();
  assert.equal(pages(), 3, "A reloaded app fetched answers already in IndexedDB");
  assert.ok(api.requests.filter(r => r.query.has("manifest")).length >= 2);
});

test("Admin retrieves one family and one history page only when requested", async t => {
  const { page, api } = await launch(t, browser, { role: "admin" });
  const queries = () => api.requests.filter(r => r.pathname === "/api/users");
  await button(page, /^Admin$/).click();
  await button(page, /^Manage$/).waitFor();
  assert.equal(queries().length, 1);
  assert.equal(await button(page, /^View history$/).count(), 0);
  await button(page, /^Manage$/).click();
  await page.getByRole("row", { name: /Test Ada/ }).getByRole("button", { name: "View history" }).click();
  await button(page, /Show older sessions/).waitFor();
  assert.equal(queries().length, 3);
  assert.equal(queries().at(-1).query.get("studentId"), learnerA);
  assert.equal(await button(page, /View questions for/).count(), 10);
  await page.getByRole("tab", { name: /Progress report/ }).click();
  await page.getByRole("combobox", { name: /Operation/ }).waitFor();
  assert.equal(queries().length, 5);
  await page.getByRole("tab", { name: "Sessions", exact: true }).click();
  assert.equal(await button(page, /View questions for/).count(), 21);
  assert.equal(await page.getByRole("row", { name: /Multiplication 50 50% 1\.00s/ }).count(), 21);
});

test("a failed sound check and a practice capture error can recover without scoring either failure", async t => {
  const { page, api } = await launch(t, browser, { confirmed: false });
  await enterStudent(page);
  await button(page, /^Start practice/).click();
  await button(page, "Try the microphone").click();
  await hasName(page, /Say a number/);
  await speechError(page, "not-allowed");
  await page.getByText(/Microphone access is blocked/).waitFor();
  await button(page, "Try the microphone").click();
  await hasName(page, /Say a number/);
  await say(page, "eight");
  await button(page, /Start my round/).click();
  await listen(page);
  await speechError(page, "audio-capture");
  await button(page, /Try microphone again/).waitFor();
  assert.equal(await page.getByRole("progressbar", { name: "Questions answered" }).getAttribute("aria-valuenow"), "0");
  await button(page, /Try microphone again/).click();
  await speakAnswer(page);
  await page.getByText(/Correct!/).first().waitFor();
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const saved = api.rounds.get(learnerB);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].attempts.length, 1);
  assert.equal(saved[0].attempts[0].answerCorrect, true);
  assert.equal(saved[0].attempts[0].audit.retry, true);
  await button(page, /Repeat this round/).click();
  await listen(page);
  assert.equal(await button(page, /Try the microphone/).count(), 0);
});

test("an interrupted offline round and unscored replacements survive a reload and upload exactly once", async t => {
  const { page, context, api } = await launch(t, browser);
  await enterStudent(page);
  await button(page, /^Start practice/).click();
  await listen(page);
  await context.setOffline(true);
  await say(page, "twenty", false);
  await page.getByText("Heard: twenty", { exact: true }).waitFor();
  assert.equal(await button(page, /Next question/).count(), 0);
  await say(page, "twenty eight");
  await button(page, /That.s not what I said/).click();
  await listen(page);
  await say(page, "purple cat");
  await button(page, /^Move on$/).click();
  await speakAnswer(page);
  await page.getByText(/Correct!/).first().waitFor();
  await listen(page); // Automatic advancement after a correct answer.
  await button(page, /End round early/).click();
  await page.getByText(/Waiting to sync/).waitFor();
  assert.equal(api.uploads.length, 0);
  api.failUploads = true;
  const interrupted = page.waitForEvent("requestfailed", request => request.method() === "POST" &&
    request.url().includes("/api/progress"));
  await context.setOffline(false);
  await interrupted;
  await button(page, /Retry sync/).waitFor();
  await page.reload();
  await hasName(page, /^Students$/);
  api.failUploads = false;
  const synced = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url().includes("/api/progress") && response.ok());
  await enterStudent(page);
  await synced;
  assert.equal(api.rounds.get(learnerA).length, 21);
  const rounds = api.rounds.get(learnerB);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].attempts.length, 3);
  const [disputed, unclear, correct] = rounds[0].attempts;
  assert.equal(disputed.audit.disputed, true);
  assert.equal(disputed.heard, "twenty eight");
  assert.equal(unclear.audit.unrecognized, true);
  assert.equal(unclear.heard, "purple cat");
  assert.equal(correct.answerCorrect, true);
  assert.deepEqual(api.completed, [rounds[0].id]);
  await button(page, /History$/).click();
  await button(page, /View questions for Addition/).click();
  assert.equal(await page.getByText(/Unscored ·/).count(), 2);
  assert.equal(await button(page, /Delete session/).count(), 0);
});

test("the progress report suggests a missed fact and hands just that orientation back to practice", async t => {
  const { page, api } = await launch(t, browser);
  await begin(page);
  await button(page, /Multiplication$/).click();
  await button(page, /See my progress/).click();
  const suggestions = page.getByRole("list", { name: "Suggested facts" });
  await suggestions.waitFor();
  assert.equal(await suggestions.getByRole("listitem").count(), 1);
  assert.match(await suggestions.innerText(), /4 × 5/);
  const summary = page.getByRole("region", { name: /Your progress summary/ });
  assert.equal(await summary.isVisible(), false);
  await page.getByText("Full progress summary", { exact: true }).click();
  await summary.waitFor();
  assert.match(await summary.innerText(), /1,?050/);
  const badges = page.getByRole("region", { name: "Achievements" });
  assert.equal(await badges.getByRole("listitem").count(), 7);
  assert.match(await badges.innerText(), /0 of 7 earned/);
  await button(page, /^Practice this fact/).click();
  assert.equal(await page.getByRole("checkbox", { name: "4 times 5" }).isChecked(), true);
  assert.equal(await page.getByRole("checkbox", { name: "5 times 4" }).isChecked(), false);
  await button(page, /^Start practice/).click();
  await listen(page);
  assert.match(await page.getByRole("region", { name: "Current question" }).innerText(), /4 × 5/);
  await say(page, "purple cat");
  await page.getByText(/I heard something different/).first().waitFor();
  await button(page, /^Mark wrong/).click();
  await page.getByText(/Keep practicing/).first().waitFor();
  await button(page, /^Next question/).click();
  await listen(page);
  assert.match(await page.getByRole("region", { name: "Current question" }).innerText(), /4 × 5/);
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const { attempts } = api.rounds.get(learnerA)[0];
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].answerCorrect, false);
  assert.equal(attempts[0].heard, "purple cat");
  assert.ok(!attempts[0].audit.unrecognized && !attempts[0].audit.timeout);
});

test("speech onset sets the slow response time, and silence counts as a timeout outside the average", async t => {
  const { page, api } = await launch(t, browser);
  await enterStudent(page);
  await button(page, /Multiplication$/).click();
  await choose(page, /^Questions$/, "10");
  await choose(page, /Practice one times table/, "4 times table");
  const grid = page.getByRole("region", { name: "Choose individual facts" });
  assert.equal(await grid.getByRole("checkbox", { checked: true }).count(), 11);
  await button(page, /Clear all/).click();
  await grid.getByRole("checkbox", { name: "4 times 5" }).press("Space");
  await page.clock.install();
  await button(page, /^Start practice/).click();
  await listen(page);
  await page.clock.fastForward(1650);
  await say(page, "two", false);
  await page.clock.fastForward(1700);
  await say(page, "twenty");
  await page.getByText(/Correct!.*Building speed/).waitFor();
  await listen(page);
  await page.clock.fastForward(5050);
  await page.getByText(/Keep practicing/).first().waitFor();
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const [correct, timeout] = api.rounds.get(learnerB)[0].attempts;
  assert.equal(correct.answerCorrect, true);
  assert.ok(correct.responseMs >= 1500 && correct.responseMs < 3300, "The final transcript was counted as the first sound");
  assert.equal(timeout.audit.timeout, true);
  assert.equal(timeout.responseMs, 5000);
  await page.getByText(/Average based on 1 timed spoken answer.*1 timeout/).waitFor();
  await page.getByText((correct.responseMs / 1000).toFixed(2) + "s", { exact: true }).first().waitFor();
});

test("a saved round resumes after refresh with the same student, question count and ordered fact", async t => {
  const { page, api } = await launch(t, browser);
  await enterStudent(page);
  await button(page, /Multiplication$/).click();
  await choose(page, /^Questions$/, "15");
  await button(page, /Clear all/).click();
  await page.getByRole("checkbox", { name: "9 times 12" }).press("Space");
  await button(page, /^Start practice/).click();
  await listen(page);
  await say(page, "one oh eight");
  await page.getByText(/Correct!/).first().waitFor();
  await listen(page);
  const paused = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url().includes("/api/progress") && response.ok() &&
    response.request().postDataJSON().progress.automaticity.session.status === "paused");
  await button(page, /Pause$/).click();
  await page.getByRole("dialog", { name: /round is paused/ }).waitFor();
  await paused;
  await page.reload();
  await button(page, /Test Bo.*practice/i).click();
  await page.getByText(/1 of 15 answered/).waitFor();
  assert.equal(await button(page, /Start practice/).count(), 0);
  await button(page, /Resume round/).click();
  await listen(page);
  assert.match(await page.getByRole("region", { name: "Current question" }).innerText(), /9 × 12/);
  await say(page, "one hundred and eight");
  await page.getByText(/Correct!/).first().waitFor();
  await button(page, /End round early/).click();
  await page.getByText(/Your round is synced/).waitFor();
  const rounds = api.rounds.get(learnerB);
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0].attempts.map(a => [a.fact, a.answerCorrect]), [["9 × 12", true], ["9 × 12", true]]);
  assert.deepEqual(api.completed, [rounds[0].id]);
});

test("a first-use mic check keeps the challenge, while leaving early keeps it incomplete", async t => {
  const { page, api } = await launch(t, browser, { confirmed: false });
  await enterStudent(page);
  await button(page, /Subtraction$/).click();
  await button(page, /Try challenge/).click();
  await button(page, "Try the microphone").click();
  await hasName(page, /Say a number/);
  await say(page, "eight");
  await button(page, /Start my round/).click();
  await listen(page);
  await say(page, "purple cat");
  await page.getByText(/I heard something different/).first().waitFor();
  await button(page, /^Move on$/).click();
  await listen(page);
  await say(page, "zero");
  await button(page, /Next question/).waitFor();
  await button(page, /End round early/).click();
  await page.getByText("Daily challenge · 1 of 10 answered", { exact: false }).waitFor();
  await page.getByText(/Your round is synced/).waitFor();
  const round = api.rounds.get(learnerB)[0];
  assert.equal(round.attempts.length, 2);
  assert.equal(round.attempts[0].audit.unrecognized, true);
  assert.equal(round.operation, "sub");
  await button(page, /Repeat this round/).click();
  await listen(page);
  const meter = page.getByRole("progressbar", { name: "Questions answered" });
  assert.equal(await meter.getAttribute("aria-valuemax"), "10");
  assert.equal(await meter.getAttribute("aria-valuenow"), "0");
  await button(page, /End round early/).click();
  await page.getByText(/Daily challenge · 0 of 10 answered/).waitFor();
  await button(page, /Choose other facts/).click();
  await button(page, /Try challenge/).waitFor();
});

test("the daily challenge records ten scored answers, survives reload and stays separate by subject", async t => {
  const { page, api } = await launch(t, browser);
  await enterStudent(page);
  await button(page, /Multiplication$/).click();
  const challenge = page.getByRole("region", { name: "Daily challenge" });
  await choose(page, /^Questions$/, "30");
  await button(page, /Clear all/).click();
  await page.getByRole("checkbox", { name: "7 times 9" }).press("Space");
  await button(challenge, /Try challenge|Start 10-question challenge/).click();
  for (let n = 1; n <= 10; n++) {
    await listen(page);
    await say(page, "zero"); // All multiplication answers are positive. This must require manual advance.
    await page.getByText(/Keep practicing/).first().waitFor();
    const progress = page.getByRole("progressbar", { name: "Questions answered" });
    assert.equal(await progress.getAttribute("aria-valuemax"), "10");
    assert.equal(await progress.getAttribute("aria-valuenow"), String(n));
    await button(page, n === 10 ? /See results/ : /Next question/).click();
  }
  await page.getByText(/Daily challenge complete/).first().waitFor();
  await page.getByText(/Your round is synced/).waitFor();
  const [saved] = api.rounds.get(learnerB);
  assert.equal(saved.operation, "mul");
  assert.equal(saved.attempts.length, 10);
  assert.ok(saved.attempts.every(a => !a.answerCorrect && a.audit.learnerId === learnerB));
  assert.equal(new Set(saved.attempts.map(a => a.fact)).size, 5);
  await button(page, /Choose other facts/).click();
  assert.equal(await page.getByRole("combobox", { name: /^Questions$/ }).inputValue(), "30");
  assert.ok(await page.getByRole("checkbox", { name: "7 times 9" }).isChecked());
  assert.equal(await page.getByRole("region", { name: "Choose individual facts" }).getByRole("checkbox", { checked: true }).count(), 1);
  await page.reload();
  await hasName(page, /^Students$/);
  await enterStudent(page);
  await button(challenge, /Play again/).waitFor();
  await button(page, /Addition$/).click();
  await button(challenge, /Try challenge|Start 10-question challenge/).waitFor();
  assert.equal(await button(challenge, /Play again/).count(), 0);
  await button(page, /Multiplication$/).click();
  await button(challenge, /Play again/).waitFor();
  await button(page, /See my progress/).click();
  await page.getByRole("region", { name: "Achievements" }).getByText("0 of 7 earned").waitFor();
});

async function inView(page, control) {
  await control.waitFor();
  const box = await control.boundingBox();
  const { width, height } = page.viewportSize();
  assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 &&
    box.y + box.height <= height + 1, "Control outside the viewport " + JSON.stringify(box));
  assert.ok(await control.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  }), "Another element covers the control");
}

for (const [width, height] of [[1280, 720], [390, 844], [320, 650]]) {
  test(`student setup at ${width} × ${height} keeps Start, sound and motion accessible`, async t => {
    const { page } = await launch(t, browser, { width, height });
    await enterStudent(page);
    const name = page.getByRole("complementary").getByText("Test Bo", { exact: true });
    assert.ok(await name.evaluate(el => el.getBoundingClientRect().height <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1),
      "A short student name wraps one letter per line");
    const start = button(page, /^Start practice/);
    await inView(page, start);
    await button(page, /Multiplication$/).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "The whole page scrolls horizontally");
    const settings = button(page, /Sound & motion/i);
    await settings.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: /Celebration music/ }).waitFor();
    await dialog.getByRole("checkbox", { name: /Animated gumdrop/ }).waitFor();
    await button(dialog, "Done").click();
    if (width < 600) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await inView(page, start);
    }
    await button(page, /Clear all/).click();
    assert.equal(await start.isEnabled(), false);
    await button(page, /Select all/).click();
    assert.equal(await start.isEnabled(), true);
    await start.click();
    await listen(page);
    await inView(page, button(page, /End round early/i));
  });
}
