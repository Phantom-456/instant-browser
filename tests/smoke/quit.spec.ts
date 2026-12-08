import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A quit that starts outside the app (the menu item, Dock Quit, log out, restart, a signal) must end it the first time.
// app.close() and app.quit() take another path and do not show this, so the test sends a signal to the process.
test('one quit request from outside ends the app', async () => {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ib-quit-'))}`], env: { ...process.env, INSTANT_TEST_PINS: '1' } })
  const child = app.process()
  const ended = new Promise<boolean>((resolve) => child.once('exit', () => resolve(true)))
  try {
    // Wait until the app has started fully: only then does it save its pins before it quits.
    await expect.poll(() => app.evaluate(() => '__pins' in globalThis)).toBe(true)
    child.kill('SIGTERM')
    const result = await Promise.race([ended, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000))])
    expect(result, 'the app was still running 10 seconds after the quit request').toBe(true)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
})
