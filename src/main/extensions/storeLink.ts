/** The extension id in a Chrome Web Store link (or a bare id), or null. */
export function parseStoreLink(text: string): string | null {
  const clean = text.trim()
  if (/^[a-p]{32}$/.test(clean)) return clean
  try {
    const url = new URL(clean)
    const store = url.hostname === 'chromewebstore.google.com' || (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore/'))
    if (url.protocol !== 'https:' || !store) return null
    return url.pathname.split('/').find((part) => /^[a-p]{32}$/.test(part)) ?? null
  } catch {
    return null
  }
}
