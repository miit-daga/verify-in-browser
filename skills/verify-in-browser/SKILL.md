---
name: verify-in-browser
description: Check a web change in a real browser before handing it over for review. Opens the app in Chrome, loads the changed pages on desktop and mobile, clicks through the changed behaviour, and reports console errors, uncaught exceptions, failed requests, broken images and horizontal overflow, with screenshots to look at. Fix what it finds, re-run until it passes, then add a short "Browser check" note to the hand-off or PR. Use after any change a user can see or click in a web app (components, pages, styles, routing, forms, client-side state, API calls a page makes), before calling the work done, and when asked to "check it in the browser", "test the UI", "click through it", "smoke test the page", "any console errors?", "verify before review". Not for backend-only, CLI or library changes with no page to open. A first layer of checks, not a replacement for QA, end-to-end suites or human review.
---

# Verify in browser

Before a web change goes to review, open it in a real browser and check that it works. Code that compiles and passes
its unit tests can still show a blank page, throw in the console, call the wrong endpoint or break the mobile layout.
This skill catches those obvious problems first, so reviewers can spend their time on business logic, edge cases and
overall quality instead.

It is a first layer of verification. It does not replace QA, the project's end-to-end tests or human review, and the
hand-off note must say what it did not cover.

`scripts/verify.mjs` drives Chrome through `playwright-core`. Each run starts a fresh browser with an empty profile (no
cookies, no extensions, nobody's everyday Chrome) and closes it at the end.

## 1. When to run it

- **Run it** when the change touches anything that shows up in a browser: components, pages, styles, routing, forms,
  client-side state, or the API calls a page makes. Run it after the code builds and the unit tests pass, and before
  you say the work is done.
- **Skip it** for backend-only changes with no page in front of them, CLIs, libraries and docs.
- **If the app cannot run locally** (missing secrets, services you cannot start), do not invent a result. Say in the
  hand-off that the browser check was not run, and why.

## 2. Setup (first run, and after each plugin update)

`<skill folder>` below is the folder this SKILL.md is in (the skill's base directory, shown when the skill loads).

    V=<skill folder>/scripts/verify.mjs
    node $V doctor || { npm install --prefix <skill folder>/scripts --no-audit --no-fund && node $V doctor; }

`doctor` prints `OK: node ..., playwright-core ..., browser ...` once the dependency is in place and a browser starts.

The install adds `playwright-core` only (about 14 MB, no browser download), pinned by `package-lock.json`. When the
skill comes from a plugin, an update replaces the folder, so the script prints `SETUP: playwright-core is not
installed` again: run the same install line and continue.

The script uses the installed Google Chrome, then Microsoft Edge, then a Playwright Chromium. With none of them
installed: `npx playwright-core install chromium`. Needs Node 20 or newer.

## 3. Start the app

1. Find the project's dev command (`package.json` scripts, the README, the contributing guide): `npm run dev`,
   `pnpm dev`, `rails s`, `python manage.py runserver`, and so on.
2. If it is already running (`curl -sI http://localhost:<port>` answers), use it and leave it running.
3. Otherwise start it in the background and wait until it answers (bash; PowerShell in section 11):

       for i in $(seq 1 60); do curl -s -o /dev/null http://localhost:3000 && break; sleep 1; done

4. Note that you started it: stop it when you are done (section 8).

Check against the local app or a test environment only. Never point this at production with `--allow-writes`.

## 4. Check the changed pages

    node $V check http://localhost:3000/ http://localhost:3000/settings --viewport both

**Which pages:** every page the change can affect, not only the file you edited. That means the route itself, other
pages that use the changed component, and the page you land on after the changed action. Use `--viewport both` whenever
layout or styles changed. Add `--dark` if the app has a dark theme and the change touches colours.

For each page and viewport it prints the HTTP status, the title, a full-page screenshot, the accessibility tree file,
then every issue and warning, and ends with `RESULT: PASS` or `RESULT: ISSUES`. A `report.json` with everything is
saved in the same folder.

| Counts as an ISSUE (fails the run) | Counts as a warning (report it, judge it) |
|---|---|
| uncaught exception (`pageerror`) | console warning |
| `console.error` | page wider than the viewport (horizontal scroll) |
| request that failed or answered 4xx/5xx | page shows no text at all (blank page?) |
| image that failed to load | |
| page itself answered 4xx/5xx, or did not load | |
| a flow step or assertion that failed | |

| Exit code | Meaning | What to do |
|---|---|---|
| 0 | PASS | Look at the screenshots (section 5), then go on. |
| 1 | ISSUES | Fix and re-run (section 7). |
| 2 | Browser could not start, or `playwright-core` is missing | Do the setup in section 2, or see section 10 for `--cdp`. |
| 3 | `APP_NOT_REACHABLE`: nothing answers at the URL | Start the app or fix the port (section 3). |
| 4 | `REFUSED`: URL is not on this machine | Use the local app. For a staging or test environment only, add `--allow-remote`. |
| 5 | Bad input (flags, flow file, missing `$env:` variable) | Fix the command or the flow file. |

## 5. Look at the screenshots

The script cannot tell whether a page looks right. Open every screenshot it prints and check:

- the thing the task asked for is actually there, with the right text and in the right place;
- nothing overlaps, is cut off or unstyled, and no raw values show (`undefined`, `NaN`, `[object Object]`, `{{name}}`,
  untranslated keys);
- on mobile, nothing runs off the screen and buttons are reachable;
- spinners, skeletons and empty states are not stuck.

If a long page looks empty below the first screen, its sections probably appear on scroll (lazy images,
scroll-triggered animations), and a full-page capture never scrolls. Rerun with `--scroll`, which scrolls through the
page before each screenshot. Do not report such a blank area as a bug before trying `--scroll`.

Next to each screenshot is `<name>.aria.yml`, the page's accessibility tree (roles, names, labels). Use it to pick
selectors for flows, and to check that buttons, links and inputs have names. `--aria` also prints it.

## 6. Click through the changed behaviour

Write a flow for what the change is supposed to do and run it:

    node $V flow /tmp/add-todo.flow.json --viewport both

Cover at least:
- the happy path the task describes;
- one edge case: empty or invalid input and its error message, a cancel, or a reload that should keep the state.

Keep flows short (5 to 15 steps). Write them to a temp folder, not the repo, unless the team has a place for them.
`examples/add-item.flow.json` is a complete example.

```json
{
  "name": "add a todo",
  "start": "http://localhost:3000/todos",
  "viewport": "desktop",
  "steps": [
    { "click": { "role": "button", "name": "Add" } },
    { "expectText": "Title is required" },
    { "fill": { "label": "New todo" }, "value": "Buy milk" },
    { "press": "Enter", "on": { "label": "New todo" } },
    { "expectCount": { "css": "[data-testid=todo-list] li" }, "count": 1 },
    { "reload": true },
    { "expectText": "Buy milk", "in": { "testId": "todo-list" } },
    { "screenshot": "after reload" }
  ]
}
```

**Targets.** Prefer what a user sees, so the flow survives markup changes:
`{ "role": "button", "name": "Save" }`, `{ "label": "Email" }`, `{ "text": "Sign out" }`,
`{ "placeholder": "Search" }`, `{ "testId": "cart" }`. Add `"exact": true` for exact name matching. CSS
(`{ "css": "#id" }` or a plain string such as `"#id"`) and Playwright selector strings (`"text=Save"`,
`"role=button[name=\"Save\"]"`) also work. If a target matches several elements, actions fail with "strict mode
violation": make the target more specific.

**Steps.** Each step is one object with one action:

| Action | Form |
|---|---|
| navigate | `{"goto": "/path"}` (relative to `start`), `{"reload": true}`, `{"back": true}` |
| interact | `{"click": T}`, `{"dblclick": T}`, `{"hover": T}`, `{"check": T}`, `{"uncheck": T}` |
| type | `{"fill": T, "value": "..."}`, `{"select": T, "value": "..."}`, `{"press": "Enter", "on": T}` (`on` optional) |
| wait | `{"waitFor": T}` (visible), `{"wait": 500}` (ms; use sparingly) |
| assert | `{"expectVisible": T}`, `{"expectHidden": T}`, `{"expectText": "...", "in": T}`, `{"expectNoText": "..."}`, `{"expectUrl": "/orders"}` or `{"expectUrl": "/\\/orders\\/\\d+$/"}`, `{"expectCount": T, "count": 3}`, `{"expectValue": T, "value": "..."}` |
| record | `{"screenshot": "name"}` |

Assertions retry until `--timeout` (default 10 s). When a step fails, the script saves a `...-fail-stepN.png`, skips
the remaining steps and reports the failure as an issue. Console and network problems are collected across the whole
flow.

**Secrets.** For a password or token, write `"value": "$env:TEST_PASSWORD"` and set the variable when you run the
script. The value is masked in the output and in `report.json`. Screenshots still show whatever the page displays.
Never put a real credential in a flow file.

## 7. Fix and re-run

- **Caused by the change:** fix it, then re-run the same `check` and `flow` commands until they pass.
- **Not converging:** stop after 3 rounds of fix and re-run, and report what is left instead of looping.
- **Looks unrelated to the change:** do not fix it quietly and do not hide it. If it is cheap, check whether it also
  happens without the change, for example on the base branch in a separate git worktree. Otherwise report it as "seen
  on this page, probably not from this change (not confirmed)".
- **Known noise** (a dev-server websocket, a third-party script that needs a key you do not have locally): add
  `--ignore '<regex>'` with the narrowest pattern that matches, and list every ignore in the hand-off.
- **Never weaken the check to get a PASS.** No broad `--ignore` such as `.`, no deleting a failing step, and no changing
  an expected text to whatever the broken page shows.

## 8. Hand-off note, then clean up

Add a short note to the hand-off message or the PR description:

```
Browser check, 2026-12-09 (Chrome 158, desktop 1366x900 + mobile 390x844, local app via `npm run dev`)
- Pages /todos, /settings: no console errors, no failed requests, no broken images
- Flow "add a todo" (8 steps): pass. Edge case "empty title shows an error": pass
- Fixed during the check: TypeError in TodoList when the list is empty
- Ignored: GET /favicon.ico 404 (also on main)
- Not covered: Safari and Firefox, the real payment provider, a screen-reader pass, performance
```

Attach screenshots to the PR only if they show no customer or personal data, and never commit them. Delete the output
folder when it holds anything sensitive. Stop the dev server if you started it.

## 9. Rules

- **Local by default.** `--allow-remote` is for staging and test environments only. Even then, POST, PUT, PATCH and
  DELETE requests to any host that is not on this machine are blocked (and listed) unless `--allow-writes` is given.
  That includes remote calls made by a local page, such as analytics beacons. Use `--allow-writes` only for a test
  backend you are allowed to write to. Never use it against production.
- **Test accounts and test data only.** Secrets come from environment variables via `$env:NAME`. Never write them into
  a flow file, a report, a chat message or a PR.
- **Never automate a real sign-in** (Google, SSO, two-factor) and never solve or get around a CAPTCHA or a bot check.
  For pages behind such a sign-in, let a person sign in by hand and use `--cdp` (section 10), or ask the person to check
  that part.
- **Do not claim a check that did not run.** If the app would not start or a step could not be automated, say so.

## 10. Pages that need a signed-in browser (`--cdp`)

Some pages sit behind a sign-in that must not be automated. For those, attach to a separate Chrome that a person signed
into by hand:

1. Use a separate profile folder, never your everyday Chrome profile (Chrome 136 and later refuse remote debugging on
   the default profile anyway).
2. Sign in once by hand: start Chrome with only `--user-data-dir="$HOME/chrome-verify"` (no debugging port, because
   Google refuses sign-in in a window controlled by automation), sign in, then quit it.
3. Start it for checks (macOS shown; Linux and Windows commands are in section 11):

       open -na "Google Chrome" --args --user-data-dir="$HOME/chrome-verify" --remote-debugging-port=9222 --no-first-run
       for i in $(seq 1 10); do curl -s localhost:9222/json/version >/dev/null && break; sleep 1; done
       curl -s -X PUT "localhost:9222/json/new?about:blank" >/dev/null

4. Run with `--cdp http://localhost:9222`. The script opens its own tab, closes only that tab and leaves Chrome
   running. Mobile emulation is limited to the window size in this mode.

If attaching fails with "Browser context management is not supported", Chrome has no open window. Open a blank tab
with the `curl -X PUT .../json/new?about:blank` line above and rerun. Never read, export or print that profile's
cookies or tokens.

## 11. Linux and Windows (not yet tested)

The script is plain Node and Playwright, so it should work the same on all three systems. Only the shell commands
around it differ. These have not been tested yet: if something fails, report it in the hand-off rather than guessing.

**Linux**
- Chrome: install Google Chrome (`google-chrome`), or use a Playwright Chromium with its system libraries:
  `npx playwright-core install --with-deps chromium` (needs sudo).
- Servers and CI without a display: the default headless mode works. `--headed` needs a display (or `xvfb-run node $V ...`).
- `--cdp` (section 10):

      google-chrome --user-data-dir="$HOME/chrome-verify" --remote-debugging-port=9222 --no-first-run &

- Everything else in this file (bash loops, `curl`) works as written.

**Windows (PowerShell)**
- Set the script path: `$V = "<skill folder>\scripts\verify.mjs"`, then `node $V check http://localhost:3000/`.
- Wait for the app (section 3):

      for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest http://localhost:3000 -UseBasicParsing -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep 1 } }

- Setup check (section 2): `node $V doctor; if ($LASTEXITCODE -ne 0) { npm install --prefix "<skill folder>\scripts" --no-audit --no-fund; node $V doctor }`
- Secrets for flows: `$env:TEST_PASSWORD = "..."` in the same PowerShell window, then run the flow. The `"$env:NAME"`
  text inside a flow file is this script's own syntax, read the same way on every system.
- `--ignore` patterns: use single quotes (`--ignore 'webpack-hmr'`) so PowerShell leaves them alone.
- `--cdp` (section 10):

      & "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" --user-data-dir="$env:USERPROFILE\chrome-verify" --remote-debugging-port=9222 --no-first-run
      Invoke-RestMethod -Method Put "http://localhost:9222/json/new?about:blank" | Out-Null

- Use `curl.exe`, not `curl`, if you copy a bash `curl` line (in PowerShell, `curl` is an alias for Invoke-WebRequest).
- Screenshots and reports go to `%TEMP%\verify-in-browser-*` by default.

## 12. Troubleshooting

| Symptom | Fix |
|---|---|
| `SETUP: playwright-core is not installed` | `npm install --prefix <skill folder>/scripts`, then `node $V doctor` |
| `BROWSER: could not start Chrome...` | Install Google Chrome, or `npx playwright-core install chromium` |
| `APP_NOT_REACHABLE` | The dev server is not up yet or uses another port. Check its log, wait, rerun. |
| Every page reports the same websocket or HMR error | Dev-server noise: one `--ignore` per pattern (`--ignore 'webpack-hmr' --ignore 'ws://localhost'`), and list them in the hand-off |
| A step times out but the element is there | The error names the reason (not visible, not stable, another element intercepts clicks, detached). Check the `.aria.yml` file and use role + name. |
| Passes headless, fails with `--headed` (or the other way round) | Animations and focus run differently in a visible window. Open the `...-fail-stepN.png`: often the page already moved on by itself (an intro that finishes, a modal that closes). Assert the outcome (`expectHidden`, `expectText`) instead of clicking through the transition. |
| Screenshot mostly blank below the first screen | Content appears on scroll: rerun with `--scroll` (section 5). |
| Page or window closed before the check finished | Someone closed the `--headed` window, or the browser went away. Rerun. |
| Login needed | Test account with `$env:` values in a flow, or section 10 for a sign-in that must be done by hand |
| `blocked (not sent...)` lines | Writes to a remote host were stopped on purpose. Use `--allow-writes` only for a test backend. |
