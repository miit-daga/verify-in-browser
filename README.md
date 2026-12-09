# verify-in-browser

Control a real Chrome from the terminal, without installing a browser extension. For when your coding tool needs a
browser (to open pages, click and type, read what a page shows, take screenshots, or check a site for errors) and a
browser extension is not an option.

What it can do:

- **Step by step:** one Chrome that stays open between commands. `go`, `snap` (what is on the page), `click`, `fill`,
  `press`, `read`, `shot`, `stop`. Headless, or `--headed` to watch it.
- **Signed-in pages:** the browser has its own profile. A person signs into it by hand once (`signin`), and the sign-in
  stays. It can also attach to a Chrome you already run for automation (`start --port 9223`) without taking it over.
- **Read pages** after their JavaScript ran, with links: `read <url> --links`.
- **Screenshots** on desktop, mobile or any size, light or dark.
- **Check pages** for console errors, uncaught exceptions, failed requests, broken images and horizontal overflow:
  `check <url> ...`, or a list of URLs after a deploy.
- **Scripted click-throughs** with assertions (`flow`), for example to check a web change before review.

Safe defaults: writes (POST/PUT/PATCH/DELETE) to other sites are blocked unless one is explicitly allowed, sign-ins and
CAPTCHAs are always left to a person (`NEEDS_PERSON`), it never touches your everyday Chrome profile, and it never
reads cookies or tokens.

## Install

In one step (Claude Code 2.1.275 or later):

```
/plugin install verify-in-browser --marketplace miit-daga/verify-in-browser
```

Or in two steps:

```
/plugin marketplace add miit-daga/verify-in-browser
/plugin install verify-in-browser@verify-in-browser
```

Then restart the session. Updates: `/plugin marketplace update verify-in-browser`, then
`/plugin update verify-in-browser@verify-in-browser`.

Needs Node 20 or newer and Google Chrome (Edge also works). On its first run the skill installs its one dependency,
`playwright-core` (about 14 MB, no browser download), into its own `scripts` folder.

Without the plugin system: copy `skills/verify-in-browser/` into `~/.claude/skills/` and run
`npm install --prefix ~/.claude/skills/verify-in-browser/scripts`.

Tested on macOS. Linux and Windows (PowerShell) notes are in `skills/verify-in-browser/SKILL.md`, section 9; they have
not been tested yet, so reports are welcome.

## Use

Just ask for something that needs a browser ("open this page and tell me what it says", "check my dashboard",
"click through the signup", "is the site throwing errors?", "check it in the browser before review"), or run
`/verify-in-browser`.

By hand, from the skill folder (`node scripts/verify.mjs --help` lists everything):

    node scripts/verify.mjs start --headed
    node scripts/verify.mjs go https://example.com
    node scripts/verify.mjs snap
    node scripts/verify.mjs click '{"role":"link","name":"More information..."}'
    node scripts/verify.mjs read
    node scripts/verify.mjs stop

    node scripts/verify.mjs check http://localhost:3000/ --viewport both
    node scripts/verify.mjs flow examples/add-item.flow.json

## Signing in once

    node scripts/verify.mjs signin https://accounts.google.com/

This opens the skill's own Chrome profile in a normal window (no automation, because Google refuses sign-in in an
automated window). Sign in, quit that browser, then `start`: the session has the sign-in from then on, also after a
restart. The profile lives in `~/.verify-in-browser/profile` (`--profile` to choose another); delete it to forget the
sign-ins.

## License

MIT
