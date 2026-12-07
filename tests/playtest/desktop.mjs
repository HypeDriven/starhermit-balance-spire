// Persona 2: Competitive desktop player (1440x900).
// Tests Challenge (Keystone) and ranked Score Chase with keyboard controls,
// playing for streak/height and inspecting Results & Leaderboards.
import { startPlaytest } from './_harness.mjs';

const pt = await startPlaytest({
  persona: 'desktop',
  viewport: { width: 1440, height: 900 },
});

try {
  await pt.waitButton('Play');
  await pt.page.waitForTimeout(1400);
  await pt.snap('title');

  // Open Modes -> Challenge -> Keystone
  await pt.activate('Play', (s) => s.buttons.some((b) => b.label === 'Challenge'));
  await pt.page.waitForTimeout(400);
  await pt.snap('modes');

  await pt.activate('Challenge', (s) => s.buttons.some((b) => b.label === 'Perfect Ten'));
  await pt.page.waitForTimeout(400);
  await pt.snap('challenge-list');

  // Keystone may be on page 2 if page size < 8
  let cst = await pt.readAccess();
  if (!cst.buttons.some((b) => b.label === 'Keystone') && cst.buttons.some((b) => b.label === 'Next ›' && !b.disabled)) {
    await pt.activate('Next ›', (s) => s.buttons.some((b) => b.label === 'Keystone'));
  }
  await pt.activate('Keystone', (s) => s.buttons.some((b) => b.label === 'Drop'));
  await pt.waitActive(85000);
  await pt.page.waitForTimeout(400);
  await pt.snap('keystone-start');

  // Drop several slabs in Keystone
  for (let i = 0; i < 8; i++) {
    const st = await pt.readAccess();
    if (st.buttons.some((b) => b.label === 'Retry')) break;
    await pt.pressDropKey();
    await pt.page.waitForTimeout(1200);
    if (i === 0 || i === 1 || i === 3) await pt.snap(`keystone-drop-${i + 1}`);
  }

  let st = await pt.readAccess();
  if (!st.buttons.some((b) => b.label === 'Retry')) {
    await pt.activate('Pause', (s) => s.buttons.some((b) => b.label === 'Leave round'));
    await pt.activate('Leave round', (s) => s.buttons.some((b) => b.label === 'Retry'));
  }
  await pt.waitButton('Retry', 20000);
  await pt.page.waitForTimeout(500);
  await pt.snap('keystone-results');

  // Go to Modes -> Score chase (ranked endless)
  await pt.activate('Modes', (s) => s.buttons.some((b) => b.label === 'Score chase'));
  await pt.page.waitForTimeout(700);
  await pt.activate('Score chase', (s) => s.buttons.some((b) => b.label === 'Start'));
  await pt.page.waitForTimeout(400);
  await pt.snap('score-setup');

  await pt.activate('Start', (s) => s.buttons.some((b) => b.label === 'Drop'));
  await pt.waitActive(85000);
  await pt.page.waitForTimeout(400);
  await pt.snap('score-start');

  // Play Score Chase until miss or 8 drops
  for (let i = 0; i < 8; i++) {
    st = await pt.readAccess();
    if (st.buttons.some((b) => b.label === 'Retry')) break;
    await pt.pressDropKey();
    await pt.page.waitForTimeout(1100);
    if (i === 1 || i === 3) await pt.snap(`score-drop-${i + 1}`);
  }
  st = await pt.readAccess();
  if (!st.buttons.some((b) => b.label === 'Retry')) {
    await pt.activate('Pause', (s) => s.buttons.some((b) => b.label === 'Leave round'));
    await pt.activate('Leave round', (s) => s.buttons.some((b) => b.label === 'Retry'));
  }
  await pt.waitButton('Retry', 20000);
  await pt.page.waitForTimeout(500);
  await pt.snap('score-results');

  // Back to Title -> Leaderboards
  await pt.activate('Modes', (s) => s.buttons.some((b) => b.label === 'Back'));
  await pt.activate('Back', (s) => s.buttons.some((b) => b.label === 'Leaderboards'));
  await pt.activate('Leaderboards', (s) => s.text.some((t) => t.includes('Score chase')));
  await pt.page.waitForTimeout(400);
  await pt.snap('leaderboards');
} finally {
  const res = await pt.finish();
  if (res.errors.length) process.exit(1);
}
