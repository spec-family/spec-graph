# The strict form against GitHub's rendering

Each `pass-*.md` here is a register the strict form admits, and each
`fail-*.md` one it refuses (ADR-0036). Beside each fixture a recording can
show sits GitHub's rendering of it, the `.html` of the same name, which
`tests/register-form.test.ts` reads offline: a passing fixture's rows and
targets against spec-graph's reading, a failing one's difference against
the witness its refusal rests on.

A recording is made once, by hand, and checked in. To record one again,
send the fixture's text to GitHub's Markdown API in `gfm` mode, which needs
no token, and save the response body as the `.html`:

```sh
node -e "process.stdout.write(JSON.stringify({ text: require('node:fs').readFileSync(process.argv[1], 'utf8'), mode: 'gfm' }))" pass-register.md |
  curl -sS -X POST -H 'Accept: text/html' -H 'Content-Type: application/json' --data-binary @- https://api.github.com/markdown > pass-register.html
```

The API renders no front matter, and the file view draws `mermaid` and its
kin by script, so `fail-front-matter-header.md` and `fail-fence-word.md`
have no recording: their refusals rest on the form's fixed lists.
