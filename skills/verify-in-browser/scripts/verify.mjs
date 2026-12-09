#!/usr/bin/env node
// verify-in-browser: open a web app in a real Chrome, check pages or run a short click-through, and report
// console errors, uncaught exceptions, failed requests, broken images and layout overflow, with screenshots.
//
//   node verify.mjs check <url> [<url> ...]    load each page and report problems
//   node verify.mjs flow <flow.json>          run the steps of a flow file (see ../examples/)
//   node verify.mjs doctor                    check the setup: dependency installed and a browser starts
//
// Options:
//   --viewport desktop|mobile|both   desktop 1366x900, mobile 390x844 (default desktop)
//   --dark                           emulate a dark colour scheme
//   --out <dir>                      folder for screenshots and report.json (default: a new folder in the temp dir)
//   --aria                           also print each page's accessibility tree (it is always saved to --out)
//   --wait <ms>                      extra wait after each page load (default 500)
//   --timeout <ms>                   timeout for each flow step and assertion (default 10000)
//   --ignore <regex>                 drop console messages and requests that match (repeat for more than one)
//   --headed                         show the browser window
//   --scroll                         scroll through each page before its screenshot (content that appears on scroll)
//   --cdp <url>                      use a running Chrome started with --remote-debugging-port (signed-in pages)
//   --allow-remote                   allow URLs that are not on this machine (staging, test environments)
//   --allow-writes                   let POST/PUT/PATCH/DELETE reach hosts that are not on this machine
//   --json <file>                    also write the full report to this file
//
// Exit codes: 0 PASS, 1 ISSUES found, 2 browser could not start, 3 app not reachable, 4 refused by a safety rule,
// 5 bad input.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function fail(code, msg) { console.error(msg); process.exit(code); }
function usage(code) {
  const src = fs.readFileSync(new URL(import.meta.url), "utf8").split("\n");
  const end = src.findIndex(l => l.startsWith("import "));
  console.error(src.slice(1, end).map(l => l.replace(/^\/\/ ?/, "")).join("\n").trim());
  process.exit(code);
}

// ---------- arguments ----------
const BOOL = new Set(["dark", "aria", "headed", "scroll", "allow-remote", "allow-writes"]);
const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd || ["-h", "--help", "help"].includes(cmd)) usage(cmd ? 0 : 5);
const flags = { ignore: [] };
const pos = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) { pos.push(a); continue; }
  const k = a.slice(2);
  if (BOOL.has(k)) { flags[k] = true; continue; }
  const v = argv[++i];
  if (v === undefined) fail(5, `BAD_INPUT: --${k} needs a value.`);
  if (k === "ignore") flags.ignore.push(v); else flags[k] = v;
}
const WAIT = Number(flags.wait ?? 500);
const TIMEOUT = Number(flags.timeout ?? 10000);
const LOAD_TIMEOUT = 30000;
let IGNORE;
try { IGNORE = flags.ignore.map(r => new RegExp(r, "i")); } catch (e) { fail(5, `BAD_INPUT: --ignore is not a valid regex: ${e.message}`); }

let chromium;
try { ({ chromium } = await import("playwright-core")); }
catch { fail(2, `SETUP: playwright-core is not installed. Run once: npm install --prefix "${path.dirname(fileURLToPath(import.meta.url))}"`); }

