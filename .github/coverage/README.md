# Voltbench authored coverage

From the repository root:

```sh
npm --prefix .github/coverage ci --ignore-scripts --no-audit --no-fund
npm exec --prefix .github/coverage -- playwright install chromium --only-shell
node .github/coverage/report.cjs
```

This counts the authored TypeScript editor, circuit engine, presets, simulation
worker, and local preview server. The test suite exercises a real browser and
worker, including cancellation, worker failure and timeout recovery, autosave,
downloads, and invalid inputs. Set `VOLTBENCH_CHROMIUM` to an installed Chromium
executable for a local-only run, or set `VOLTBENCH_COVERAGE_DETAILS` to a writable
file path to retain the detailed counters. CI uses the pinned browser.

## Remaining defensive branches

The report leaves these branches in the authored denominator:

- The final server containment check repeats the prior rejection of dot-leading
  path segments, alternate separators and null characters.
- Every SVG draw call supplies attributes. The circuit solver rejects non-finite
  results and always emits at least one voltage series for a valid circuit, so
  the editor's defensive missing series/unit and non-finite label fallbacks are
  not used in normal rendering.
- Worker replacement cancels the outstanding promise and terminates its worker.
  The editor tests cancellation and ignored stale failures; successful results
  from a superseded worker and double-completion guards stay defensive.
- There is no clean state without a result during normal drawing: startup,
  editing and simulation errors mark the state dirty before drawing a placeholder.
  Export is disabled until a result exists, and the former results are cleared on edit.
- A validated netlist always has a title and at least one known analysis,
  because the parser supplies defaults. The extra fallback filename and
  analysis choices therefore do not run through the editor.
