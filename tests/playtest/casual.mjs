// Persona 3: Casual 2-minute player (1280x800).
// Checks Slab Materials, Settings, Daily challenge & errands, and Three Spires.
import { startPlaytest } from './_harness.mjs';

const pt = await startPlaytest({
  persona: 'casual',
  viewport: { width: 1280, height: 800 },
});

try {
  await pt.waitButton('Play');
  await pt.page.waitForTimeout(1400);
  await pt.snap('title');

  // Inspect Slab materials from Title
  await pt.activate('Slab materials', (s) => s.buttons.some((b) => b.label === 'Limestone'));
  await pt.page.waitForTimeout(400);
  await pt.snap('materials');
  await pt.activate('Back', (s) => s.buttons.some((b) => b.label === 'Settings'));

  // Inspect Settings from Title
  await pt.activate('Settings', (s) => s.buttons.some((b) => b.label === 'Done'));
  await pt.page.waitForTimeout(400);
  await pt.snap('settings');
  await pt.activate('Done', (s) => s.buttons.some((b) => b.label === 'Daily challenge'));

  // Check Daily challenge & errands
  await pt.activate('Daily challenge', (s) => s.buttons.some((b) => b.label === 'Start'));
  await pt.page.waitForTimeout(400);
  await pt.snap('daily-setup');

  // Start Daily and make a few drops
  await pt.activate('Start', (s) => s.buttons.some((b) => b.label === 'Drop'));
  await pt.waitActive(85000);
  await pt.page.waitForTimeout(400);
  await pt.snap('daily-play');

  for (let i = 0; i < 6; i++) {
    const st = await pt.readAccess();
    if (st.buttons.some((b) => b.label === 'Retry')) break;
    await pt.pressDropKey();
    await pt.page.waitForTimeout(1250);
    if (i === 1 || i === 3) await pt.snap(`daily-drop-${i + 1}`);
  }

  let st = await pt.readAccess();
  if (!st.buttons.some((b) => b.label === 'Retry')) {
    await pt.activate('Pause', (s) => s.buttons.some((b) => b.label === 'Leave round'));
    await pt.activate('Leave round', (s) => s.buttons.some((b) => b.label === 'Retry'));
  }
  await pt.waitButton('Retry', 20000);
  await pt.page.waitForTimeout(500);
  await pt.snap('daily-results');

  // Try City Skyline -> Three Spires
  await pt.activate('Modes', (s) => s.buttons.some((b) => b.label === 'City Skyline') && s.buttons.some((b) => b.label === 'Practice'));
  await pt.activate('City Skyline', (s) => s.buttons.some((b) => b.label === 'Three Spires'));
  await pt.page.waitForTimeout(400);
  await pt.snap('city-setup');

  await pt.activate('Three Spires', (s) => s.buttons.some((b) => b.label === 'Drop'));
  await pt.waitActive(85000);
  await pt.page.waitForTimeout(400);
  await pt.snap('three-spires-play');
  await pt.pressDropKey();
  await pt.page.waitForTimeout(1300);
  await pt.snap('three-spires-drop');
} finally {
  const res = await pt.finish();
  if (res.errors.length) process.exit(1);
}