// ---------- helpers ----------
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const isLocal = h => h === "localhost" || h.endsWith(".localhost") || /^127\./.test(h) || h === "[::1]" || h === "::1" || h === "0.0.0.0";
const trim = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
// First line of an error plus the call-log lines that say why (e.g. "element is not stable",
// "<div> intercepts pointer events"), so a timed-out step explains itself.
const short = e => {
  const lines = String(e?.message || e).split("\n");
  const head = lines.filter(l => l.trim() && !/^\s*(Call log|=+|-\s)/.test(l)).slice(0, 2).join(" ").trim();
  const log = lines.filter(l => /^\s*-\s/.test(l)).map(l => l.trim().replace(/^-\s*/, ""));
  const why = [...new Set(log.filter(l => !/^(retrying|waiting \d+ms|attempting|navigating|waiting for (navigation|scheduled))/i.test(l)))].slice(-2);
  return trim(head + (why.length ? " | " + why.join(" | ") : ""), 400);
};
const slug = s => s.replace(/^https?:\/\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "page";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const counted = arr => [...arr.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].map(([x, n]) => (n > 1 ? `${x}  (x${n})` : x));

function guard(u, base) {
  let url;
  try { url = new URL(u, base); } catch { fail(5, `BAD_INPUT: not a URL: ${u}`); }
  if (!["http:", "https:", "file:"].includes(url.protocol)) fail(5, `BAD_INPUT: only http, https and file URLs are supported: ${u}`);
  if (url.protocol !== "file:" && !isLocal(url.hostname) && !flags["allow-remote"])
    fail(4, `REFUSED: ${url.host} is not on this machine. Check the local app instead, or, for a staging or test environment, rerun with --allow-remote (writes to it stay blocked unless --allow-writes). Never use --allow-writes against production.`);
  return url.href;
}

const VIEWPORTS = {
  desktop: { viewport: { width: 1366, height: 900 } },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
function viewportsFrom(v) {
  const s = v || "desktop";
  if (s === "both") return ["desktop", "mobile"];
  if (!VIEWPORTS[s]) fail(5, `BAD_INPUT: --viewport must be desktop, mobile or both (got "${s}").`);
  return [s];
}

const OUT = cmd === "doctor" ? null : flags.out ? path.resolve(flags.out) : fs.mkdtempSync(path.join(os.tmpdir(), "verify-in-browser-"));
if (OUT) fs.mkdirSync(OUT, { recursive: true });

// ---------- browser ----------
let browser, attached = false, launchedWith = "";
async function openBrowser() {
  if (flags.cdp) {
    try { browser = await chromium.connectOverCDP(flags.cdp, { timeout: 10000 }); attached = true; return; }
    catch (e) {
      fail(2, `BROWSER: cannot attach to ${flags.cdp}: ${short(e)}\nIf it says "Browser context management is not supported", the Chrome has no window: open a blank tab with\n  curl -s -X PUT "${flags.cdp.replace(/\/$/, "")}/json/new?about:blank"\nand rerun. If nothing answers, start Chrome with --remote-debugging-port (see the skill, section 10).`);
    }
  }
  let last;
  for (const opt of [{ channel: "chrome" }, { channel: "msedge" }, {}]) {
    try { browser = await chromium.launch({ ...opt, headless: !flags.headed }); launchedWith = opt.channel || "playwright chromium"; return; } catch (e) { last = e; }
  }
  fail(2, `BROWSER: could not start Chrome, Edge or a Playwright Chromium (${short(last)}). Install Google Chrome, or run: npx playwright-core install chromium`);
}

async function newPage(vp) {
  if (attached) {
    const ctx = browser.contexts()[0];
    if (!ctx) fail(2, `BROWSER: the Chrome at ${flags.cdp} has no window. Open a blank tab: curl -s -X PUT "${flags.cdp.replace(/\/$/, "")}/json/new?about:blank", then rerun.`);
    const page = await ctx.newPage();
    await page.setViewportSize(VIEWPORTS[vp].viewport);
    if (flags.dark) await page.emulateMedia({ colorScheme: "dark" });
    return { page, close: () => page.close().catch(() => {}) };   // close only our own tab, never the browser
  }
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], colorScheme: flags.dark ? "dark" : "light", serviceWorkers: "block", ignoreHTTPSErrors: false });
  const page = await ctx.newPage();
  return { page, close: () => ctx.close().catch(() => {}) };
}

