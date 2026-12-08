// The website as an installable app: a web app manifest and its icons, so a browser such as Chrome
// offers to install the memo as an app with its own window and icon. Nothing here needs a server or
// a service worker; the pages stay what they are.
import { deflateSync, crc32 } from "node:zlib"

export const MANIFEST_FILE = "manifest.webmanifest"
export const APP_ICONS = [{ file: "app-icon-192.png", size: 192 }, { file: "app-icon-512.png", size: 512 }]
const BACKGROUND = [17, 17, 17]
const INK = [255, 255, 255]
// The page's background in cudoc's light and dark themes. A browser colours its own bars (an installed
// app's status and navigation bars, a window's title bar) with them until the page runtime takes the
// background the page really has. The manifest gives no theme_color: Chrome on Android paints an
// installed app's navigation bar with that one colour whatever the theme, as it reads no dark colour from
// a manifest, so a light bar would stay under a dark page. Without it the navigation bar takes the
// system's light or dark colour.
const LIGHT = "#fafafa"
const DARK = "#000000"

// The icon is an outline (three items, each a dot and a line, the lower two indented) on a full
// square, kept inside the middle 80 percent so the same picture serves as a maskable icon that a
// launcher may crop. Each shape is a capsule: its middle line, the centres of its two round ends
// and its radius.
const SHAPES = [[0.34, 0.285, 0.285, 0.05], [0.34, 0.425, 0.725, 0.04], [0.5, 0.405, 0.405, 0.05], [0.5, 0.545, 0.725, 0.04], [0.66, 0.405, 0.405, 0.05], [0.66, 0.545, 0.645, 0.04]]
const inBar = (x, y) => SHAPES.some(([middle, left, right, r]) => {
  const cx = Math.min(Math.max(x, left), right)
  return (x - cx) ** 2 + (y - middle) ** 2 <= r * r
})

const chunk = (type, data) => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, "latin1")
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
  return Buffer.concat([head, data, sum])
}

/** A square PNG of the app icon, `size` pixels a side, smoothed by sampling each pixel 4 by 4. */
export function appIcon(size) {
  const row = size * 3 + 1
  const pixels = Buffer.alloc(row * size)
  const n = 4
  for (let y = 0; y < size; y++) {
    pixels[y * row] = 0
    for (let x = 0; x < size; x++) {
      let hit = 0
      for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) if (inBar((x + (sx + 0.5) / n) / size, (y + (sy + 0.5) / n) / size)) hit++
      const share = hit / (n * n)
      for (let c = 0; c < 3; c++) pixels[y * row + 1 + x * 3 + c] = Math.round(BACKGROUND[c] + (INK[c] - BACKGROUND[c]) * share)
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels, { level: 9 })), chunk("IEND", Buffer.alloc(0))])
}

/** The web app manifest of a website titled `title`, in the memo's language. */
export function appManifest({ title, locale }) {
  const icons = APP_ICONS.map(({ file, size }) => ({ src: file, sizes: `${size}x${size}`, type: "image/png", purpose: "any" }))
  const maskable = APP_ICONS.map(({ file, size }) => ({ src: file, sizes: `${size}x${size}`, type: "image/png", purpose: "maskable" }))
  // The app starts on the icon's own dark square (a phone shows the icon on background_color while the
  // page loads), so the icon does not sit in a white frame, whatever the theme.
  const background = `#${BACKGROUND.map((c) => c.toString(16).padStart(2, "0")).join("")}`
  return `${JSON.stringify({ id: "./", name: title, short_name: title, lang: locale, start_url: "./", scope: "./", display: "standalone", background_color: background, icons: [...icons, ...maskable] }, null, 2)}\n`
}

/**
 * The tags a page at `up` (its way back to the website's root) needs in its head. The manifest is
 * fetched with credentials, as a website behind a login (Vercel Authentication) answers it only then.
 */
export const appHead = (up) => [
  `<link rel="manifest" href="${up}${MANIFEST_FILE}" crossorigin="use-credentials">`,
  `<meta name="theme-color" content="${LIGHT}" media="(prefers-color-scheme: light)">`,
  `<meta name="theme-color" content="${DARK}" media="(prefers-color-scheme: dark)">`,
  `<link rel="icon" type="image/png" sizes="192x192" href="${up}${APP_ICONS[0].file}">`,
  `<link rel="apple-touch-icon" href="${up}${APP_ICONS[0].file}">`,
].join("")

/** Puts `tags` at the end of a page's head, or at its start when it has no head. */
export function injectHead(html, tags) {
  const at = html.indexOf("</head>")
  return at < 0 ? tags + html : html.slice(0, at) + tags + html.slice(at)
}
