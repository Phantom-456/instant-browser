import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// The Mac app is signed with the hardened runtime. macOS then gives no camera and no microphone, and shows no question
// of its own, unless the signature carries these two entries. (Webex: Allow was clicked and nothing happened.)
const FILES = ['entitlements.mac.plist', 'entitlements.mac.inherit.plist', 'entitlements.mac.local.plist', 'entitlements.mac.inherit.local.plist']

test.each(FILES)('%s lets the app ask for the camera and the microphone', (file) => {
  const text = readFileSync(new URL(`../../build/${file}`, import.meta.url), 'utf8')
  expect(text).toMatch(/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/)
  expect(text).toMatch(/<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/)
})
