# Changelog

## 1.3.0

### Highlights

- **Follow references where they are written.** A hook can return `follow: { parent, key, path }` to visit the target of a `$ref` (or any other node) right after the current node, at its written path, with its own state and rules. With `memo`, each target is followed once per crawl for each memo value, so cyclic references end; `onFollowSkip` reports the repeats. On a 5.5 MB OpenAPI document, following each of its 2 400 `$ref` targets once takes about 20% longer than a nested `syncCrawl` per target from the hook (which gives paths relative to the target), and 31% less time with `reuseContext`.
- **Reused contexts.** With `{ reuseContext: true }`, `syncCrawl` hands every node the same context object and allocates nothing per visited node. On the same document a crawl whose hook reads the value and the key takes 39% less time than with the default contexts, and 47% less when the hook returns a new state for every container. Hooks must not keep the context; see "Reused contexts" in the README.
- **Custom rule resolution.** `resolveRules: (rules, key, value) => childRules` replaces the path keys, so rules can be any object, such as a typed rule tree, and nothing is merged; the rules then have the resolver's type in hooks and follows, without casts. On the same document a typed OpenAPI rule tree resolved this way takes 16% less time than the same tree as path-key rules in 1.2.0, and 52% less with `reuseContext`.
- **Skip what the rules do not cover.** With `{ prune: true }`, a child that gets no rules below a node with rules is not visited at all, with its subtree: no context, no hook call. On the same document the typed OpenAPI rule tree makes 30% fewer hook calls and takes 5% less time with `prune` (6% less with `reuseContext`); the gain grows with the share of the document the rules do not cover.
- **Choose the children of a node** with `keys`, and get notified of cycles with `onCycle`.

### New

- `follow` in a hook response (`syncCrawl` and `crawl`): `{ parent, key, path, state?, rules?, memo? }`, the node `parent[key]` to visit next at `path`, which ends with `key`. The current node's exit hooks run after the target's subtree; with `done: true` the target replaces the node's children. A follow without a parent object, or whose path does not end with its key, throws a `TypeError`; `syncClone`, `clone` and `transform` throw a `TypeError` for any `follow`. `path` may be a read-only array; the crawler reads it while the target and its subtree are visited, so don't change it until then.
- `onFollowSkip(follow)` parameter of `syncCrawl` and `crawl`: called instead of visiting a target whose (target, `memo`) pair was already followed in this crawl.
- `keys` in a hook response: the children of the current node to visit, in this order, instead of all of them (`{ keys: ["components", "paths"] }`). A listed key the node does not have is visited with the value `undefined`. `syncClone` and `clone` copy only the listed children, `transform` visits and changes only them.
- `resolveRules` parameter of `syncCrawl` and `crawl`: called for every child of a node that has rules, with the node's rules, the child's key and its value, and returns the child's rules. Path keys are not interpreted and an array of rule sets is passed as given. The rules have the resolver's type: with `resolveRules: RulesResolver<Kind>`, the root `rules`, `ctx.rules`, the `rules` a hook returns and `follow.rules` are typed `Kind`.
- `prune` parameter of `syncCrawl` and `crawl`: below a node that has rules, a child whose rules resolve to `undefined` (no path key matches it, a function rule returns `undefined`, or `resolveRules` returns `undefined`) is skipped with its subtree. The root, the children of nodes without rules and follow targets are visited as without the option.
- `reuseContext` parameter of `syncCrawl` and `crawl`: one context object for every node; paths are lazy as with `lazyPath`, and `path`, `parent` and `depth` are not own properties of the context (spreading it leaves them out). A hook or an exit hook must copy what it needs from the context while the hook runs; values read from it, `ctx.path` included, are safe to keep. `crawl` accepts the option and gives every node its own context.
- `onCycle(ctx)` parameter of `syncCrawl` and `crawl`: with `{ circular: true }`, called for every node whose children the cycle guard skipped, after the node's hooks and before its exit hooks.
- `ctx.depth`: the path length of the node (0 for the root), without building the path, with `lazyPath` and `reuseContext`.
- Types: `TraverseParams` (the parameters of `syncCrawl` and `crawl`, a superset of `CrawlParams`), `CrawlFollow` and `RulesResolver<X>` (a resolver over rules of type `X`). `CrawlContext`, `CrawlHookResponse`, `CrawlHook`, `SyncCrawlHook`, `TraverseParams` and `CrawlFollow` take an optional third type parameter, the rules type of a `resolveRules` crawl (default: path-key rule sets, as before).

### Compatibility

