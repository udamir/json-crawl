# json-crawl benchmark

json-crawl 1.3.0 compared with the last 0.x release (json-crawl 0.5.3) and with popular npm libraries that cover one of its features: traversal, deep clone, deep equality and transformation, and with the last release (json-crawl 1.2.0) on async traversal, rules and common hook patterns. Everything below is produced by the scripts in this directory.

## Run it

```sh
pnpm install
pnpm run all        # builds the library (pnpm build in the repository root), generates the fixtures, runs every case and rewrites this file
```

## Environment

| item | value |
|---|---|
| Node | v26.13.1 |
| CPU | Apple M5 Pro, 15 logical cores, 24 GB RAM |
| OS | Darwin 25.3.0 (darwin arm64) |
| Date | 2026-12-04T23:43:48.500Z |

| library | version |
|---|---|
| json-crawl 1.3.0 | this repository, `dist/index.cjs` built by `vp pack` |
| json-crawl 1.2.0 | npm release |
| json-crawl 0.5.3 | npm release |
| traverse | 0.6.14 |
| object-traversal | 1.0.1 |
| deep-for-each | 3.0.0 |
| tree-crawl | 1.2.2 |
| json-schema-traverse | 1.0.0 |
| rfdc | 1.4.1 |
| klona | 2.0.6 |
| lodash.clonedeep | 4.5.0 |
| clone | 2.1.2 |
| fast-equals | 6.2.2 |
| lodash.isequal | 4.5.0 |
| deep-equal | 2.2.3 |

## Method

Fixtures are generated deterministically by `fixtures/generate.mjs`: `wide-10k` is a flat object of 10 000 primitives, `deep-5k` a chain of 5 000 nested objects (`{ level, name, child }`), `array-100k` a flat array of 100 000 primitives, and `openapi` the Swagger petstore replicated into a 5.5 MB OpenAPI document with `$ref`s and `x-` extensions. Every cell (one library on one fixture) runs in its own fresh Node process that loads only that fixture, because cells measured in one process influence each other: one library building V8's enum caches for the document speeds up the next one, and a deep document measured earlier can slow down later crawls by 20% or more. Every cell is checked once for correctness (node counts for json-crawl, copies compared with the source, `true` for equal documents and `false` for documents that differ in their last leaf), then warmed up for 20 iterations and timed for 7 runs; tables show the median and the minimum. Cells marked † took more than 0.5 s per iteration and ran with a shortened warm-up. The traversal visitor reads only the value and the key, so the times are the cost of the walk itself. Reading the path is not benchmarked: libraries represent it differently (json-crawl and traverse hand out arrays of keys, object-traversal and deep-for-each strings), and a string path looks almost free in a benchmark only because V8 concatenates strings without copying and defers the copy to the first real use of the content, which a benchmark visitor does not reproduce. Libraries whose semantics differ from json-crawl's are footnoted.

Libraries that handle cyclic input and libraries that do not are compared in separate tables: handling cycles means tracking every visited object, which is work the others skip, so a cycle-safe library is only compared with other cycle-safe ones. A library "handles cycles" when, on a small cyclic document, its traversal terminates, its clone reproduces the cycle in the copy, or its equality returns `true` for two equal cyclic documents and `false` for different ones; the harness checks this for every library in a worker with a time and memory limit before timing anything, and stops if a declared group does not match. json-crawl appears in both groups where it has both modes: `syncCrawl` without and with `circular: true`, `syncClone` with its default reference tracking and with `circular: false`. Its `equal` always handles cycles, so equality has only the cycle-safe table; groups without a json-crawl 1.3.0 column are not reported.

## Results

### Traversal

**sync traversal, the visitor reads value and key, libraries that handle cycles**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 circular [1] | traverse [2] | object-traversal cycles [3] |
|---|---|---|---|
| wide-10k (10,001 nodes) | 0.6 / 0.4 | 2.1 / 2.0 | 0.5 / 0.5 |
| deep-5k (15,003 nodes) | 1.7 / 1.4 | — [4] | 0.5 / 0.5 |
| array-100k (100,001 nodes) | 1.3 / 1.2 | 17.3 / 17.0 | 4.4 / 3.5 |
| openapi (317,649 nodes) | 14.4 / 14.1 | 61.4 / 60.9 | 24.4 / 24.3 |

[1] json-crawl 1.3.0 circular: circular: true (a node whose value is an ancestor is visited, its children are not)  
[2] traverse: recursive; cycle detection always on  
[3] object-traversal cycles: cycleHandling: true  
[4] traverse on deep-5k: RangeError: Maximum call stack size exceeded

