import {
  crawl, syncCrawl, type CrawlContext, type CrawlFollow, type CrawlHookResponse, type CrawlRules, type CrawlRulesContext, type JsonPath,
  type RulesResolver, type SyncCrawlHook, type TraverseParams,
} from "../src"
import { MODES, run } from "./modes.ts"

// Block T: typed rule trees and read-only follow paths. With `resolveRules`, the rules type `X` is the resolver's: the
// root rules, `ctx.rules`, a hook's `rules`, `follow.rules` and the resolver's arguments have it, with no casts. Without
// `resolveRules` the types are those of 1.2.0. These are checked by `tsc` (pnpm typecheck); the runtime part checks that
// the typed calls crawl as expected.

type Kind = { kind?: string, children?: Map<string, Kind>, any?: Kind }

const schema: Kind = { kind: "schema", children: new Map() }
schema.children!.set("properties", { any: schema }).set("items", schema)
const tree: Kind = { children: new Map([["components", { children: new Map([["schemas", { any: schema }]]) }]]) }

const resolveRules: RulesResolver<Kind> = (rules, key) => {
  expectTypeOf(rules).toEqualTypeOf<Kind>()
  if (typeof key === "string" && rules.children?.has(key)) { return rules.children.get(key) }
  if (typeof key === "string" && key.startsWith("x-")) { return undefined }
  return rules.any
}

const doc = { components: { schemas: { Pet: { properties: { id: { type: "integer" } }, "x-note": { kind: "not a schema" } } } } }

describe("T typed rule trees", () => {
  it("T1 ctx.rules, the hook's rules and follow.rules have the resolver's type, in syncCrawl and crawl", async () => {
    for (const mode of MODES) {
      const found: string[] = []
      const hook = (ctx: CrawlContext<{}, {}, Kind>): CrawlHookResponse<{}, {}, Kind> | void => {
        expectTypeOf(ctx.rules).toEqualTypeOf<Kind | undefined>()
        if (ctx.rules?.kind === "schema") { found.push(ctx.path.join("/")) }
      }
      await run(mode, doc, hook as SyncCrawlHook<any, any>, { rules: tree, resolveRules })
      expect(found).toEqual(["components/schemas/Pet", "components/schemas/Pet/properties/id"])
    }

    // inferred from resolveRules: no annotation on the hook, no cast on the rules
    const found: string[] = []
    syncCrawl(doc, (ctx) => {
      expectTypeOf(ctx.rules).toEqualTypeOf<Kind | undefined>()
      if (ctx.rules?.kind === "schema") { found.push(ctx.path.join("/")) }
      // a hook may return rules of the tree's type, and follow with them
      if (ctx.key === "Pet") { return { rules: schema, follow: { parent: doc.components.schemas, key: "Pet", path: ["components", "schemas", "Pet"], rules: schema, memo: 1 } } }
    }, { rules: tree, resolveRules, reuseContext: true, onFollowSkip: (follow) => { expectTypeOf(follow.rules).toEqualTypeOf<Kind | undefined>() } })
    expect(found).toEqual(["components/schemas/Pet", "components/schemas/Pet", "components/schemas/Pet/properties/id", "components/schemas/Pet/properties/id"])

    const asyncFound: string[] = []
    await crawl(doc, async (ctx) => {
      expectTypeOf(ctx.rules).toEqualTypeOf<Kind | undefined>()
      if (ctx.rules?.kind === "schema") { asyncFound.push(ctx.path.join("/")) }
    }, { rules: tree, resolveRules: (rules: Kind, key) => (typeof key === "string" ? rules.children?.get(key) ?? rules.any : rules.any) })
    expect(asyncFound).toEqual(["components/schemas/Pet", "components/schemas/Pet/properties/id"])
  })

  it("T2 typed parameters: TraverseParams<T, R, X>, CrawlFollow<T, R, X>, onCycle", () => {
    const params: TraverseParams<{ n: number }, {}, Kind> = {
      state: { n: 0 }, rules: tree, resolveRules, prune: true, circular: true,
      onCycle: (ctx) => { expectTypeOf(ctx.rules).toEqualTypeOf<Kind | undefined>() },
    }
    const follow: CrawlFollow<{ n: number }, {}, Kind> = { parent: doc, key: "components", path: ["components"], rules: tree }
    expectTypeOf(follow.rules).toEqualTypeOf<Kind | undefined>()
    let n = 0
    syncCrawl(doc, (ctx) => { n++; expectTypeOf(ctx.state).toEqualTypeOf<{ n: number }>() }, params)
    // prune: the root and the nodes the tree has rules for: components, schemas, Pet, properties and id
    expect(n).toBe(6)
  })

  it("T3 without resolveRules the types are those of 1.2.0: path-key rules, R inferred from the rules and the hooks", () => {
    const tags: unknown[] = []
    const rules = { "/**": (ctx: CrawlRulesContext) => ({ tag: ctx.key }) }
    // a hook typed with its own view of the rules, as code written for 1.2.0 does
    syncCrawl({ a: 1 }, ({ rules: r }: { rules?: { tag?: unknown } }) => { tags.push(r?.tag) }, { rules })
    expect(tags).toEqual([undefined, "a"])

    syncCrawl({ a: 1 }, (ctx) => { expectTypeOf(ctx.rules).toEqualTypeOf<CrawlRules<{ kind: string }> | undefined>() }, { rules: { kind: "root", "/a": { kind: "a" } } as CrawlRules<{ kind: string }> })
    const hook: SyncCrawlHook<{}, { kind: string }> = (ctx) => { expectTypeOf(ctx.rules).toEqualTypeOf<CrawlRules<{ kind: string }> | undefined>() }
    syncCrawl({}, hook, { rules: [{ kind: "a" }, { "/x": { kind: "x" } }] as CrawlRules<{ kind: string }>[] })
    // explicit type arguments, as 1.2.0 took them: <State, R>
    syncCrawl<{ depth: number }, { kind: string }>({}, (ctx) => {
      expectTypeOf(ctx.state).toEqualTypeOf<{ depth: number }>()
      expectTypeOf(ctx.rules).toEqualTypeOf<CrawlRules<{ kind: string }> | undefined>()
    }, { state: { depth: 0 }, rules: { kind: "root" } as CrawlRules<{ kind: string }> })
    // `typeof syncCrawl` resolves to the path-key signature, as in 1.2.0
    expectTypeOf<Parameters<typeof syncCrawl>[2]>().toEqualTypeOf<TraverseParams<{}, {}> | undefined>()
  })
})

describe("R read-only follow paths", () => {
  it("R1 a follow accepts a readonly (frozen) path; it is never changed, and the paths handed out are fresh arrays", async () => {
    for (const mode of MODES) {
      const root = { defs: { t: { a: { b: 1 } } } }
      const followPath: readonly string[] = Object.freeze(["defs", "t"])
      const seen: JsonPath[] = []
      await run(mode, { site: 1 }, (ctx) => {
        seen.push(ctx.path)
        if (ctx.key === "site") { return { follow: { parent: root.defs, key: "t", path: followPath } } }
      })
      expect(seen.map((p) => p.join("/"))).toEqual(["", "site", "defs/t", "defs/t/a", "defs/t/a/b"])
      expect(followPath).toEqual(["defs", "t"])
      for (const p of seen) { expect(p).not.toBe(followPath) }
    }
  })
})
