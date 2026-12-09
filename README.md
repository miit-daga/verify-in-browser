# verify-in-browser

A plugin with one skill, `verify-in-browser`, that checks a web change in a real Chrome before it goes to review. It
loads the changed pages (desktop and mobile), clicks through the changed behaviour from a short JSON flow, and reports
console errors, uncaught exceptions, failed requests, broken images and horizontal overflow, with a screenshot and an
accessibility tree for every page. Problems get fixed before review, and the PR gets a short "Browser check" note
saying what was and was not covered.

It is a first layer of checks, not a replacement for QA or human review.

## Install

In one step (Claude Code 2.1.275 or later):

```
/plugin install verify-in-browser --marketplace miit-daga/verify-in-browser
```

Or in two steps, from the terminal:

```
claude plugin marketplace add miit-daga/verify-in-browser
claude plugin install verify-in-browser@verify-in-browser
```

Then restart the session. To get updates later: `claude plugin marketplace update verify-in-browser`, then
`claude plugin update verify-in-browser@verify-in-browser`.

Needs Node 20 or newer and Google Chrome (Edge also works). On its first run the skill installs its one dependency,
`playwright-core` (about 14 MB, no browser download), into its own `scripts` folder.

Tested on macOS. Linux and Windows (PowerShell) commands are in `skills/verify-in-browser/SKILL.md`, section 11;
they have not been tested yet.

Without the plugin system: copy `skills/verify-in-browser/` into `~/.claude/skills/` and run
`npm install --prefix ~/.claude/skills/verify-in-browser/scripts`.

## Use

It runs on its own after UI changes, or on request ("check it in the browser", "click through it",
`/verify-in-browser`). Start the app first; the skill tells you when nothing answers at the URL.

By hand, from the skill folder:

    node scripts/verify.mjs check http://localhost:3000/ --viewport both
    node scripts/verify.mjs check http://localhost:3000/ --scroll        # long pages whose sections appear on scroll
    node scripts/verify.mjs flow examples/add-item.flow.json

`node scripts/verify.mjs --help` lists every option. Exit code 0 means PASS and 1 means issues were found. The other
codes are explained in `skills/verify-in-browser/SKILL.md`.

## Safety defaults

- Only URLs on this machine are allowed unless `--allow-remote` is given (for staging or test environments).
- POST, PUT, PATCH and DELETE requests to any remote host are blocked unless `--allow-writes` is given. This applies
  even with `--allow-remote`.
- Every run uses a fresh, empty browser profile. For pages behind a sign-in that a person must do by hand, see
  `SKILL.md`, section 10 (`--cdp`).
- Secrets go in flows as `"$env:NAME"` and are masked in the output and the report.
- Screenshots and reports go to a temp folder, not the repo.

## License

MIT
