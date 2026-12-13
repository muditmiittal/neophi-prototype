// A save settles into its category: the line that replaces "Analysing" on the
// memory page, its live region, and no motion under reduced motion.
// Run after `npm run serve`: PLAYWRIGHT_EXECUTABLE_PATH=<chromium> node scripts/check-settle.mjs
/* global document, innerWidth -- these lines run inside the page */
import { launchBrowser } from "./browser.mjs";
const b = await launchBrowser();
const base = `http://localhost:${process.env.PORT || 4173}`;
let fail = 0; const ok = (n, c, d = "") => { console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " " + d)); if (!c) fail++; };
for (const [w, motion, touch] of [[1440, "no-preference", false], [390, "reduce", true]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, reducedMotion: motion, hasTouch: touch, isMobile: touch });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(`${base}/app/capture`, { waitUntil: "domcontentloaded" }); await p.waitForTimeout(800);
  await p.getByRole("textbox", { name: "Link" }).fill("https://www.instagram.com/reel/settletest" + w + "/");
  const note = p.locator("textarea").first(); if (await note.count()) await note.fill("weekend trip to the hills, try this place");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await p.waitForURL(/\/app\/m\//, { timeout: 5000 });
  const sawAnalysing = await p.locator(".detail-status .banner").first().textContent({ timeout: 2000 }).catch(() => "");
  ok(`${w} analysing shown first`, /Analysing/.test(sawAnalysing), sawAnalysing);
  await p.waitForSelector(".banner-settled", { timeout: 8000 }).catch(() => {});
  const info = await p.evaluate(() => {
    const s = document.querySelector(".banner-settled"); const live = document.querySelector(".detail-status");
    const sel = document.querySelector(".place .select"); const opt = sel?.selectedOptions?.[0]?.textContent;
    return { text: s?.textContent, liveRole: live?.getAttribute("role"), inLive: !!s?.closest('[role="status"]'),
      anims: document.getAnimations().map((a) => a.animationName).filter(Boolean), placeSettled: document.querySelector(".place")?.classList.contains("is-settled"),
      opt, overflow: document.documentElement.scrollWidth > innerWidth, analysingGone: !document.querySelector(".analysing-dots") };
  });
  console.log(w, JSON.stringify(info), errs);
  ok(`${w} settled line shown`, !!info.text);
  ok(`${w} line is in the live region`, info.inLive && info.liveRole === "status");
  ok(`${w} analysing banner gone`, info.analysingGone);
  ok(`${w} line names what the field shows`, info.text && (info.opt === "Not sure yet" ? /Not sure yet/.test(info.text) : info.text.includes(info.opt)), `${info.opt} / ${info.text}`);
  ok(`${w} no overflow`, !info.overflow);
  if (motion === "reduce") ok(`${w} no settle animation under reduce`, !info.anims.some((n) => /settle/.test(n)), info.anims.join());
  else ok(`${w} settle animations run`, info.anims.some((n) => n === "settle-in"), info.anims.join());
  await p.screenshot({ path: `${process.env.TMPDIR || "/tmp"}/settle-${w}.png` });
  // Reload: the line must not come back for an already-ready memory.
  await p.reload(); await p.waitForTimeout(1500);
  ok(`${w} no line after reload`, (await p.locator(".banner-settled").count()) === 0);
  await ctx.close();
}
await b.close(); process.exit(fail ? 1 : 0);