// Collects everything that goes wrong while a page is open.
async function watch(page) {
  const r = { consoleErrors: [], consoleWarnings: [], pageErrors: [], failedRequests: [], blockedWrites: [], ignored: 0 };
  page.on("crash", () => { r.crashed = true; });
  const ignored = s => (IGNORE.some(re => re.test(s)) ? (r.ignored++, true) : false);
  page.on("console", m => {
    const type = m.type();
    if (type !== "error" && type !== "warning") return;
    const text = m.text();
    if (/^Failed to load resource/.test(text)) return;          // the network listeners below report these with the URL
    if (/ERR_BLOCKED_BY_CLIENT/.test(text) && r.blockedWrites.length) return;
    const loc = m.location();
    const line = text + (loc?.url ? `  (${trim(loc.url, 100)}:${loc.lineNumber})` : "");
    if (ignored(line)) return;
    (type === "error" ? r.consoleErrors : r.consoleWarnings).push(trim(line, 400));
  });
  page.on("pageerror", e => {
    const t = String(e?.stack || e?.message || e).split("\n").slice(0, 4).join("\n      ");
    if (!ignored(t)) r.pageErrors.push(t);
  });
  page.on("requestfailed", req => {
    const why = req.failure()?.errorText || "failed";
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/.test(why)) return;   // cancelled by a navigation, or our own write block
    const t = `${req.method()} ${trim(req.url())} -> ${why}`;
    if (!ignored(t)) r.failedRequests.push(t);
  });
  page.on("response", res => {
    if (res.status() < 400) return;
    const t = `${res.request().method()} ${trim(res.url())} -> HTTP ${res.status()}`;
    if (!ignored(t)) r.failedRequests.push(t);
  });
  // Safety: writes to hosts that are not on this machine are blocked unless --allow-writes.
  await page.route("**/*", route => {
    const req = route.request();
    let host = "";
    try { const u = new URL(req.url()); if (!u.protocol.startsWith("http")) return route.continue(); host = u.hostname; } catch { return route.continue(); }
    if (!SAFE_METHODS.has(req.method()) && !isLocal(host) && !flags["allow-writes"]) {
      r.blockedWrites.push(`${req.method()} ${trim(req.url())}`);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  return r;
}

async function go(page, url) {
  try { return await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_TIMEOUT }); }
  catch (e) {
    const code = (e.message.match(/ERR_[A-Z_]+/) || [""])[0];
    if (/ERR_(CONNECTION_REFUSED|CONNECTION_RESET|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|CONNECTION_TIMED_OUT)/.test(code))
      throw Object.assign(new Error(`APP_NOT_REACHABLE: nothing answers at ${url} (${code}). Start the app (or check the port), wait until it answers, then rerun.`), { code: 3 });
    throw e;
  }
}
async function settle(page) {
  await page.waitForLoadState("load", { timeout: LOAD_TIMEOUT }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});   // dev servers with open sockets may never go idle
  await sleep(WAIT);
}
async function inspect(page) {
  return page.evaluate(() => {
    const broken = [...document.images].filter(i => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.src)).map(i => i.currentSrc || i.src);
    const over = document.documentElement.scrollWidth - window.innerWidth;
    return { title: document.title, brokenImages: [...new Set(broken)].slice(0, 10), overflowPx: over > 1 ? over : 0, textLength: (document.body?.innerText || "").trim().length };
  }).catch(() => ({ title: "", brokenImages: [], overflowPx: 0, textLength: -1 }));
}
// Scroll down in steps so lazy images and scroll-triggered animations run, then go back to the top.
async function scrollThrough(page) {
  await page.evaluate(async () => {
    const pause = ms => new Promise(r => setTimeout(r, ms));
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 80; y += step, i++) { window.scrollTo(0, y); await pause(200); }
    window.scrollTo(0, 0);
    await pause(500);
  }).catch(() => {});
}
async function snapshot(page, name) {
  if (flags.scroll) await scrollThrough(page);
  const out = {};
  const png = path.join(OUT, `${name}.png`);
  try { await page.screenshot({ path: png, fullPage: true, timeout: 15000 }); out.screenshot = png; } catch (e) { out.screenshotError = short(e); }
  try {
    const tree = await page.locator("body").ariaSnapshot({ timeout: 5000 });
    const yml = path.join(OUT, `${name}.aria.yml`);
    fs.writeFileSync(yml, tree + "\n");
    out.aria = yml;
    if (flags.aria) out.ariaText = tree.length > 4000 ? tree.slice(0, 4000) + "\n… (truncated, full tree in " + yml + ")" : tree;
  } catch { /* pages without a body (PDF viewer, about:blank) */ }
  return out;
}

