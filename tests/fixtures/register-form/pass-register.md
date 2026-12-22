# Cache review

The open questions of the cache, and what closed them. A row opens a
target as `open (before v3.1.0)`, which this line quotes in a code span.

- Each row has a key, a problem and a status.
- A closed row cites what closed it: see [the notes](notes.md).

1. Read the table below.

<!-- @spec-edge kind="delegates-to" to="ADR-0011#scope" -->

## Rows

| Key | Problem | Status |
| :--- | :--- | :--- |
| <a id="cache-limit"></a>`cache-limit` | The cache grows *without* a bound. | open (before v3.1.0) |
| `cache-key` | Two entries share a key, \| escaped. | done: fixed in [the change](changes.md) |
| K-3 | A _plain_ key, and ~~struck~~ text. | decided |

```text
| not | a | table, as no delimiter row follows |
```

## Closed
| ID | Decision | Status |
|---|---|---|
| D-1 | Keep the cache small. | done (before v3.1.0) |
| D-2 | Read `a\|b` in a code span. | done; see `x` |