**sync traversal, the visitor reads value and key, libraries without cycle support (tree input only)**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 0.5.3 | object-traversal [1] | deep-for-each [2] | tree-crawl [3] | json-schema-traverse [4] |
|---|---|---|---|---|---|---|
| wide-10k (10,001 nodes) | 0.6 / 0.5 | 2.3 / 2.1 | 0.6 / 0.6 | 0.6 / 0.6 | 2.1 / 2.0 | 0.7 / 0.7 |
| deep-5k (15,003 nodes) | 1.3 / 1.2 | 75.1 / 70.5 | 0.5 / 0.4 | 0.8 / 0.8 | 0.3 / 0.3 | — [5] |
| array-100k (100,001 nodes) | 1.3 / 1.2 | 22.3 / 21.6 | 5.9 / 3.7 | 2.5 / 2.5 | 8.3 / 8.1 | 0.0 / 0.0 |
| openapi (317,649 nodes) | 9.5 / 9.3 | 59.8 / 59.1 | 24.2 / 23.9 | 24.3 / 24.2 | 10.0 / 9.8 | 11.2 / 10.7 |

[1] object-traversal: cycleHandling: false  
[2] deep-for-each: the root is not visited  
[3] tree-crawl: generic tree walker: no keys or paths  
[4] json-schema-traverse: visits sub-schema objects only, never primitives  
[5] json-schema-traverse on deep-5k: RangeError: Maximum call stack size exceeded

**async traversal (crawl), sync visitor**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 | json-crawl 0.5.3 |
|---|---|---|---|
| wide-10k (10,001 nodes) | 0.5 / 0.5 | 0.5 / 0.5 | 2.8 / 2.7 |
| openapi (317,649 nodes) | 11.0 / 10.5 | 10.5 / 10.5 | 79.7 / 79.5 |

### Clone

**deep clone, libraries that handle cycles**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 0.5.3 | rfdc circles [1] | lodash.clonedeep | clone | structuredClone [2] |
|---|---|---|---|---|---|---|
| wide-10k (10,001 nodes) | 0.6 / 0.6 | 3.7 / 3.6 | 0.8 / 0.7 | 0.8 / 0.8 | 0.8 / 0.8 | 1.4 / 1.4 |
| deep-5k (15,003 nodes) | 0.4 / 0.3 | 69.4 / 65.3 | 1.8 / 1.8 | — [3] | — [4] | — [5] |
| array-100k (100,001 nodes) | 0.1 / 0.1 | 28.6 / 27.9 | 2.1 / 1.9 | 1.2 / 1.0 | 2.7 / 2.5 | 1.1 / 1.1 |
| openapi (317,649 nodes) | 32.1 / 30.3 | 124.7 / 123.3 | 19.6 / 17.8 | 45.1 / 43.1 | 1.64 s / 1.62 s † | 46.8 / 46.3 |

[1] rfdc circles: rfdc({ circles: true })  
[2] structuredClone: built-in  
[3] lodash.clonedeep on deep-5k: RangeError: Maximum call stack size exceeded  
[4] clone on deep-5k: RangeError: Maximum call stack size exceeded  
[5] structuredClone on deep-5k: RangeError: Maximum call stack size exceeded

**deep clone, libraries without cycle support (tree input only)**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 tree [1] | rfdc [2] | klona | klona/json [3] | JSON.parse(JSON.stringify()) [4] |
|---|---|---|---|---|---|
| wide-10k (10,001 nodes) | 0.6 / 0.6 | 0.7 / 0.7 | 0.8 / 0.7 | 0.8 / 0.7 | 1.3 / 1.2 |
| deep-5k (15,003 nodes) | 0.2 / 0.2 | 0.1 / 0.1 | — [5] | 0.2 / 0.2 | 0.7 / 0.7 |
| array-100k (100,001 nodes) | 0.1 / 0.1 | 2.0 / 1.8 | 0.5 / 0.4 | 0.2 / 0.2 | 1.3 / 1.3 |
| openapi (317,649 nodes) | 14.3 / 13.3 | 18.1 / 16.6 | 16.9 / 15.8 | 16.5 / 13.4 | 21.7 / 21.0 |

[1] json-crawl 1.3.0 tree: circular: false (tree input: no cycle or shared-reference tracking)  
[2] rfdc: default options  
[3] klona/json: JSON values only  
[4] JSON.parse(JSON.stringify()): built-in; throws on cycles  
[5] klona on deep-5k: RangeError: Maximum call stack size exceeded

