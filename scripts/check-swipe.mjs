// Today's "Back to this" cards: a finger slides one aside for Not now, Undo
// brings it back exactly, the buttons do the same from the keyboard, and a
// vertical drag stays a scroll. Run after `npm run serve`:
// PLAYWRIGHT_EXECUTABLE_PATH=<chromium> node scripts/check-swipe.mjs
/* global document, innerWidth, window, getComputedStyle, Element -- these lines run inside the page */
import { launchBrowser } from "./browser.mjs";
const b = await launchBrowser();
const base = `http://localhost:${process.env.PORT || 4173}`;
let fail = 0;
const ok = (n, c, d = "") => { console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " " + d)); if (!c) fail++; };
const cards = (p) => p.locator("#back-title ~ .today-grid .today-card");

async function seed(p) {
  // Onboarding seeds the sample saves; the Today page then has picks.
  await p.goto(`${base}/app/today`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(800);
  const sample = p.getByRole("button", { name: /sample/i }).first();
  if (await sample.count()) { await sample.click(); await p.waitForTimeout(600); }
  await p.goto(`${base}/app/today`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(800);
}

async function touchDrag(p, cdp, box, dx, dy, steps = 8) {
  const x = box.x + box.width / 2, y = box.y + Math.min(40, box.height / 2);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }] });
    await p.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

for (const [w, motion] of [[390, "no-preference"], [390, "reduce"], [1440, "no-preference"]]) {
  const touch = w < 600;
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, reducedMotion: motion, hasTouch: touch, isMobile: touch });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));
  await seed(p);
  const n = await cards(p).count();
  ok(`${w}/${motion} there are cards to come back to`, n > 0, `count=${n}`);
  if (!n) { await ctx.close(); continue; }
  const title = (await cards(p).first().locator("h3").innerText()).trim();
  if (touch) {
    ok(`${w} the hint shows on a touch screen`, await p.locator(".swipe-hint").isVisible());
    const cdp = await ctx.newCDPSession(p);
    // A vertical drag is a scroll: the card stays.
    await touchDrag(p, cdp, await cards(p).first().boundingBox(), 4, 140);
    await p.waitForTimeout(400);
    ok(`${w}/${motion} a vertical drag leaves the card`, (await cards(p).count()) === n);
    await p.evaluate(() => window.scrollTo(0, 0));
    // A short sideways drag springs back.
    await touchDrag(p, cdp, await cards(p).first().boundingBox(), 40, 0, 10);
    await p.waitForTimeout(400);
    ok(`${w}/${motion} a short slow drag springs back`, (await cards(p).count()) === n);
    const style = await p.locator(".swipe-away").first().evaluate((el) => getComputedStyle(el).transform);
    ok(`${w}/${motion} and is back in place`, style === "none" || style === "matrix(1, 0, 0, 1, 0, 0)", style);
    // A long sideways drag sends it.
    const anims = [];
    await p.exposeFunction("noteAnim", (k) => anims.push(k));
    await p.evaluate(() => { const orig = Element.prototype.animate; Element.prototype.animate = function (...a) { window.noteAnim(this.className); return orig.apply(this, a); }; });
    const box = await cards(p).first().boundingBox();
    await touchDrag(p, cdp, box, -box.width * 0.6, 0);
    await p.waitForTimeout(500);
    ok(`${w}/${motion} a long sideways drag sends the card`, (await cards(p).count()) === n - 1);
    if (motion === "reduce") ok(`${w} no fly-away animation under reduce`, !anims.includes("swipe-away"), anims.join());
    else ok(`${w} it flies off`, anims.includes("swipe-away"), anims.join());
  } else {
    // Keyboard: Not now on the first card.
    await cards(p).first().getByRole("button", { name: "Not now" }).focus();
    await p.keyboard.press("Enter");
    await p.waitForTimeout(300);
    ok(`${w} Not now from the keyboard sends the card`, (await cards(p).count()) === n - 1);
    ok(`${w} the hint stays hidden for a mouse`, !(await p.locator(".swipe-hint").isVisible()));
  }
  const line = await p.locator(".today-undo span").innerText().catch(() => "");
  ok(`${w}/${motion} a status line names the save`, line.includes(title) && /7 days/.test(line), line);
  ok(`${w}/${motion} it is in a live region`, (await p.locator('[role="status"] .today-undo').count()) === 1);
  ok(`${w}/${motion} focus is on Undo`, await p.evaluate(() => document.activeElement?.textContent === "Undo"));
  const undo = await p.getByRole("button", { name: "Undo" }).boundingBox();
  ok(`${w}/${motion} Undo is at least 44px tall`, undo && undo.height >= 44, JSON.stringify(undo));
  await p.keyboard.press("Enter");
  await p.waitForTimeout(400);
  ok(`${w}/${motion} Undo brings the card back`, (await cards(p).count()) === n);
  ok(`${w}/${motion} focus returns to its title`, await p.evaluate((t) => document.activeElement?.textContent?.trim() === t, title), title);
  ok(`${w}/${motion} the line is gone`, (await p.locator(".today-undo").count()) === 0);
  ok(`${w}/${motion} no horizontal overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  ok(`${w}/${motion} no page errors`, errs.length === 0, errs.join(" | "));
  await p.screenshot({ path: `${process.env.TMPDIR || "/tmp"}/swipe-${w}-${motion}.png` });
  await ctx.close();
}
await b.close();
if (fail) { console.error(`${fail} failed`); process.exit(1); }
console.log("swipe: all checks pass");
