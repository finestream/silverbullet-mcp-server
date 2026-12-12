# Facts

Measured behaviour of SilverBullet **2.12.1** that the [security model](../security.md) rests on, and in a section of its own on each page what is different in **3.0.0** (measured on 2026-11-25 on the Docker image, commit `0f9b90b`; the release checks in [`test/`](../../test/) assert both). These are observations, not decisions: each page says what was tested, how, and what the source says. Source references are `path:line` at tag `2.12.1` of [silverbulletmd/silverbullet](https://github.com/silverbulletmd/silverbullet), relative to its repository root.

| Page | Question |
|---|---|
| [execution-model.md](execution-model.md) | Which blocks execute, where expressions are evaluated, what runs outside `.md`, how external edits arrive, what the index exposes, what restricts code to a place |
| [index-transform.md](index-transform.md) | The index-time transform: who reads `space-lua` objects, whether `CONFIG`'s own objects can be dropped, survival across reloads, timing hazards, why the `return {}` variant is defective |
| [write-filter.md](write-filter.md) | Reusing SilverBullet's Lua parser for the write filter: what can be imported, the rules, the test matrix, the cost |
| [evaluation.md](evaluation.md) | Where SilverBullet 3.0.0 and 3.0.1 evaluate `${…}`, case by case, in the render and the editor, with the filter's verdict; pages built to slip past the filter; its cost on the expensive shapes; what was not measured (measured on 2026-12-12) |

Tests ran on a local 2.12.1 instance (native server binary on Apple silicon, Chromium for the Runtime API, Node 26). Test labels (`A1`, `B`, `P3-c`, …) refer to those runs; the scripts were throw-away, but the queries and scripts that matter are quoted, and the release checks in [`test/`](../../test/) assert the same facts on every release.
