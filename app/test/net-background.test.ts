// The sign-up screen's network background (src/components/design/NetBackground.tsx, netEffect.ts, netConfig.ts): the
// pure settings (fewer nodes and pixels on phones, at most 60 fps, a still frame with reduced motion, grey only, the
// portrait view, the contrast of the text over it), and on the source: three.js only in the lazy chunk, only the
// sign-up screen uses it (not the splash), and the effect cleans up after itself (fade-out after the login, hidden
// tab, lost context, unmount, hot update).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NET_LOOK, NET_MAX_DISTANCE, edgeFade, isSmallScreen, netSettings, netView, netWorstAlpha, nodeCount } from '../src/components/design/netConfig'

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
/** WCAG relative luminance of 0..255 sRGB components */
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const DESKTOP = { width: 1280, height: 860, devicePixelRatio: 2, coarsePointer: false, reducedMotion: false }
const PHONE = { width: 375, height: 812, devicePixelRatio: 3, coarsePointer: true, reducedMotion: false }

test('net background: phones get fewer nodes, fewer pixels and 30 fps (60 at most elsewhere); reduced motion gets one still frame', () => {
  const desk = netSettings(DESKTOP)
  const phone = netSettings(PHONE)
  assert.ok(nodeCount(phone.grid) < nodeCount(desk.grid), `${nodeCount(phone.grid)} < ${nodeCount(desk.grid)}`)
  assert.ok(phone.pixelRatio < desk.pixelRatio)
  assert.ok(phone.pixelRatio <= 1.25 && desk.pixelRatio <= 1.5, 'never the full device pixel ratio')
  assert.equal(netSettings({ ...DESKTOP, devicePixelRatio: 1 }).pixelRatio, 1)
  assert.equal(netSettings({ ...DESKTOP, devicePixelRatio: Number.NaN }).pixelRatio, 1)
  assert.ok(phone.frameMs >= 30, 'phones: 30 fps')
  assert.ok(desk.frameMs > 16 && desk.frameMs < 17, 'desktop: 60 fps at most, also on a 120 or 144 Hz screen')
  // a coarse pointer (a tablet) or a narrow window counts as small
  assert.equal(isSmallScreen({ width: 1024, coarsePointer: true }), true)
  assert.equal(isSmallScreen({ width: 500, coarsePointer: false }), true)
  assert.equal(isSmallScreen({ width: 1280, coarsePointer: false }), false)
  assert.equal(desk.animate, true)
  assert.equal(netSettings({ ...DESKTOP, reducedMotion: true }).animate, false)
  assert.equal(netSettings({ ...PHONE, reducedMotion: true }).animate, false)
  // the buffers stay small: the phone net is a few hundred nodes at most
  assert.ok(nodeCount(desk.grid) <= 400 && nodeCount(phone.grid) <= 250)
})

test('net background: grey on the black / white palette, faint, edges fading with length', () => {
  const [dr, dg, db] = NET_LOOK.dark.rgb
  const [lr, lg, lb] = NET_LOOK.light.rgb
  assert.ok(dr === dg && dg === db && lr === lg && lg === lb, 'neutral grey, no brand colour')
  assert.ok(dr > 0.7, 'light grey on the near-black page')
  assert.ok(lr < 0.3, 'dark grey on the near-white page')
  for (const l of [NET_LOOK.dark, NET_LOOK.light]) {
    assert.ok(l.node <= 0.6 && l.edge <= 0.35, 'faint enough for the card and the text on top')
    assert.ok(l.edge < l.node)
  }
  assert.equal(edgeFade(0), 1)
  assert.equal(edgeFade(NET_MAX_DISTANCE / 2), 1)
  assert.ok(edgeFade(NET_MAX_DISTANCE * 0.75) > 0 && edgeFade(NET_MAX_DISTANCE * 0.75) < 1)
  assert.equal(edgeFade(NET_MAX_DISTANCE), 0)
  assert.equal(edgeFade(NET_MAX_DISTANCE * 2), 0)
})

