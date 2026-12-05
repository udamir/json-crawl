# json-crawl
<img alt="npm" src="https://img.shields.io/npm/v/json-crawl"> <img alt="npm" src="https://img.shields.io/npm/dm/json-crawl?label=npm"> <img alt="npm type definitions" src="https://img.shields.io/npm/types/json-crawl"> <img alt="GitHub" src="https://img.shields.io/github/license/udamir/json-crawl">

Walk, clone, transform and compare JSON documents with hooks. Zero dependencies, sync and async, fully typed.

- **Crawl** every node of a document with `syncCrawl` / `crawl`, with access to the value, key, path, a state that flows down the tree, and rules matched by path.
- **Clone** deeply with `syncClone` / `clone`, keeping cycles and shared references, and optionally rewriting values on the way.
- **Transform** a document in place with `transform`: replace or remove any node.
- **Compare** two documents with `equal`.
- **Rules**: attach your own metadata to paths (`/paths/*/get`, `/x-*`, `/**`) and get the matching rule for every node.
- **Follow references**: visit the target of a `$ref` where it is written, with its own state and rules, once per target if you want.
- Iterative, not recursive: documents nested 100 000 levels deep are fine.

## Installation

```sh
pnpm add json-crawl     # or: npm install json-crawl / yarn add json-crawl
```

The package ships ES modules, CommonJS and TypeScript declarations for both, plus a minified browser build (`dist/index.iife.js`, global `JsonCrawl`). It runs on Node.js 18+ and any ES2022 runtime.

## Quick start

```ts
import { syncCrawl } from "json-crawl"

const doc = { name: "Rex", tags: ["dog", "good"], owner: { name: "Ann" } }

const strings: string[] = []
syncCrawl(doc, ({ value, path }) => {
  if (typeof value === "string") { strings.push(path.join(".")) }
})
// strings: ["name", "tags.0", "tags.1", "owner.name"]
```

Nodes are visited depth-first, parents before children, object keys in insertion order. The root is visited too, with `key: undefined`, `path: []` and `parent: undefined`.

## API at a glance

| function | what it does |
|---|---|
| `syncCrawl(data, hooks, params?)` | visits every node, synchronously |
| `crawl(data, hooks, params?)` | same, hooks may be async; returns a `Promise<void>` |
| `syncClone(data, hooks?, params?)` | returns a deep copy |
| `clone(data, hooks?, params?)` | same, hooks may be async |
| `transform(data, hooks?, params?)` | changes `data` in place and returns it (async) |
| `equal(a, b)` | deep equality of two JSON values |
| `getNodeRules(rules, key, path, value)` | the rule of a child node, as the crawler resolves it |
| `mergeRules([rulesA, rulesB])` | combines rule sets |
| `REMOVE` | value that removes a node in `transform` |