// ---------- report ----------
function judge(e) {
  const issues = [];
  if (e.loadError) issues.push(`page did not load: ${e.loadError}`);
  if (e.watch.crashed) issues.push("the page crashed (renderer crash); rerun, and treat a repeat as a real bug");
  else if (e.pageClosed) issues.push("the page or window closed before the check finished (window closed by hand, or the browser went away); rerun");
  if (e.status >= 400) issues.push(`page answered HTTP ${e.status}`);
  if (e.failedStep) issues.push(`flow step ${e.failedStep.index} failed: ${e.failedStep.error}`);
  for (const x of counted(e.watch.pageErrors)) issues.push(`uncaught exception: ${x}`);
  for (const x of counted(e.watch.consoleErrors)) issues.push(`console error: ${x}`);
  for (const x of counted(e.watch.failedRequests)) issues.push(`failed request: ${x}`);
  for (const x of e.brokenImages) {
    if (IGNORE.some(re => re.test(x))) e.watch.ignored++; else issues.push(`broken image: ${trim(x)}`);
  }
  const warnings = counted(e.watch.consoleWarnings).map(x => `console warning: ${x}`);
  if (e.overflowPx) warnings.push(`page is ${e.overflowPx}px wider than the viewport (horizontal scroll)`);
  if (e.textLength === 0) warnings.push("page shows no text at all (blank page?)");
  e.issues = issues; e.warnings = warnings;
  return e;
}
function print(e) {
  console.log(`\n== ${e.label} [${e.viewport}]  ${e.status ? "HTTP " + e.status : ""}  "${trim(e.title || "", 80)}"${e.finalUrl && e.finalUrl !== e.url ? "\n   ended on: " + e.finalUrl : ""}`);
  if (e.steps) for (const s of e.steps) console.log(`   [${s.index}/${e.steps.length}] ${s.desc} ... ${s.status === "ok" ? "ok" : s.status === "skipped" ? "skipped" : "FAIL: " + s.error}${s.screenshot ? "  -> " + s.screenshot : ""}`);
  if (e.screenshot) console.log(`   screenshot: ${e.screenshot}`);
  if (e.screenshotError) console.log(`   screenshot failed: ${e.screenshotError}`);
  if (e.aria) console.log(`   accessibility tree: ${e.aria}`);
  for (const x of e.issues) console.log(`   ISSUE   ${x}`);
  for (const x of e.warnings) console.log(`   warning ${x}`);
  if (e.watch.blockedWrites.length) console.log(`   blocked (not sent, host is not on this machine; --allow-writes only for a test backend):\n${counted(e.watch.blockedWrites).map(x => "     - " + x).join("\n")}`);
  if (e.watch.ignored) console.log(`   ignored by --ignore: ${e.watch.ignored}`);
  if (e.ariaText) console.log("   --- accessibility tree ---\n" + e.ariaText.split("\n").map(l => "   " + l).join("\n"));
  console.log(`   -> ${e.issues.length ? "ISSUES " + e.issues.length : "OK"}${e.warnings.length ? ", warnings " + e.warnings.length : ""}`);
}

// ---------- flow steps ----------
const ACTIONS = ["goto", "click", "dblclick", "hover", "fill", "press", "select", "check", "uncheck", "waitFor", "wait",
  "expectVisible", "expectHidden", "expectText", "expectNoText", "expectUrl", "expectCount", "expectValue", "screenshot", "reload", "back"];
