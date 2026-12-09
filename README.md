# verify-in-browser

A skill that checks a web change in a real Chrome before it goes to review. It loads the changed pages (desktop and
mobile), clicks through the changed behaviour from a short JSON flow, and reports console errors, uncaught exceptions,
failed requests, broken images and horizontal overflow, with a screenshot and an accessibility tree for every page.
Problems get fixed before review, and the PR gets a short "Browser check" note saying what was and was not covered.

It is a first layer of checks, not a replacement for QA or human review.

## Install

1. Clone it into your skills directory, for every project:

       git clone https://github.com/miit-daga/verify-in-browser ~/.claude/skills/verify-in-browser

   or into `.claude/skills/verify-in-browser/` inside one repo to share it with that repo's team.
2. Install the one dependency (`playwright-core`, about 14 MB, no browser download):

       npm install --prefix ~/.claude/skills/verify-in-browser/scripts

3. Have Google Chrome installed (Edge also works). Node 18 or newer.

To update later: `git -C ~/.claude/skills/verify-in-browser pull`.

It then runs on its own after UI changes, or on request ("check it in the browser", `/verify-in-browser`).

## Try it by hand

    V=~/.claude/skills/verify-in-browser/scripts/verify.mjs
    node $V check http://localhost:3000/ --viewport both
    node $V flow ~/.claude/skills/verify-in-browser/examples/add-item.flow.json

`node $V --help` lists every option. Exit code 0 means PASS and 1 means issues were found. The other codes are
explained in `SKILL.md`.

## Safety defaults

- Only URLs on this machine are allowed unless `--allow-remote` is given (for staging or test environments).
- POST, PUT, PATCH and DELETE requests to any remote host are blocked unless `--allow-writes` is given. This applies
  even with `--allow-remote`.
- Every run uses a fresh, empty browser profile. For pages behind a sign-in that a person must do by hand, see
  `SKILL.md`, section 10 (`--cdp`).
- Secrets go in flows as `"$env:NAME"` and are masked in the output and the report.
- Screenshots and reports go to a temp folder, not the repo.
