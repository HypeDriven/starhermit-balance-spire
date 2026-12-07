// Persona 1: First-time phone player (390x844 portrait, touch).
// Explores title, How to play, Modes, Journey stage 1, drops via playfield taps
// and tray button, tests Hint/Undo/Pause, and plays through to Results.
import { startPlaytest } from './_harness.mjs';

const pt = await startPlaytest({
  persona: 'phone',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});

try {
  await pt.waitButton('Play');
  await pt.page.waitForTimeout(1400);
  await pt.snap('title');

  // First-time player checks How to play (starts cleanly at top; Escape backs out)
  await pt.activate('How to play', (s) => s.buttons.some((b) => b.label === 'Back') && !s.buttons.some((b) => b.label === 'Play'));
  await pt.page.waitForTimeout(600);
  await pt.snap('help');
  await pt.page.keyboard.down('Escape');
  await pt.page.waitForTimeout(200);
  await pt.page.keyboard.up('Escape');
  await pt.waitButton('Play', 25000);
  await pt.page.waitForTimeout(1000);

  // Check Play -> Mode select screen
  await pt.activate('Play', (s) => s.buttons.some((b) => b.label === 'Journey') && s.buttons.some((b) => b.label === 'Practice'));
  await pt.page.waitForTimeout(800);
  await pt.snap('modes');

  // Return to Title (using Escape so we cleanly back out regardless of scroll)
  await pt.page.keyboard.down('Escape');
  await pt.page.waitForTimeout(200);
  await pt.page.keyboard.up('Escape');
  await pt.waitButton('Journey', 25000);
  await pt.page.waitForTimeout(1000);

  // Enter Journey directly from Title -> Stage 1
  await pt.activate('Journey', (s) => s.buttons.some((b) => b.label === '1. First Stone'));
  await pt.page.waitForTimeout(500);
  await pt.snap('journey-setup');

  await pt.activate('1. First Stone', (s) => s.buttons.some((b) => b.label === 'Drop'));
  await pt.page.waitForTimeout(1500);
  await pt.snap('countdown');

  // Wait for countdown to end and Drop to enable
  await pt.waitActive(85000);
  await pt.page.waitForTimeout(500);
  await pt.snap('active-start');

  // Tap Hint to see perfect window marker
  await pt.activate('Hint');
  await pt.page.waitForTimeout(400);
  await pt.snap('hint-active');

  // Playfield tap to drop first slab
  await pt.page.touchscreen.tap(195, 420);
  await pt.page.waitForTimeout(1600);
  let st = await pt.snap('after-tap-1');

  // If still active, test Undo and Pause
  if (st.buttons.some((b) => b.label === 'Undo' && !b.disabled)) {
    await pt.activate('Undo');
    await pt.page.waitForTimeout(1100);
    await pt.snap('after-undo');
  }

  st = await pt.readAccess();
  if (st.buttons.some((b) => b.label === 'Pause' && !b.disabled)) {
    await pt.activate('Pause', (s) => s.buttons.some((b) => b.label === 'Resume'));
    await pt.page.waitForTimeout(500);
    await pt.snap('paused');
    await pt.activate('Resume', (s) => !s.buttons.some((b) => b.label === 'Resume'));
    await pt.waitActive(15000);
  }

  // Play several drops alternating playfield tap & tray Drop button
  for (let i = 0; i < 8; i++) {
    st = await pt.readAccess();
    if (st.buttons.some((b) => b.label === 'Retry') || !st.buttons.some((b) => b.label === 'Drop' && !b.disabled)) break;
    if (i % 2 === 0) await pt.page.touchscreen.tap(195, 420);
    else {
      const dropBtn = st.buttons.find((b) => b.label === 'Drop' && !b.disabled);
      if (dropBtn) await pt.page.touchscreen.tap(dropBtn.x, dropBtn.y);
    }
    await pt.page.waitForTimeout(1500);
    if (i === 1 || i === 3) await pt.snap(`mid-play-${i + 1}`);
  }

  // Reach results if still active
  st = await pt.readAccess();
  if (!st.buttons.some((b) => b.label === 'Retry') && st.buttons.some((b) => b.label === 'Pause' && !b.disabled)) {
    await pt.activate('Pause', (s) => s.buttons.some((b) => b.label === 'Leave round'));
    await pt.activate('Leave round', (s) => s.buttons.some((b) => b.label === 'Retry'));
  }
  await pt.waitButton('Retry', 25000);
  await pt.page.waitForTimeout(600);
  await pt.snap('results');
} finally {
  const res = await pt.finish();
  if (res.errors.length) process.exit(1);
}