const NEEDS_TARGET = new Set(["click", "dblclick", "hover", "fill", "select", "check", "uncheck", "waitFor", "expectVisible", "expectHidden", "expectCount", "expectValue"]);
const secretValues = new Set();

function resolveValue(v, where) {
  if (typeof v !== "string") return v;
  const m = v.match(/^\$env:([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!m) return v;
  const val = process.env[m[1]];
  if (val === undefined) fail(5, `BAD_INPUT: ${where} uses $env:${m[1]}, but that environment variable is not set.`);
  secretValues.add(val);
  return val;
}
// Values under 4 characters are not replaced in free text (masking "x" would garble every message); real secrets are longer.
// Steps that type a secret always show "***" whatever its length.
const mask = s => { let o = String(s); for (const v of secretValues) if (v && v.length >= 4) o = o.split(v).join("***"); return o; };

function target(page, t, where) {
  if (typeof t === "string") return page.locator(t);
  if (t && typeof t === "object") {
    const exact = t.exact === true;
    if (t.role) return page.getByRole(t.role, t.name !== undefined ? { name: t.name, exact } : {});
    if (t.label) return page.getByLabel(t.label, { exact });
    if (t.text) return page.getByText(t.text, { exact });
    if (t.placeholder) return page.getByPlaceholder(t.placeholder, { exact });
    if (t.testId) return page.getByTestId(t.testId);
    if (t.css) return page.locator(t.css);
  }
  fail(5, `BAD_INPUT: ${where}: a target is a selector string or one of {role,name}, {label}, {text}, {placeholder}, {testId}, {css}.`);
}
const describeTarget = t => (typeof t === "string" ? t : t.role ? `role=${t.role}${t.name !== undefined ? ` "${t.name}"` : ""}` : Object.entries(t).filter(([k]) => k !== "exact").map(([k, v]) => `${k}="${v}"`).join(" "));

async function until(fn, what) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < TIMEOUT) {
    try { last = await fn(); if (last === true) return; } catch (e) { last = short(e); }
    await sleep(200);
  }
  throw new Error(`${what} (waited ${TIMEOUT} ms)${typeof last === "string" ? ": " + last : ""}`);
}
// "/.../flags" is a regex (flags from dgimsuy only, so a path like "/a/b" stays a plain substring)
const urlMatches = (url, want) => (/^\/.+\/[dgimsuy]*$/.test(want) ? new RegExp(want.slice(1, want.lastIndexOf("/")), want.slice(want.lastIndexOf("/") + 1)).test(url) : url.includes(want));

