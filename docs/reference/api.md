# Programmatic API

```ts
import { analyse, formatReport } from '@spec-family/spec-graph';

const result = await analyse({ root: process.cwd(), patterns: ['docs/**/*.md'] });
if (!result.ok) console.error(formatReport(result, { color: true }));
```

The filesystem is optional. Everything below the runner is a pure function of
text, so a monorepo tool or a language server can skip disk entirely:

```ts
import { analyseSources, query } from '@spec-family/spec-graph';

const { graph, diagnostics } = analyseSources([{ path: 'adr/0001.md', text: source }]);
const ghosts = query(graph, 'item[openness=open] -delegates-to-> document[phase=retired]');
```

A release's account of its registers
([ADR-0035](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0035-a-release-is-an-account-of-its-registers.md))
needs the walk for one of its parts. `analyse()`, given `registers`, returns
it as `account`, whose `unread` list names each register `registers.files`
matches that the run did not read. `analyseSources()` walks nothing, so its
`unread` list names only a register source it was given and made no
document of, as `@spec-ignore` in it has the run do, or found no register
table in. A pattern that matches no register is placed at `configFile`,
`.spec-graph.json` unless set: a caller that builds `registers` in code
names the file they came from.

Where `registers.form` is `"strict"`
([ADR-0036](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0036-a-register-can-be-held-to-a-form-github-renders-as-it-is-read.md)),
`account` also has `unformed`, the first line of each register outside the
form, and `analyseSources()` reads it from the source texts it was given,
as `analyse()` does from the files.

The graph, the scanner, the selector engine and every vocabulary table are
exported. Reporters, editor extensions and custom rules are all first-class.

The command line is `main`, which takes the line and the directory it was
typed in: `await main({ argv: ['check', '--root', 'docs'], cwd })` reads
`docs`, its configuration and any baseline beside it from `cwd`, and walks
up from `cwd` for a configuration where no `--root` is given. Left out,
`cwd` is the process's working directory, as for the `spec-graph` command;
a relative `cwd` is read from that directory.