`hooks` is a function or an array of functions. `params` is `{ state?, rules?, circular?, lazyPath? }`; see [Cycles](#cycles) for `circular` and [Lazy paths](#lazy-paths) for `lazyPath`. `syncCrawl` and `crawl` also take `resolveRules` ([Custom rule resolution](#custom-rule-resolution)), `prune` ([Skipping nodes without rules](#skipping-nodes-without-rules)), `reuseContext` ([Reused contexts](#reused-contexts)), `onCycle` ([Cycles](#cycles)) and `onFollowSkip` ([Following references](#following-references)).

## Hooks

A hook receives the context of the current node (`value`, `key`, `path`, `state`, `rules`, and `parent`, the object or array the node was read from) and may return a response:

```ts
syncCrawl(doc, ({ value, key, path, state, rules, parent }) => {
  return {
    value,       // replace the node's value for the rest of the crawl (and in clone/transform output)
    state,       // state for this node's children (siblings keep the parent's state)
    rules,       // rules to resolve this node's children with
    exitHook,    // () => void, called after all children of this node were visited
    done,        // true: skip this node's children (and the remaining hooks for this node)
    terminate,   // true: stop the whole crawl
    keys,        // the children to visit, in this order (see "Choosing children")
    follow,      // syncCrawl/crawl: a node to visit next where it is written (see "Following references")
  }
})
```

Every field is optional; returning nothing changes nothing. With several hooks, they run in array order and each one sees what the previous one returned.

**State flows down the tree.** Return a new state and only the node's children see it:

```ts
const depths: Record<string, number> = {}
syncCrawl(doc, ({ path, state }) => {
  depths[path.join(".") || "(root)"] = state.depth
  return { state: { depth: state.depth + 1 } }
}, { state: { depth: 0 } })
// depths: { "(root)": 0, name: 1, tags: 1, "tags.0": 2, "tags.1": 2, owner: 1, "owner.name": 2 }
```

**Skip a subtree, or stop early:**

```ts
syncCrawl(doc, ({ key }) => {
  if (key === "owner") { return { done: true } }        // owner.name is not visited
})

let found: unknown
syncCrawl(doc, ({ value }) => {
  if (value === "good") { found = value; return { terminate: true } }
})
```

**Run code after a node's children** (post-order), for example to count the leaves of every container:

```ts
const sizes: Record<string, number> = {}
syncCrawl(doc, ({ value, path, state }) => {
  if (typeof value !== "object" || value === null) { state.leaves++; return }
  const own = { leaves: 0 }
  return {
    state: own,
    exitHook: () => { sizes[path.join(".") || "(root)"] = own.leaves; state.leaves += own.leaves },
  }
}, { state: { leaves: 0 } })
// sizes: { tags: 2, owner: 1, "(root)": 4 }
```

**Async hooks** work with `crawl`, `clone` and `transform`. Hooks run one node at a time, in order:

```ts
import { crawl } from "json-crawl"

await crawl(doc, async ({ value, path }) => {
  if (typeof value === "string") { await checkSpelling(path, value) }
})
```

`syncCrawl` and `syncClone` throw a `TypeError` if a hook returns a promise.

**Choose the children** of a node, and their order, with `keys`. Each listed child's value is read as `value[key]` when it is visited; a key the node does not have is visited with the value `undefined`:

```ts
const api = { info: { title: "Pets" }, paths: { "/pets": {} }, components: { schemas: {} } }

syncCrawl(api, ({ path }) => {
  if (path.length === 0) { return { keys: ["components", "paths"] } }   // skip info, visit components first
})
```

In `syncClone` and `clone` only the listed children are copied (an array keeps its length, the other elements become holes); in `transform` only the listed children are visited and can change.

## Following references

A hook can ask the crawler to visit another node next, where that node is written, for example the target of a `$ref`. Return `follow: { parent, key, path }`: the crawler visits `parent[key]` right after the current node and before the current node's children, with `path` as its path (it ends with `key`) and the paths below it for its descendants. `state` and `rules` in the follow are the target's (default: the state the current node's children get, and no rules).

```ts
import { syncCrawl, type CrawlFollow } from "json-crawl"

const spec = {
  paths: { "/pets": { get: { schema: { $ref: "#/components/schemas/Pet" } } } },
  components: { schemas: { Pet: { type: "object", properties: { parent: { $ref: "#/components/schemas/Pet" } } } } },
}

// the target of a local JSON pointer, or undefined for an external or unresolved one
const target = (ref: string): CrawlFollow | undefined => {
  if (!ref.startsWith("#/")) { return }
  const path = ref.slice(2).split("/")
  let parent: any = spec
  for (const key of path.slice(0, -1)) { parent = parent?.[key] }
  return parent && typeof parent === "object" ? { parent, key: path[path.length - 1], path } : undefined
}

const visited: string[] = []
syncCrawl(spec.paths, ({ value, path, state }) => {
  visited.push(`${path.join("/")} (${state.from})`)
  const ref = (value as { $ref?: unknown } | null)?.$ref
  if (typeof ref === "string") {
    const follow = target(ref)
    if (follow) { return { follow: { ...follow, state: { from: path.join("/") }, memo: "schema" }, done: true } }
  }
}, { state: { from: "paths" } })
// visited: " (paths)", "/pets (paths)", "/pets/get (paths)", "/pets/get/schema (paths)", then the target at its
// written path with the follow's state: "components/schemas/Pet (/pets/get/schema)", "components/schemas/Pet/type
// (/pets/get/schema)", ".../properties (...)", ".../properties/parent (...)"; the second reference to Pet is not
// followed again (same target, same memo)
```

- **`memo`**: the pair (target, memo) is followed at most once per crawl, so cyclic references end. Memo values are compared with `===`: use one value per kind of visit (`"schema"`, `` `${kind}|${scope}` ``), and the same target is followed once for each. A repeated pair calls `onFollowSkip(follow)` (a crawl parameter) instead. Without `memo`, cyclic references end through your own bookkeeping in the hook, or through `circular: true`, which visits a target that is one of its own ancestors but not its children.
- The current node's exit hooks run after the target and its subtree. With `done: true` the current node's own children are skipped, so the target replaces them; without it, they are visited after the target.
- `parent` must be an object and `path` must end with `key` (as a string, like a JSON pointer segment, or as the key itself); otherwise the crawl throws a `TypeError`. The root has no parent, so it cannot be followed.
- `path` may be a read-only array (`readonly string[]`, a frozen array, a path you keep for every reference to the same target). The crawler does not copy it: it reads it while the target and its subtree are visited and copies its keys into the paths it hands out, so don't change the array until then.
- `follow` is for `syncCrawl` and `crawl`: `syncClone`, `clone` and `transform` write every node at its key and throw a `TypeError` for it.

## Clone

```ts
import { syncClone } from "json-crawl"

const copy = syncClone(doc)   // deep copy; cycles and shared references are kept as they are in the source
```

Hooks rewrite the copy while it is built; the source is never modified:

```ts
const user = { name: "Ann", password: "secret", tokens: ["a1", "b2"], meta: { internal: true } }

const safe = syncClone(user, ({ key, value }) => {
  if (key === "password") { return { value: "***" } }   // replace a value
  if (key === "meta") { return { done: true } }         // leave a node out of the copy
  if (typeof value === "string") { return { value: value.toUpperCase() } }
})
// safe: { name: "ANN", password: "***", tokens: ["A1", "B2"] }
```

`clone` is the same with async hooks. If you know the input is a tree, pass `{ circular: false }` to skip reference tracking; see [Cycles](#cycles).

## Transform

`transform` changes a document in place. Return `{ value }` to replace a node and `{ value: REMOVE }` to delete it; array elements are spliced out after the array is walked, so every element is visited once with its original index.

```ts
import { transform, REMOVE } from "json-crawl"

const config = { port: "8080", debug: true, users: [{ name: "a", token: "x" }, { name: "b", token: "y" }] }

await transform(config, ({ key, value }) => {
  if (key === "token") { return { value: REMOVE } }
  if (key === "port") { return { value: Number(value) } }
})
// config: { port: 8080, debug: true, users: [{ name: "a" }, { name: "b" }] }
```

`transform` returns the document (or the new root value if the hook replaced the root). For documents that may contain cycles, pass `{ circular: true }`; see [Cycles](#cycles).

## Equal

```ts
import { equal } from "json-crawl"

equal({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })   // true
equal({ a: [1, 2] }, { a: [2, 1] })                 // false
equal([], {})                                       // false
equal(NaN, NaN)                                     // true
```

`equal` compares JSON values: primitives by value (`NaN` equals `NaN`, `0` equals `-0`), arrays by index, objects by their own enumerable keys. Cyclic documents and objects shared between several places are compared by structure, with no option needed, and each pair of objects is compared once, so documents with shared objects (for example dereferenced OpenAPI specs) stay linear. Prototypes are not compared, so class instances, `Date`, `Map` or `Set` are not meaningfully compared; use a general-purpose library for those.

## Rules

Rules attach your own data to the nodes of a document, by path. A rule set is an object whose `/`-prefixed keys match child keys:

| key | matches |
|---|---|
| `"/name"` | the child key `name` |
| `"/x-*"` | every child key that starts with `x-` |
| `"/*"` | any child key |
| `"/**"` | any key at any depth below |

Any other field of a rule set is yours. The crawler gives every hook the rule set of the current node as `rules`:

```ts
import { syncCrawl, type CrawlRules } from "json-crawl"

type Rule = { kind?: string }

const schemaRules: CrawlRules<Rule> = {
  kind: "schema",
  "/properties": { "/*": () => schemaRules },   // a function rule is resolved lazily, so rules can be recursive
  "/items": () => schemaRules,
}

const openApiRules: CrawlRules<Rule> = {
  "/paths": {
    "/*": {                                      // any path
      "/*": { kind: "operation" },               // any method
    },
  },
  "/components": { "/schemas": { "/*": schemaRules } },
  "/x-*": { kind: "extension" },
}

const openApiDoc = {
  paths: { "/pets": { get: { summary: "List pets" } } },
  components: { schemas: { Pet: { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } } } },
  "x-generated": true,
}

syncCrawl(openApiDoc, ({ path, rules }) => {
  if (rules?.kind) { console.log(path, rules.kind) }
}, { rules: openApiRules })
// ["paths", "/pets", "get"] operation
// ["components", "schemas", "Pet"] schema
// ["components", "schemas", "Pet", "properties", "tags"] schema
// ["components", "schemas", "Pet", "properties", "tags", "items"] schema
// ["x-generated"] extension
```

How a child's rule is found: the exact key wins over the longest matching prefix, which wins over `/*`, which wins over `/**`. They are merged, so a `/*` rule supplies defaults for every key and an exact rule overrides some of its fields. A node no rule matches gets `rules: undefined`. `/**` keeps applying all the way down, which makes it the place for rules that should match at every depth:

```ts
const rules: CrawlRules<Rule> = {
  "/**": { "/x-*": { kind: "extension" } },     // x- keys at any depth
}
```

A rule can also be a function `({ key, path, value }) => rules | undefined`, called when a node is reached; return `undefined` for "no rule here".

Prefix rules (`"/<prefix>*"`) match string keys only, never array indexes, and are case-sensitive. Only a trailing `*` is special: `"/a*b*"` matches keys starting with `a*b`, and `"/*-id"` is the exact key `*-id`.

**Combining rule sets.** Spread a rule set to add or override single keys, or merge whole sets with `mergeRules`; keys present in several sets are merged when a node needs them, and a conflicting non-path field throws:

```ts
import { mergeRules } from "json-crawl"

const custom = { ...openApiRules, "/x-internal-*": { kind: "private" } }   // x-internal-* now wins over x-*
const merged = mergeRules([openApiRules, { "/paths": { "/*": { "/*": { "/deprecated": { kind: "flag" } } } } }])
```

`getNodeRules(rules, key, path, value)` returns the rule set of a child exactly as the crawler resolves it, for code that walks documents on its own.

## Custom rule resolution

With `resolveRules`, `syncCrawl` and `crawl` leave rule resolution to you: the function is called for every child of a node that has rules, with the node's rules, the child's key and its value, and returns the child's rules (or `undefined`). The crawler does not interpret path keys then: rules can be any object, such as a typed tree, a state machine or a schema, and nothing is merged. A typed tree where an exact child wins over a default and the default skips `x-` keys:

```ts
import { syncCrawl, type RulesResolver } from "json-crawl"

type Kind = { kind?: string, children?: Map<string, Kind>, any?: Kind }

const schema: Kind = { kind: "schema", children: new Map() }
schema.children!.set("properties", { any: schema }).set("items", schema)
const tree: Kind = { children: new Map([["components", { children: new Map([["schemas", { any: schema }]]) }]]) }

const resolveRules: RulesResolver<Kind> = (rules, key) => {
  if (typeof key === "string" && rules.children?.has(key)) { return rules.children.get(key) }
  if (typeof key === "string" && key.startsWith("x-")) { return undefined }
  return rules.any
}

syncCrawl(openApiDoc, ({ path, rules }) => {
  if (rules?.kind === "schema") { console.log(path.join("/")) }   // rules: Kind | undefined
}, { rules: tree, resolveRules, prune: true })
```

- The rules have the resolver's type: `RulesResolver<Kind>` makes `rules`, `ctx.rules`, the `rules` a hook returns and `follow.rules` a `Kind`, without casts. Name the type in hook or parameter types with the third type parameter: `CrawlContext<State, {}, Kind>`, `TraverseParams<State, {}, Kind>`, `CrawlFollow<State, {}, Kind>`.
- The resolver is not called below a node whose rules are `undefined`; a hook can return `{ rules }` to start or change rules for a node's children, as with path keys.
- `rules` is passed as given: an array of rule sets is not merged.
- With `prune: true`, children the resolver gives no rules are not visited at all (see below); without it they are visited with `rules: undefined`.

## Skipping nodes without rules

With `prune: true`, `syncCrawl` and `crawl` skip every child that gets no rules below a node that has rules: no path key matches it, a function rule returns `undefined` for it, or `resolveRules` returns `undefined`. The child and its whole subtree are not visited, so they cost no context and no hook call. A crawl whose rules describe a small part of a document (the schemas of an API description, the operations of its paths) then pays only for that part:

```ts
const refs: string[] = []
syncCrawl(openApiDoc, ({ value, path }) => {
  if (typeof value === "object" && value !== null && "$ref" in value) { refs.push(path.join("/")) }
}, { rules: { "/paths": { "/**": {} } }, prune: true })
// only paths and everything below it are visited: "/**" gives every node under paths a rule set
```

- Only children of a node that has rules are skipped. The root is always visited, and below a node whose rules are `undefined` (for example because a hook returned `{ rules: undefined }`) every child is visited as without the option.
- A `/**` rule gives every node below it a rule set, so nothing below it is skipped.
- A `follow` with `rules` gives the target its rules, so the target is visited; a `follow` without `rules` visits the target and its subtree as without the option.
- Without `prune`, the same nodes are visited with `rules: undefined`, and a hook can skip their subtrees by returning `{ done: true }`; `prune` saves the hook call and the context as well.
- On the 5.5 MB OpenAPI document of the benchmark, a typed OpenAPI rule tree (paths, operations, parameters, responses and schemas, resolved with `resolveRules`) makes 30% fewer hook calls with `prune` and takes 5% less time (6% less with `reuseContext`). A crawl without `prune` costs the same as before the option existed.

## Lazy paths

Every context carries `path`, a fresh array built for every node. Hooks that read the path at few nodes or none can skip that work with `lazyPath: true`: `ctx.path` is then built on its first read, so nodes whose hooks never read it cost nothing for their path.

```ts
import { syncCrawl } from "json-crawl"

const refs: string[] = []
syncCrawl(doc, (ctx) => {
  if (typeof ctx.value === "object" && ctx.value !== null && "$ref" in ctx.value) {
    refs.push(ctx.path.join("/"))   // the path is built only for these nodes
  }
}, { lazyPath: true })
```

- Read `ctx.path` where you need it. Destructuring it (`({ value, path }) => …`) reads it, and so builds it, at every node, which gives the time back.
- Every read on one context returns the same array (also from an exit hook); like the default path, never change it.
- `path` is not an own property of a lazy context: spreading a context (`{ ...ctx }`) or listing its keys leaves it out. Assigning `ctx.path` makes it a plain property of that context.
- `syncCrawl`, `crawl`, `syncClone`, `clone` and `transform` accept the option; hooks and rule functions read `path` as usual.
- On a 5.5 MB OpenAPI document a crawl that reads no path is up to 10% faster with lazy paths (about as fast on an Apple M5 Pro, 10% faster on an Intel i9), and about as fast as the default when 3% of the nodes read their path; a chain of 5 000 nested objects is walked 4–5× faster. When hooks read the path at every node, the default is faster (about 20%).
- The gain needs a process whose crawls use lazy paths: V8 optimizes the crawl loop for the contexts it has seen, and crawling with the default paths in the same process costs the lazy crawls most of their advantage.

## Reused contexts

With `reuseContext: true`, `syncCrawl` hands every node the same context object, updated in place, and runs a loop that allocates nothing per visited node: no context, and no path or frame per container. On a 5.5 MB OpenAPI document a crawl whose hook reads the value and the key takes 39% less time than with the default contexts (5.2 instead of 8.5 ms), and 47% less when the hook also returns a new state for every container.

The contract: **a hook must not keep the context, or read it after it returns.** An exit hook or a callback that runs later sees whatever node the context is at by then, so it must copy what it needs while the hook runs. What a hook reads from the context is safe to keep, `ctx.path` included:

```ts
const sizes: Record<string, number> = {}
syncCrawl(doc, (ctx) => {
  if (typeof ctx.value !== "object" || ctx.value === null) { return }
  const path = ctx.path.join(".")              // copied now; ctx.path in the exit hook would be a later node's
  const value = ctx.value as object
  return { exitHook: () => { sizes[path] = Object.keys(value).length } }
}, { reuseContext: true })
```

- Paths are lazy, as with `lazyPath: true`: `ctx.path` is built on its first read at each node, and every read at that node returns the same array.
- `path`, `parent` and `depth` are accessors on the context's prototype, so spreading a context (`{ ...ctx }`) leaves them out; copy the fields you need instead.
- Assigning `ctx.state` or `ctx.rules` in a hook changes what the node's children get, as with the default contexts.
- A crawl started inside a hook gets its own context.
- `crawl` (async) accepts the option and gives every node its own lazy context, which meets the same contract, so a hook written for `reuseContext` works with both.
- Like lazy paths, the gain needs a process whose crawls mostly use one mode: V8 optimizes each loop for the hooks it has seen, and very different hooks crawling with `reuseContext` in one process make all of them slower.

**`ctx.depth`**, the path length (0 for the root), is available with `reuseContext` and `lazyPath` without building the path, for example to keep a stack of ancestors without exit hooks (`stack.length = ctx.depth; stack.push(ctx.value)`). With the default contexts it is `undefined`; use `ctx.path.length` there.

## Cycles

JSON parsed from text never has cycles, but objects built in code can. Each function handles them as follows:

| function | default | option |
|---|---|---|
| `syncClone` / `clone` | cycles and shared references are kept: an object reached twice is copied once | `{ circular: false }`: treat the input as a tree; about 45% faster on large documents, every reference is copied separately, and a cyclic input never finishes |
| `equal` | cycles are compared by structure | none needed |
| `syncCrawl` / `crawl` / `transform` | references are followed, so a cyclic input never finishes | `{ circular: true }`: a node whose value is one of its own ancestors is visited, but its children are not (as if a hook returned `done`) |

```ts
const node: any = { name: "root", children: [] }
node.children.push({ name: "child", parent: node })

const names: string[] = []
syncCrawl(node, ({ key, value }) => {
  if (key === "name") { names.push(value as string) }
}, { circular: true })
// names: ["root", "child"]; the crawl stops at child.parent instead of looping

const copy: any = syncClone(node)     // copy.children[0].parent === copy
```

With `circular: true` the crawl only cuts real cycles. An object shared by two branches of the tree is still visited in both.

To learn where the guard cut, pass `onCycle` to `syncCrawl` or `crawl`: it is called with the context of every node whose children were skipped because its value is one of its own ancestors, after the node's hooks and before its exit hooks.

```ts
const cuts: string[] = []
syncCrawl(node, () => {}, { circular: true, onCycle: (ctx) => { cuts.push(ctx.path.join(".")) } })
// cuts: ["children.0.parent"]
```

## Good to know

- Only own enumerable string keys are visited (no symbols, no inherited or non-enumerable properties). Array holes are skipped; `clone` keeps them and `equal` tells a hole from an explicit `undefined`.
- `path` is a fresh array for every node and is never changed afterwards, so it is safe to keep. For nodes deeper than 128 levels it is built only when a hook reads it, which keeps very deep documents fast. With [lazy paths](#lazy-paths) no path is built unless a hook asks for it.
- Clone and transform hooks get two extra state fields, `state.root` and `state.node` (the output being built). If such a hook returns its own state, keep them: `{ state: { ...state, mine: 1 } }`.
- Rule objects returned to hooks may be shared between nodes; treat them as read-only. Don't change a rule set after it has been used either: json-crawl caches what it learns about each rule set object.

## Performance

json-crawl is written for large documents such as multi-megabyte OpenAPI specs. Minimum time in ms on a 5.5 MB OpenAPI document (317 649 nodes), Node 26 on an Apple M5 Pro, lower is better. Handling cyclic input means tracking every visited object, so libraries are only compared with libraries that handle cycles the same way: json-crawl's default (or `circular: true` for walking) against cycle-safe libraries, and its tree modes against libraries that only accept trees.

**Libraries that handle cycles**

| task | json-crawl 1.3.0 | json-crawl 0.5.3 | alternatives |
|---|---|---|---|
| walk every node (`circular: true`) | 14 | (no cycle guard) | object-traversal 24, traverse 61 |
| deep clone | 30 | 123 | rfdc with `circles` 18, lodash.clonedeep 43, structuredClone 46 |
| clone and double every number | 38 | 134 | rfdc with `circles` + traverse 88 |
| deep equality | 23 | (no cycle support) | util.isDeepStrictEqual 23, lodash.isequal 39, fast-equals `circularDeepEqual` 40 |

**Tree input only (no cycle support)**

| task | json-crawl 1.3.0 | json-crawl 0.5.3 | alternatives |
|---|---|---|---|
| walk every node | 9.3 | 59 | tree-crawl 9.8 (no keys or paths), json-schema-traverse 11 (sub-schemas only), object-traversal 24, deep-for-each 24 |
| walk every node, async | 11 | 80 | (none offer it) |
| deep clone (`circular: false`) | 13 | (no tree mode) | klona/json 13, klona 16, rfdc 17, JSON round trip 21 |
| clone and double every number (`circular: false`) | 23 | (no tree mode) | JSON.parse reviver 50, rfdc + traverse 85, traverse map 190 |
| crawl with an OpenAPI rule tree | 26 | 79 | (json-crawl only) |
| crawl with an `x-*` prefix rule at every depth | 12 | 63 | (json-crawl only) |

**Lazy paths and reused contexts, json-crawl 1.3.0**

| task | default | `lazyPath: true` | `reuseContext: true` |
|---|---|---|---|
| walk, no path read | 8.4 | 8.3 | 5.1 |
| walk, a new state returned for every container | 9.5 | 8.7 | 5.0 |
| walk, the path of `$ref` nodes read (3% of the nodes) | 8.7 | 8.7 | |
| walk, the path of every node read | 8.2 | 10.0 | |
| walk a chain of 5 000 nested objects, no path read | 1.2 | 0.3 | 0.2 |

**Crawl options, against the way json-crawl 1.2.0 does the same work**

| task | json-crawl 1.2.0 | json-crawl 1.3.0 | json-crawl 1.3.0, `reuseContext: true` |
|---|---|---|---|
| follow each `$ref` target once (2 400 targets) | 12.1 (a nested `syncCrawl` per target) | 14.6 (`follow` with `memo`) | 8.3 |
| a typed OpenAPI rule tree | 15.0 (as path-key rules) | 12.4 (`resolveRules`) | 7.2 |

- Version 1.x is 3–8× faster than 0.5.3 in every comparable task.
- Walking is the fastest of all libraries measured, with or without cycle handling, even though every json-crawl hook gets the key, the path, the parent, a state and the matched rules.
- Among libraries that handle cycles, json-crawl is also the fastest at transforming while copying and, with util.isDeepStrictEqual, at comparing; rfdc with `circles` clones faster, but it tracks only the current branch, so a shared reference is copied twice.
- On tree input, cloning is as fast as klona/json; transforming while copying is twice as fast as the next option.
- `reuseContext` makes a crawl 39–47% faster on the OpenAPI document. `follow` costs about as much as nested crawls (20% more here, which buys written paths and one crawl for the whole document); with `reuseContext` it is 31% faster than the nested crawls of 1.2.0.
- Every benchmark cell runs in its own process, so no library benefits from or suffers for the ones measured before it.
- Nothing overflows the stack: on a chain of 5 000 nested objects, traverse, json-schema-traverse, klona, lodash.clonedeep, clone, structuredClone, fast-equals `circularDeepEqual`, lodash.isequal and util.isDeepStrictEqual throw `RangeError` (deep-equal fails with a `TypeError`); json-crawl handles it in every mode.

Full tables, more fixtures and the method: [bench/README.md](bench/README.md).

## Contributing

json-crawl has no runtime dependencies, and it should stay that way. The toolchain is [Vite+](https://viteplus.dev) with TypeScript 7:

```sh
pnpm install
pnpm test            # vitest
pnpm run typecheck   # tsc
pnpm run lint        # oxlint
pnpm run build       # dist/ (ESM, CommonJS, IIFE and declarations)
```

Please add tests for your change.

## License

MIT
