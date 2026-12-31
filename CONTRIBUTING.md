# Contributing to Legend List

Check the installed version of `@legendapp/list` in your lockfile. Start from the target branch before editing and select the same base when opening the PR.

| Target | Install | Branch and PR base | Web and native entrypoints |
| --- | --- | --- | --- |
| 3.x maintenance | `@legendapp/list@3` | [v3](https://github.com/LegendApp/legend-list/tree/v3) | [src/react.ts and src/react-native.ts](https://github.com/LegendApp/legend-list/tree/v3/src) |
| 4.x development | `@legendapp/list@next` | [main](https://github.com/LegendApp/legend-list/tree/main) | [src/react.ts and src/react-native.ts](https://github.com/LegendApp/legend-list/tree/main/src) |

The v4 list lives in [src](src). Start with [components](src/components) for rendering, [core](src/core) for layout and scrolling, [hooks](src/hooks) for React hooks and [platform](src/platform) for host behavior. The optional [masonry layout](src/masonry) ships separately. Tests follow the same folders in [__tests__](__tests__). Check [the build entrypoints](tsup.config.ts) for wrappers and integrations.

Reproduce the problem using `@legendapp/list/react` or `@legendapp/list/react-native`, or the affected integration. Include the exact package version, platform, steps and expected result. If both versions fail, share the reproduction and open a separate PR for each affected branch. If the target is unclear, start with an issue.

Run `bun install --frozen-lockfile`, `bun run tsc:src`, `bun run test --isolate` and `bun run build`. Include the regression test and any browser or device checks. For docs alone, verify the links and examples on the branch you changed.

Already started on the wrong branch? Check the commit list and changed files against the intended base. If unrelated changes appear, move only your own commits onto that branch before changing the PR base. Keep the original PR for review.