function parseStep(s, i, start) {
  const where = `step ${i + 1}`;
  if (!s || typeof s !== "object") fail(5, `BAD_INPUT: ${where} is not an object.`);
  const action = Object.keys(s).find(k => ACTIONS.includes(k));
  if (!action) fail(5, `BAD_INPUT: ${where} has no known action. Actions: ${ACTIONS.join(", ")}.`);
  if (NEEDS_TARGET.has(action) && (s[action] === true || s[action] == null)) fail(5, `BAD_INPUT: ${where}: "${action}" needs a target.`);
  if (action === "goto") s._url = guard(s.goto, start);
  if (["fill", "select", "expectValue"].includes(action)) {
    if (s.value === undefined) fail(5, `BAD_INPUT: ${where}: "${action}" needs "value".`);
    s._value = resolveValue(s.value, where);
  }
  if (action === "expectCount" && typeof s.count !== "number") fail(5, `BAD_INPUT: ${where}: "expectCount" needs a numeric "count".`);
  return { ...s, action, where };
}
function describe(s) {
  const v = s[s.action];
  const tgt = NEEDS_TARGET.has(s.action) ? describeTarget(v) : "";
  const valueShown = s._value !== undefined ? ` = ${secretValues.has(s._value) ? "***" : JSON.stringify(s._value)}` : "";
  switch (s.action) {
    case "goto": return `goto ${s._url}`;
    case "press": return `press ${v}${s.on ? " on " + describeTarget(s.on) : ""}`;
    case "wait": return `wait ${v} ms`;
    case "expectText": case "expectNoText": return `${s.action} ${JSON.stringify(mask(v))}${s.in ? " in " + describeTarget(s.in) : ""}`;
    case "expectUrl": return `expectUrl ${v}`;
    case "expectCount": return `expectCount ${tgt} == ${s.count}`;
    case "screenshot": return `screenshot ${v}`;
    case "reload": case "back": return s.action;
    default: return `${s.action} ${tgt}${valueShown}`;
  }
}
async function runStep(page, s) {
  const v = s[s.action];
  const loc = () => target(page, v, s.where);
  const opt = { timeout: TIMEOUT };
  switch (s.action) {
    case "goto": await go(page, s._url); await settle(page); return;
    case "click": await loc().click(opt); await settle(page); return;
    case "dblclick": await loc().dblclick(opt); await settle(page); return;
    case "hover": await loc().hover(opt); return;
    case "fill": await loc().fill(String(s._value), opt); return;
    case "select": await loc().selectOption(s._value, opt); return;
    case "check": await loc().check(opt); return;
    case "uncheck": await loc().uncheck(opt); return;
    case "press": if (s.on) await target(page, s.on, s.where).press(v, opt); else await page.keyboard.press(v); await settle(page); return;
    case "waitFor": case "expectVisible": await loc().first().waitFor({ state: "visible", timeout: TIMEOUT }); return;
    case "expectHidden": await loc().first().waitFor({ state: "hidden", timeout: TIMEOUT }); return;
    case "wait": await sleep(Number(v)); return;
    case "expectText": case "expectNoText": {
      const want = String(resolveValue(v, s.where));
      const scope = s.in ? target(page, s.in, s.where).first() : page.locator("body");
      const has = async () => (await scope.innerText({ timeout: 2000 })).includes(want);
      if (s.action === "expectText") await until(has, `text ${JSON.stringify(mask(want))} not found`);
      else await until(async () => !(await has()), `text ${JSON.stringify(mask(want))} is still on the page`);
      return;
    }
    case "expectUrl": await until(async () => urlMatches(page.url(), String(v)) || `url is ${page.url()}`, `url does not match ${v}`); return;
    case "expectCount": await until(async () => { const n = await loc().count(); return n === s.count || `found ${n}`; }, `expected ${s.count} matches for ${describeTarget(v)}`); return;
    case "expectValue": await until(async () => { const x = await loc().inputValue({ timeout: 2000 }); return x === String(s._value) || `value is ${JSON.stringify(mask(x))}`; }, `value differs`); return;
    case "screenshot": { const p = path.join(OUT, `${slug(String(v))}.png`); await page.screenshot({ path: p, fullPage: true }); s.screenshot = p; return; }
    case "reload": await page.reload({ waitUntil: "domcontentloaded", timeout: LOAD_TIMEOUT }); await settle(page); return;
    case "back": await page.goBack({ waitUntil: "domcontentloaded", timeout: LOAD_TIMEOUT }); await settle(page); return;
  }
}