test('net background: the text on the sign-up screen keeps its contrast over the net', () => {
  // the page colours and text colours of providers/theme.ts
  const theme = src('providers/theme.ts')
  const pageBg = /PAGE_BG: Record<ResolvedMode, string> = \{ light: '(#[0-9a-f]{6})', dark: '(#[0-9a-f]{6})' \}/.exec(theme)
  assert.ok(pageBg)
  const darkAt = theme.indexOf('\n  dark: {', theme.indexOf('const TOKENS'))
  const ink = (part: string) => {
    const m = /ink: '(#[0-9a-f]{6})',\s*ink2: 'rgba\((\d+), (\d+), (\d+), ([\d.]+)\)'/.exec(part)
    assert.ok(m, 'ink and ink2 tokens')
    return { ink: hex(m[1]), ink2: [Number(m[2]), Number(m[3]), Number(m[4])], ink2Alpha: Number(m[5]) }
  }
  const modes = {
    light: { bg: hex(pageBg[1]), ...ink(theme.slice(theme.indexOf('const TOKENS'), darkAt)) },
    dark: { bg: hex(pageBg[2]), ...ink(theme.slice(darkAt)) },
  }
  for (const mode of ['light', 'dark'] as const) {
    const look = NET_LOOK[mode]
    const { bg, ink: primary, ink2, ink2Alpha } = modes[mode]
    // a pixel of the net at opacity a over the page, and the text drawn over it
    const net = (a: number) => look.rgb.map((c, i) => c * 255 * a + bg[i] * (1 - a))
    const contrast = (text: number[], under: number[]) => {
      const [hi, lo] = [lum(text), lum(under)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    const over = (a: number) => {
      const px = net(a)
      return { primary: contrast(primary, px), secondary: contrast(ink2.map((c, i) => c * ink2Alpha + px[i] * (1 - ink2Alpha)), px) }
    }
    // max blending: no pixel goes beyond the strongest dot or edge, however many cross there
    const worst = netWorstAlpha(look)
    assert.ok(over(worst).primary >= 4.5, `${mode}: primary text over the strongest pixel ${over(worst).primary.toFixed(2)}`)
    assert.ok(over(worst * 0.85).secondary >= 4.5, `${mode}: secondary text under the centre mask ${over(worst * 0.85).secondary.toFixed(2)}`)
    assert.ok(over(worst).secondary >= 3.9, `${mode}: secondary text over a dot at the screen edge ${over(worst).secondary.toFixed(2)}`)
    assert.ok(over(look.edge).secondary >= 4.5, `${mode}: secondary text over the strongest edge`)
  }
  const fx = src('components/design/netEffect.ts')
  assert.match(fx, /blendEquation: MaxEquation/)
  assert.equal(fx.match(/gl_FragColor = vec4\(uColor \* alpha, alpha\)/g)?.length, 2, 'premultiplied output of dots and edges')
  assert.equal(fx.match(/\.\.\.MAX_BLEND,/g)?.length, 2)
})

test('net background: Vanta NET view on landscape screens, turned a quarter on portrait ones', () => {
  assert.deepEqual(netView(1280 / 860), { fov: 25, turned: false })
  assert.equal(netView(0.9).turned, false)
  assert.ok(netView(0.9).fov > 25, 'a nearly square window widens the view')
  const phone = netView(375 / 812)
  assert.equal(phone.turned, true)
  assert.ok(phone.fov > 25 && phone.fov <= 70, String(phone.fov))
  assert.deepEqual(netView(0), { fov: 25, turned: false })
})

test('net background: three.js is loaded only by the effect chunk, on the sign-up screen only', () => {
  const comp = src('components/design/NetBackground.tsx')
  // no static import of three or of the effect: only types, and a dynamic import()
  assert.doesNotMatch(comp, /from 'three/)
  assert.match(comp, /import type \{ NetHandle, NetState \} from '\.\/netEffect'/)
  assert.doesNotMatch(comp, /^import (?!type )[^\n]*'\.\/netEffect'/m)
  assert.match(comp, /import\('\.\/netEffect'\)/)
  assert.match(comp, /typeof WebGL2RenderingContext === 'undefined'/, 'no WebGL2: the effect is not even downloaded')
  // reduced motion from a small matchMedia store: MUI's useMediaQuery would grow the startup chunk
  assert.match(comp, /useSyncExternalStore\(subscribeReducedMotion, reducedMotionNow/)
  assert.doesNotMatch(comp, /useMediaQuery\(|from '@mui\/material'/)
  assert.match(comp, /const REDUCED_MOTION = '\(prefers-reduced-motion: reduce\)'/)
  // after the last screen using it unmounts (the login): fades out at once, then freed; and on a hot update
  assert.match(comp, /return release/)
  assert.match(comp, /queueMicrotask\(\(\) => \{\s*if \(s\.users === 0\) s\.handle\?\.hide\(\)/)
  assert.match(comp, /if \(s\.handle\) s\.handle\.show\(\)/)
  assert.match(comp, /s\.handle\?\.destroy\(\)/)
  assert.match(comp, /import\.meta\.hot\.dispose\(/)
  for (const f of ['App.tsx', 'components/AuthGate.tsx', 'components/design/index.ts', 'components/design/netConfig.ts'])
    assert.doesNotMatch(src(f), /from 'three/, `${f} must not import three.js statically`)

  const gate = src('components/AuthGate.tsx')
  assert.match(gate, /import \{ GlassCard, NetBackground, PillButton \} from '\.\/design'/)
  const splashAt = gate.indexOf('export function AuthSplash')
  assert.ok(splashAt > 0)
  assert.match(gate.slice(0, splashAt), /<NetBackground \/>/, 'the sign-up screen')
  // the splash is mostly seen by signed-in visitors: three.js would download next to Privy's code for nothing
  assert.doesNotMatch(gate.slice(splashAt), /<NetBackground/, 'not the splash')
})

test('net background: the effect pauses, falls back and frees its WebGL context', () => {
  const fx = src('components/design/netEffect.ts')
  // behind the page, never in the way
  assert.match(fx, /position: 'fixed'/)
  assert.match(fx, /zIndex: '-1'/)
  assert.match(fx, /pointerEvents: 'none'/)
  assert.match(fx, /host\.setAttribute\('aria-hidden', 'true'\)/)
  // no WebGL2 (or only a software renderer): null, the Backdrop stays
  assert.match(fx, /getContext\('webgl2'/)
  assert.match(fx, /failIfMajorPerformanceCaveat: true/)
  assert.match(fx, /if \(!gl\) return null/)
  // a lost context removes the canvas for good
  assert.match(fx, /addEventListener\('webglcontextlost', onContextLost\)/)
  // hidden tab: no frames; reduced motion: a still frame
  assert.match(fx, /document\.addEventListener\('visibilitychange', onVisibility\)/)
  assert.match(fx, /if \(stopped \|\| away \|\| document\.hidden \|\| state\.reducedMotion\) return/)
  // hide(): fades out (shorter than the linger before destroy) and stops drawing; show() brings it back
  assert.match(fx, /hide\(\) \{\s*if \(stopped \|\| away\) return\s*away = true\s*pause\(\)\s*host\.style\.transition = fade\(FADE_OUT_MS\)\s*host\.style\.opacity = '0'/)
  const fadeOut = Number(/const FADE_OUT_MS = (\d+)/.exec(fx)?.[1])
  const linger = Number(/const LINGER_MS = (\d+)/.exec(src('components/design/NetBackground.tsx'))?.[1])
  assert.ok(fadeOut > 0 && fadeOut < linger, `fade-out ${fadeOut} ms within the ${linger} ms linger`)
  assert.match(fx, /if \(state\.reducedMotion\) still\(\)/)
  // teardown frees everything
  assert.match(fx, /renderer\.dispose\(\)\s*\n\s*if \(!contextLost\) renderer\.forceContextLoss\(\)/)
  assert.match(fx, /host\.remove\(\)/)
  assert.match(fx, /removeEventListener\('pointermove', onPointer\)/)
  // bundled code only (CSP script-src 'self'): nothing fetched from elsewhere
  for (const f of ['components/design/netEffect.ts', 'components/design/NetBackground.tsx', 'components/design/netConfig.ts'])
    assert.doesNotMatch(src(f), /https?:\/\//, f)
})