**deep clone that doubles every number, libraries that handle cycles**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 0.5.3 | rfdc circles + traverse update [1] |
|---|---|---|---|
| array-100k (100,001 nodes) | 1.7 / 1.6 | 31.9 / 31.0 | 19.2 / 19.1 |
| openapi (317,649 nodes) | 39.8 / 38.4 | 134.8 / 133.6 | 89.9 / 88.3 |

[1] rfdc circles + traverse update: two passes: rfdc({ circles: true }) copy, then an in-place traverse update

**deep clone that doubles every number, libraries without cycle support (tree input only)**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 tree [1] | rfdc + traverse update [2] | traverse map [3] | JSON.parse reviver [4] |
|---|---|---|---|---|
| array-100k (100,001 nodes) | 1.7 / 1.6 | 19.2 / 18.8 | 24.9 / 24.7 | 13.8 / 13.6 |
| openapi (317,649 nodes) | 24.1 / 23.2 | 86.2 / 85.3 | 195.2 / 190.4 | 50.3 / 49.8 |

[1] json-crawl 1.3.0 tree: circular: false  
[2] rfdc + traverse update: two passes: rfdc copy, then an in-place traverse update  
[3] traverse map: traverse(doc).map with this.update; terminates on cycles but does not reproduce them in the copy  
[4] JSON.parse reviver: built-in; serializes the document first

### Equality

**deep equality of two equal documents**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | fast-equals circular [1] | lodash.isequal | deep-equal [2] | util.isDeepStrictEqual [3] |
|---|---|---|---|---|---|
| wide-10k (10,001 nodes) | 1.0 / 1.0 | 0.8 / 0.8 | 0.9 / 0.9 | 1.1 / 1.1 | 0.9 / 0.8 |
| deep-5k (15,003 nodes) | 0.4 / 0.4 | — [4] | — [5] | — [6] | — [7] |
| array-100k (100,001 nodes) | 0.2 / 0.1 | 0.2 / 0.2 | 0.3 / 0.3 | 5.9 / 5.6 | 0.4 / 0.4 |
| openapi (317,649 nodes) | 23.3 / 22.7 | 41.0 / 39.9 | 39.3 / 38.7 | 8.25 s / 8.21 s † | 23.5 / 23.0 |

[1] fast-equals circular: circularDeepEqual  
[2] deep-equal: strict mode  
[3] util.isDeepStrictEqual: built-in  
[4] fast-equals circular on deep-5k: RangeError: Maximum call stack size exceeded  
[5] lodash.isequal on deep-5k: RangeError: Maximum call stack size exceeded  
[6] deep-equal on deep-5k: TypeError: iterator must be a function  
[7] util.isDeepStrictEqual on deep-5k: RangeError: Maximum call stack size exceeded

### Rules (json-crawl only)

**OpenAPI rule tree with function rules, state copied per node**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 | json-crawl 0.5.3 |
|---|---|---|---|
| openapi (317,649 nodes) | 26.5 / 26.4 | 27.0 / 26.7 | 79.4 / 78.7 |

**x- extension rule at every depth**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 [1] | json-crawl 1.2.0 [2] | json-crawl 0.5.3 [3] |
|---|---|---|---|
| openapi (317,649 nodes) | 12.0 / 11.9 | 11.9 / 11.9 | 63.3 / 62.9 |