// ---------- commands ----------
const report = [];
let exit = 0;
const closers = [];
if (cmd === "doctor") {
  await openBrowser();
  const pw = JSON.parse(fs.readFileSync(new URL("./node_modules/playwright-core/package.json", import.meta.url), "utf8")).version;
  console.log(`OK: node ${process.version}, playwright-core ${pw}, browser ${browser.version()} (${attached ? "attached via --cdp" : launchedWith}${flags.headed ? ", headed" : ""})`);
  await browser.close().catch(() => {});
  process.exit(0);
}
try {
  if (cmd === "check") {
    if (!pos.length) usage(5);
    const urls = pos.map(u => guard(u));
    const vps = viewportsFrom(flags.viewport);
    await openBrowser();
    for (const url of urls) for (const vp of vps) {
      const { page, close } = await newPage(vp); closers.push(close);
      const w = await watch(page);
      const e = { kind: "check", label: url, url, viewport: vp, watch: w };
      try { const res = await go(page, url); e.status = res?.status(); await settle(page); }
      catch (err) { if (err.code === 3) throw err; e.loadError = short(err); }
      e.finalUrl = page.url();
      Object.assign(e, await inspect(page), await snapshot(page, `${slug(new URL(url).pathname === "/" ? new URL(url).host : new URL(url).pathname)}-${vp}`));
      e.pageClosed = page.isClosed();
      print(judge(e)); report.push(e);
      await close();
    }
  } else if (cmd === "flow") {
    if (!pos[0]) usage(5);
    let spec;
    try { spec = JSON.parse(fs.readFileSync(pos[0], "utf8")); } catch (err) { fail(5, `BAD_INPUT: cannot read flow file ${pos[0]}: ${err.message}`); }
    if (!spec.start || !Array.isArray(spec.steps) || !spec.steps.length) fail(5, `BAD_INPUT: a flow needs "start" (URL) and a non-empty "steps" list.`);
    const start = guard(spec.start);
    const steps = spec.steps.map((s, i) => parseStep(s, i, start));
    const vps = viewportsFrom(flags.viewport || spec.viewport);
    const name = spec.name || path.basename(pos[0], ".json");
    await openBrowser();
    for (const vp of vps) {
      const { page, close } = await newPage(vp); closers.push(close);
      const w = await watch(page);
      const e = { kind: "flow", label: `flow "${name}"`, url: start, viewport: vp, watch: w, steps: [] };
      try {
        const res = await go(page, start); e.status = res?.status(); await settle(page);
        let failed = false;
        for (const [i, s] of steps.entries()) {
          const rec = { index: i + 1, desc: describe(s) };
          if (failed) { rec.status = "skipped"; e.steps.push(rec); continue; }
          const t0 = Date.now();
          try { const st = { ...s }; await runStep(page, st); rec.status = "ok"; rec.ms = Date.now() - t0; if (st.screenshot) rec.screenshot = st.screenshot; }
          catch (err) {
            if (err.code === 3) throw err;
            failed = true; rec.status = "fail"; rec.error = mask(short(err));
            const p = path.join(OUT, `${slug(name)}-${vp}-fail-step${i + 1}.png`);
            await page.screenshot({ path: p, fullPage: true }).then(() => (rec.screenshot = p)).catch(() => {});
            e.failedStep = { index: i + 1, error: rec.error };
          }
          e.steps.push(rec);
        }
      } catch (err) { if (err.code === 3) throw err; e.loadError = short(err); }
      e.finalUrl = page.url();
      Object.assign(e, await inspect(page), await snapshot(page, `${slug(name)}-${vp}-end`));
      e.pageClosed = page.isClosed();
      print(judge(e)); report.push(e);
      await close();
    }
  } else usage(5);

  const issues = report.reduce((n, e) => n + e.issues.length, 0);
  const warnings = report.reduce((n, e) => n + e.warnings.length, 0);
  exit = issues ? 1 : 0;
  const version = browser?.version?.() || "";
  console.log(`\nRESULT: ${issues ? "ISSUES" : "PASS"} (${report.length} run${report.length === 1 ? "" : "s"}, ${issues} issue${issues === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"})${version ? "  browser " + version : ""}`);
  const json = JSON.stringify({ date: new Date().toISOString(), browser: version, result: issues ? "ISSUES" : "PASS", runs: report.map(({ ariaText, ...e }) => e) }, null, 2);
  fs.writeFileSync(path.join(OUT, "report.json"), mask(json));
  if (flags.json) fs.writeFileSync(flags.json, mask(json));
  console.log(`report and screenshots: ${OUT}`);
} catch (err) {
  exit = err.code || 1;
  console.error(mask(err.code ? err.message : "ERROR: " + short(err)));
} finally {
  for (const c of closers) await c();
  if (browser) await browser.close().catch(() => {});   // with --cdp this only disconnects; that Chrome keeps running
}
process.exit(exit);
