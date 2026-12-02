// FlashGames end to end with the stand-in game (tests/fixtures/fg-test): plan today's two runs (15 and 5 minutes),
// sign up, play both, see the points on the board; a friend plays and dies; both see each other; then the next two
// days on the test clock: medals by points, a solo gold, and stepping through the days played.
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, SERVER_PORT } from '../../playwright.config';

const API = `http://localhost:${SERVER_PORT}/games/shoallhell/api`;

async function admin(method: string, p: string, body?: unknown): Promise<Record<string, any>> {
  const r = await fetch(`${API}${p}`, { method, headers: { 'Content-Type': 'application/json', 'X-Flash-Admin': ADMIN }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return r.json();
}

const game = { id: 'fg-test', name: 'Test Game', tagline: 'A stand-in', goal: 'Click.', scoring: '100 a click with Big.', path: '/games/fg-test/', maxScore: 100000 };
// the day's two runs are always different games: the same stand-in page under another id
const game2 = { ...game, id: 'fg-test-two', name: 'Test Game Two' };
const mods = [
  { id: 'big', name: 'Big Clicks', text: 'Every click is 100.' },
  { id: 'wobble', name: 'Wobble', text: 'Does nothing.' },
];

async function signUp(page: Page, name: string): Promise<void> {
  await page.goto('/games/flashgames/');
  await page.getByRole('button', { name: 'New here? Make an account' }).click();
  await page.getByPlaceholder('Email').fill(`${name.toLowerCase()}@e2e.test`);
  await page.getByPlaceholder('Password').fill('password123');
  await page.getByPlaceholder('Name on the board').fill(name);
  await page.getByRole('button', { name: 'Make my account' }).click();
  await expect(page.locator('.run-card.long .game-name')).toHaveText('Test Game');
}

async function play(page: Page, clicks: number, finish: 'end' | 'die', run: 'long' | 'short' = 'long'): Promise<void> {
  await page.locator(`.run-card.${run} .btn.play`).click();
  const frame = page.frameLocator('iframe.game');
  await expect(frame.locator('#state')).toHaveText('waiting');
  await expect(page.locator('.ov-num')).toBeVisible();
  await expect(frame.locator('#state')).toHaveText('running', { timeout: 10_000 });
  await expect(frame.locator('#mods')).toContainText(`big, wobble · seed ${run === 'long' ? 101 : 202} · limit ${run === 'long' ? 900 : 300}`);
  await expect(page.locator('.run-bar .run-tag')).toHaveText(run === 'long' ? '15 min' : '5 min');
  for (let i = 0; i < clicks; i++) await frame.locator('#add').click();
  await expect(page.locator('.run-score')).toHaveText(String(clicks * 100).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  if (finish === 'end') {
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'End run' }).click();
    await expect(page.locator('.ov-big')).toHaveText('Run ended');
  } else {
    await frame.locator('#die').click();
    await expect(page.locator('.ov-big')).toHaveText('RUN OVER');
  }
  await expect(page.locator('.final')).toHaveText(String(clicks * 100));
  await expect(page.locator('.saving')).toHaveText('Saved to today’s board.');
  await expect(page.locator('.placing')).toContainText(run === 'long' ? 'in the 15-minute run' : 'in the 5-minute run');
  await page.getByRole('button', { name: 'Back to the board' }).click();
}

test('two runs a day: plan, play, points, friends, medals, past days', async ({ browser }) => {
  const today = (await (await fetch(`${API}/fg/today`)).json()).date as string;
  const up = await admin('PUT', '/fg/admin/plans', {
    plans: [
      {
        date: today,
        events: [
          { id: 'long', title: 'Test Tuesday', blurb: 'Clicking, but louder.', game, mods, seed: 101 },
          { id: 'short', title: 'Quick Clicks', blurb: 'Five minutes of it.', game: game2, mods, seed: 202 },
        ],
      },
    ],
  });
  expect(up.stored).toEqual([today]);
  // never the same game twice in a day
  const twins = await admin('PUT', '/fg/admin/plans', { plans: [{ date: today, events: [{ id: 'long', title: 'A', game, mods }, { id: 'short', title: 'B', game, mods }] }] });
  expect(twins.refused[0].error).toMatch(/different games/);

  const a = await (await browser.newContext()).newPage();
  await signUp(a, 'Ann');
  await expect(a.locator('.run-card .run-label > span:first-child')).toHaveText(['15-minute run', '5-minute run']);
  await expect(a.locator('.run-card.short .btn.play small')).toHaveText('5:00');
  await expect(a.locator('.run-card.long .mod-name')).toHaveText(['Big Clicks', 'Wobble']);
  await expect(a.locator('.run-card .game-name')).toHaveText(['Test Game', 'Test Game Two']);
  await play(a, 3, 'end', 'long');
  await expect(a.locator('.run-card.long .mine .best')).toHaveText('300');
  await expect(a.locator('.today-board .row.me .score')).toHaveText('10 pts');
  await play(a, 1, 'end', 'short');
  await expect(a.locator('.run-card.short .mine .best')).toHaveText('100');
  await expect(a.locator('.today-board .row.me .score')).toHaveText('15 pts');
  await expect(a.locator('.today-board .row.me .detail')).toHaveText('15 min 300 (1st) · 5 min 100 (1st)');
  await expect(a.locator('.year i.today')).toHaveClass(/live/);
  const annCode = (await a.locator('.friends .code').textContent())!.trim();

  const b = await (await browser.newContext()).newPage();
  await signUp(b, 'Bob');
  await b.getByPlaceholder('Friend code').fill(annCode);
  await b.getByRole('button', { name: 'Add', exact: true }).click();
  await a.reload();
  await a.getByRole('button', { name: 'Accept' }).click();
  await expect(a.locator('.flist')).toContainText('Bob');
  await b.reload();
  await expect(b.locator('.today-board .row')).toHaveCount(1);
  // Bob wins the 15-minute run (10 points); Ann is 2nd there (7) and 1st in the 5-minute run (5): 12 beats 10
  await play(b, 5, 'die', 'long');
  await expect(b.locator('.today-board .row .name')).toHaveText(['Ann', 'Bob']);
  await expect(b.locator('.today-board .row .score')).toHaveText(['12 pts', '10 pts']);
  await expect(b.locator('.today-board .row.me .place')).toHaveText('2nd');
  await a.reload();
  await expect(a.locator('.today-board .row .name')).toHaveText(['Ann', 'Bob']);
  // a friend's year
  await a.locator('.today-board .row', { hasText: 'Bob' }).click();
  await expect(a.locator('.modal-card h2')).toHaveText('Bob');
  await expect(a.locator('.modal .recent li')).toContainText(['Test Tuesday']);
  await a.screenshot({ path: 'test-results/e2e-home.png', fullPage: true });
  await a.locator('.modal .x').click();

  // the next two days: Ann plays the second alone (Bob is her friend but doesn't play), which is 1st and a gold
  const day = async (): Promise<Record<string, any>> => (await fetch(`${API}/fg/today`)).json();
  const nextDayAt1am = async (): Promise<void> => {
    await admin('POST', '/fg/admin/clock', { now: (await day()).endsAt + 60 * 60_000 });
  };
  const first = (await day()).date as string;
  await nextDayAt1am();
  const d2 = (await day()).date as string;
  expect(d2 > first).toBe(true);
  // a plan in the old one-game shape is a day with only a 15-minute run
  expect((await admin('PUT', '/fg/admin/plans', { plans: [{ date: d2, title: 'Solo Wednesday', game, mods, seed: 101 }] })).stored).toEqual([d2]);
  await a.reload();
  await expect(a.locator('.run-card')).toHaveCount(1);
  await expect(a.locator('.past .past-when')).toContainText('Yesterday');
  await expect(a.locator('.past .y-title')).toContainText(['Test Tuesday', 'Quick Clicks']);
  await expect(a.locator('.past .row .name')).toHaveText(['Ann', 'Bob']);
  await expect(a.locator('.past .row .place')).toHaveText(['🥇', '🥈']);
  await play(a, 2, 'end', 'long');
  await nextDayAt1am();
  await a.reload();
  await expect(a.locator('.past .y-title')).toContainText('Solo Wednesday');
  await expect(a.locator('.past .row .name')).toHaveText(['Ann']);
  await expect(a.locator('.past .row .place')).toHaveText(['🥇']);
  await expect(a.locator('.trophy.gold b')).toHaveText('2');
  await expect(a.locator('.trophy.silver b')).toHaveText('0');
  // step back through the days played, and open one from the year
  await a.getByRole('button', { name: 'An earlier day' }).click();
  await expect(a.locator('.past .y-title').first()).toContainText('Test Tuesday');
  await expect(a.getByRole('button', { name: 'An earlier day' })).toBeDisabled();
  await a.getByRole('button', { name: 'A later day' }).click();
  await expect(a.locator('.past .y-title')).toContainText('Solo Wednesday');
  await expect(a.locator('.year i.go')).toHaveCount(2);
  await expect(a.locator('.year i.go').first()).toHaveClass(/gold/);
  await a.locator('.year i.go').first().click();
  await expect(a.locator('.past .y-title').first()).toContainText('Test Tuesday');
  await a.screenshot({ path: 'test-results/e2e-past.png', fullPage: true });
});