[1] json-crawl 1.3.0: "/x-*" prefix rule  
[2] json-crawl 1.2.0: "/x-*" prefix rule  
[3] json-crawl 0.5.3: no prefix rules: emulated with a /* function rule

### Hook patterns (json-crawl only)

What hooks commonly return or need, compared with the last release. Every hook counts the nodes it sees, and every cell is checked to have seen all of them.

**the hook returns an exit hook for every node**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| deep-5k (15,003 nodes) | 1.2 / 1.2 | 1.2 / 1.2 |
| openapi (317,649 nodes) | 9.2 / 9.0 | 9.0 / 8.8 |

**the hook returns a new state for every container**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| deep-5k (15,003 nodes) | 1.4 / 1.2 | 1.4 / 1.3 |
| openapi (317,649 nodes) | 9.4 / 9.4 | 9.3 / 9.1 |

**the hook returns a new state and an exit hook for every container**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| deep-5k (15,003 nodes) | 1.3 / 1.2 | 1.3 / 1.2 |
| openapi (317,649 nodes) | 9.7 / 9.5 | 9.7 / 9.5 |

**the hook needs the parent of every node**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| deep-5k (15,003 nodes) | 1.2 / 1.2 | 1.2 / 1.1 |
| openapi (317,649 nodes) | 7.9 / 7.8 | 7.8 / 7.7 |

**rules: [{ "/**": { a: 1 } }, { "/**": { b: 1 } }], the hook reads the merged rules**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| openapi (317,649 nodes) | 12.3 / 12.0 | 12.0 / 11.8 |

**transform with a synchronous no-op hook**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.2.0 |
|---|---|---|
| openapi (317,649 nodes) | 13.6 / 13.3 | 13.3 / 13.1 |

### Lazy paths (json-crawl only)

The same crawl with the default paths and with `lazyPath: true`, by how many nodes read their path. Every cell is checked to visit every node and to read the same paths.

**the hook reads no path**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.3.0 lazy paths [1] |
|---|---|---|
| deep-5k (15,003 nodes) | 1.2 / 1.2 | 0.3 / 0.2 |
| openapi (317,649 nodes) | 7.9 / 7.8 | 8.0 / 7.8 |

[1] json-crawl 1.3.0 lazy paths: lazyPath: true

**the hook reads the path of $ref nodes only (3% of the nodes)**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.3.0 lazy paths [1] |
|---|---|---|
| openapi (317,649 nodes) | 8.8 / 8.7 | 9.0 / 8.7 |

[1] json-crawl 1.3.0 lazy paths: lazyPath: true

**the hook reads the path of every node**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.3.0 lazy paths [1] |
|---|---|---|
| deep-5k (15,003 nodes) | 31.6 / 31.5 | 27.9 / 27.7 |
| openapi (317,649 nodes) | 8.3 / 8.2 | 10.1 / 10.0 |

[1] json-crawl 1.3.0 lazy paths: lazyPath: true

### Crawl options (json-crawl only)

The options of `crawl` and `syncCrawl` added in json-crawl 1.3.0, against the way json-crawl 1.2.0 does the same work where it can. Every cell is checked to visit the same nodes.

**reused context: traversal, the visitor reads value and key**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.3.0 lazy paths [1] | json-crawl 1.3.0 reuseContext [2] |
|---|---|---|---|
| wide-10k (10,001 nodes) | 0.5 / 0.4 | 0.5 / 0.5 | 0.4 / 0.4 |
| deep-5k (15,003 nodes) | 1.2 / 1.2 | 0.3 / 0.3 | 0.3 / 0.2 |
| array-100k (100,001 nodes) | 1.2 / 1.1 | 0.8 / 0.8 | 0.4 / 0.4 |
| openapi (317,649 nodes) | 8.5 / 8.4 | 8.5 / 8.3 | 5.2 / 5.1 |

[1] json-crawl 1.3.0 lazy paths: lazyPath: true  
[2] json-crawl 1.3.0 reuseContext: reuseContext: true

**reused context: the hook returns a new state for every container**, median / min ms (lower is better)

| fixture | json-crawl 1.3.0 | json-crawl 1.3.0 lazy paths [1] | json-crawl 1.3.0 reuseContext [2] |
|---|---|---|---|
| deep-5k (15,003 nodes) | 1.4 / 1.2 | 0.3 / 0.3 | 0.2 / 0.2 |
| openapi (317,649 nodes) | 9.7 / 9.5 | 8.8 / 8.7 | 5.1 / 5.0 |

[1] json-crawl 1.3.0 lazy paths: lazyPath: true  
[2] json-crawl 1.3.0 reuseContext: reuseContext: true

**every local $ref followed once per target, the hook counts the nodes**, median / min ms (lower is better)

| fixture | json-crawl 1.2.0 [1] | json-crawl 1.3.0 [2] | json-crawl 1.3.0 reuseContext [3] |
|---|---|---|---|
| openapi (317,649 nodes) | 12.3 / 12.1 | 14.7 / 14.6 | 8.5 / 8.3 |

[1] json-crawl 1.2.0: a nested syncCrawl per $ref target, from the hook (paths relative to the target)  
[2] json-crawl 1.3.0: follow with a memo  
[3] json-crawl 1.3.0 reuseContext: follow with a memo, reuseContext: true

**an OpenAPI rule tree, the hook counts the schema nodes**, median / min ms (lower is better)

| fixture | json-crawl 1.2.0 [1] | json-crawl 1.3.0 [2] | json-crawl 1.3.0 resolveRules [3] | json-crawl 1.3.0 reuseContext resolveRules [4] |
|---|---|---|---|---|
| openapi (317,649 nodes) | 15.2 / 15.0 | 15.5 / 15.4 | 12.7 / 12.4 | 7.3 / 7.2 |

[1] json-crawl 1.2.0: the tree as path-key rules  
[2] json-crawl 1.3.0: the tree as path-key rules  
[3] json-crawl 1.3.0 resolveRules: resolveRules over a typed tree  
[4] json-crawl 1.3.0 reuseContext resolveRules: resolveRules over a typed tree, reuseContext: true