- Every addition is opt-in: crawls, clones and transforms that use none of them behave as in 1.2.0. On the 5.5 MB OpenAPI document they are as fast as in 1.2.0 (from 1% faster to 5% slower across json-crawl's benchmark cases, within run-to-run noise).
- Types: without `resolveRules`, `syncCrawl` and `crawl` infer their type parameters from the rules and the hooks as in 1.2.0, and code written for 1.2.0 compiles unchanged.
- A hook that returns an object with a `keys` or `follow` property (for example its own state object returned as the response) now has it read as the new fields; rename such properties.

## 1.2.0

### Highlights

- **Lazy paths.** With `{ lazyPath: true }` each node's `ctx.path` is built only when a hook reads it. On a 5.5 MB OpenAPI document a crawl that reads no path is about 10% faster, and a chain of 5 000 nested objects is walked 5× faster; when 3% of the nodes read their path the speed is about the same as with the default paths, and when every node reads it the default is about 25% faster.

### New

- `lazyPath` option for `syncCrawl`, `crawl`, `syncClone`, `clone` and `transform`: `ctx.path` is built on its first read, and every read on one context returns the same array. Hooks and rule functions read it as usual; to benefit, read it where it is needed rather than destructuring `({ path })` at every node. In this mode `path` is not an own property of the context, so spreading a context leaves it out.

### Performance

- The gain of lazy paths needs a process whose crawls use them: V8 optimizes the crawl loop for the contexts it has seen, and crawling with the default paths in the same process costs the lazy crawls most of their advantage.
- Crawls with the default paths are as fast as in 1.1.0.

## 1.1.0

### Highlights

- **`ctx.parent`.** Every hook receives the object or array the current node was read from (`undefined` for the root), so code that needs the parent no longer has to pass it down as state: on a 5.5 MB OpenAPI document that is 27% faster than the state-based way 1.0.0 required.
- **Hooks that return something are cheaper.** On the same document compared with 1.0.0: a hook that returns an exit hook for every node 31% faster, a new state and an exit hook for every container 26%, a new state for every container 15%, `transform` with a synchronous hook 7%, async `crawl` with synchronous hooks 5%, a crawl with an OpenAPI rule tree 6%.
- **Merged rule sets resolve as fast as one set.** `rules: [a, b]` (or `mergeRules`) where both sets have rule objects under the same path key, such as two `/**` rules, is 4.3× faster than in 1.0.0 and as fast as a single set with the same rules.

### New

- `parent` in the hook context: the object or array the node's value was read from, the replacement when an earlier hook replaced the parent's value, and `undefined` for the root. In `syncClone` and `clone` it is the source container, in `transform` the container being changed.

### Performance

- A crawl whose hook returns nothing is up to 3% slower than in 1.0.0: every context carries the new `parent` field.
- The rules that nodes receive from merged rule objects may now be the same object for several nodes, as rules under a `/**` rule already were; as before, treat rule objects returned to hooks as read-only.

## 1.0.0

### Highlights

- **Prefix rules.** A rule key ending in `*` matches every key that starts with the text before it: `"/x-*": extensionRule`, `"/x-internal-*": privateRule` (the longest prefix wins). Order of precedence: exact key > longest prefix > `/*` > `/**`.
- **Much faster.** On a 5.5 MB OpenAPI document compared with 0.5.3: `syncCrawl` and async `crawl` 7× faster, `syncClone` 5×, cloning with a hook 4×, crawls with rules 3×, crawls with prefix rules 5×; `equal` is 5× faster even though it now also handles cycles and shared objects. `equal` on a 100 000-element array takes 0.5 ms instead of 22 s.
- **Very deep documents.** Crawling, cloning and transforming work on documents nested 100 000 levels deep and take time linear in the document size, as long as hooks do not read `path` at every node (a path is built only when it is read).
- **`transform` works as documented.** Replacements and removals are written into the document at every depth (previously only the root could change), and nodes are removed with the new `REMOVE` value.
- **`equal` is correct and fast.** Fixed wrong results for objects compared with arrays and for type mismatches, `null` no longer throws, cyclic documents and shared objects are compared in linear time, and large arrays are compared in linear time.

### Breaking changes

- The package is ESM-first with a CommonJS build: `import` resolves to `dist/index.mjs`, `require` to `dist/index.cjs`, each with its own type declarations. The UMD build is gone (the browser build `dist/index.iife.js`, global `JsonCrawl`, stays), and files inside `dist/` can no longer be imported directly.
- `transform`: return `{ value: REMOVE }` to delete a node. `{ value: undefined }` now sets the value to `undefined` and keeps the key.
- Array holes are skipped by the crawl, kept by `clone` (the array length is preserved), and `equal` treats a hole and an explicit `undefined` as different.
- `equal`: `NaN` equals `NaN`, `0` equals `-0`, and prototypes are not compared.
- `syncCrawl` and `syncClone` throw a `TypeError` when a hook returns a promise, instead of silently ignoring its response.
- A `/**` rule given as a function that returns `undefined` for a node no longer stops `/**` from applying to that node's children.
- Hook responses only use the documented fields (`value`, `state`, `rules`, `exitHook`, `done`, `terminate`); other fields are ignored.
- Types: `CrawlContext.key` is `string | number | undefined` (it is `undefined` for the root), function rules may return `undefined`, and `mergeRules` takes a single type parameter, `mergeRules<R>(rules)`.

### New

- Prefix rules (`"/<prefix>*"`) and `matchPrefixRule(rules, key)`.
- `circular` option. `syncCrawl`, `crawl` and `transform` accept `{ circular: true }` to stop at cycles (a node whose value is one of its ancestors is visited, but its children are not). `syncClone` and `clone` accept `{ circular: false }` to skip reference tracking for tree-shaped input, which is about 45% faster on large documents.
- `REMOVE` and `JSON_ROOT_KEY` exports; `"/**"` is part of the `CrawlRules` type.
- Function rules can return `undefined` to mean "no rule for this node".

### Fixes

- `clone`, `syncClone` and `transform` copy an own `__proto__` key as a plain property instead of changing the prototype of the copy.
- Removing array elements in `transform` no longer skips the next element.
- `mergeRules` with function rules that return `undefined` no longer throws.
- `transform` returns the input document when no hook changed anything.

### Requirements

Node.js 18 or any ES2022 runtime.
