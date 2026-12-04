import { clone, crawl, syncClone, syncCrawl, transform, REMOVE, type CrawlContext, type CrawlRules, type RulesResolver } from "../src"
import { MODES, deepChain, paths, run, tricky, visits } from "./modes.ts"

// Blocks K (keys), X (resolveRules), C (onCycle) and D (depth): the crawl-only options other than follow and
// reuseContext, checked in every loop.

describe("K keys", () => {
  it("K1 a hook chooses the children of a node and their order, for objects and arrays", async () => {
    for (const mode of MODES) {
      const seen = await visits(mode, { a: 1, b: { c: 1, d: 2 }, e: [10, 20, 30] }, (ctx) => {
        if (ctx.path.length === 0) { return { keys: ["e", "b"] } }
        if (ctx.key === "b") { return { keys: ["d"] } }
        if (ctx.key === "e") { return { keys: [2, 0] } }
      })
      expect(paths(seen)).toEqual(["", "e", "e/2", "e/0", "b", "b/d"])
      expect(seen[2].value).toBe(30)
    }
  })

  it("K2 children are resolved by their key against the rules; done ignores keys; keys of a primitive are ignored", async () => {
    for (const mode of MODES) {
      const ruled = await visits(mode, { a: { b: 1, c: 2 } }, (ctx) => (ctx.key === "a" ? { keys: ["c"] } : undefined), { rules: { "/a": { "/c": { hit: true } } } })
      expect(ruled.map((v) => [v.path.join("/"), (v.rules as any)?.hit])).toEqual([["", undefined], ["a", undefined], ["a/c", true]])
      const done = await visits(mode, { a: { b: 1 } }, (ctx) => (ctx.key === "a" ? { keys: ["b"], done: true } : undefined))
      expect(paths(done)).toEqual(["", "a"])
      const primitive = await visits(mode, { a: 1 }, (ctx) => (ctx.key === "a" ? { keys: ["x"] } : undefined))
      expect(paths(primitive)).toEqual(["", "a"])
    }
  })

  it("K3 a listed key the node does not have, or an array hole, is visited with the value undefined; an empty list visits nothing", async () => {
    for (const mode of MODES) {
      // oxlint-disable-next-line no-sparse-arrays
      const seen = await visits(mode, { a: [1, , 3] }, (ctx) => {
        if (ctx.path.length === 0) { return { keys: ["missing", "a"] } }
        if (ctx.key === "a") { return { keys: [1, 2] } }
      })
      expect(seen.map((v) => [v.path.join("/"), v.value])).toEqual([["", { a: [1, undefined, 3] }], ["missing", undefined], ["a", [1, undefined, 3]], ["a/1", undefined], ["a/2", 3]])
      const none = await visits(mode, { a: 1 }, () => ({ keys: [] }))
      expect(paths(none)).toEqual([""])
    }
  })

  it("K4 with several hooks, the last keys win", async () => {
    for (const mode of MODES) {
      const seen = await visits(mode, { a: 1, b: 2, c: 3 }, () => undefined)
      expect(seen.length).toBe(4)
      const chosen: string[] = []
      await run(mode, { a: 1, b: 2, c: 3 }, [
        (ctx) => (ctx.path.length === 0 ? { keys: ["a"] } : undefined),
        (ctx) => { chosen.push(ctx.path.join("/")); return ctx.path.length === 0 ? { keys: ["c", "b"] } : undefined },
      ])
      expect(chosen).toEqual(["", "c", "b"])
    }
  })

  it("K5 clone copies the listed children only (an array keeps its length, the rest are holes)", async () => {
    const source = { keep: { x: 1, y: 2 }, drop: 1, list: [1, 2, 3] }
    const pick = (ctx: CrawlContext<any, any>) => {
      if (ctx.path.length === 0) { return { keys: ["keep", "list"] } }
      if (ctx.key === "keep") { return { keys: ["y"] } }
      if (ctx.key === "list") { return { keys: [1] } }
    }
    // oxlint-disable-next-line no-sparse-arrays
    const expected = { keep: { y: 2 }, list: [, 2, ,] }
    for (const copy of [syncClone(source, pick), await clone(source, pick), syncClone(source, pick, { circular: false })]) {
      expect(copy).toEqual(expected)
      expect(Object.keys((copy as any).list)).toEqual(["1"])
    }
  })

  it("K6 transform changes the listed children only, and removes array elements listed in any order", async () => {
    const doc = { a: "x", b: "y", list: [0, 1, 2, 3, 4] }
    await transform(doc, (ctx) => {
      if (ctx.path.length === 0) { return { keys: ["list", "b"] } }
      if (ctx.key === "list") { return { keys: [3, 0, 3, 1] } }
      if (typeof ctx.value === "string") { return { value: ctx.value.toUpperCase() } }
      if (typeof ctx.value === "number") { return { value: REMOVE } }
    })
    expect(doc).toEqual({ a: "x", b: "Y", list: [2, 4] })
  })
})

describe("X resolveRules", () => {
  // a typed rule tree: an exact child wins over `any`, nothing is merged
  type Rule = { name: string, children?: Map<string, Rule>, any?: Rule }
  const leaf = (name: string): Rule => ({ name })
  const tree: Rule = {
    name: "root",
    children: new Map([["info", { name: "info", children: new Map([["title", leaf("title")]]) }]]),
    any: leaf("other"),
  }
  const resolveRules: RulesResolver<Rule> = (rule, key) =>
    (typeof key === "string" ? rule.children?.get(key) ?? rule.any : rule.any) as CrawlRules<Rule> | undefined
  const rules = tree as CrawlRules<Rule>

  it("X1 the resolver's result is the child's rules; nothing is merged", async () => {
    for (const mode of MODES) {
      const seen = await visits(mode, { info: { title: "t", version: "1" }, x: [1] }, () => undefined, { rules, resolveRules })
      expect(seen.map((v) => [v.path.join("/"), (v.rules as Rule | undefined)?.name])).toEqual([
        ["", "root"], ["info", "info"], ["info/title", "title"], ["info/version", undefined], ["x", "other"], ["x/0", undefined],
      ])
    }
  })

  it("X2 the resolver gets the parent's rules, the child's key and its value; it is not called below a node without rules", async () => {
    for (const mode of MODES) {
      const calls: unknown[] = []
      const resolver: RulesResolver<{ depth: number }> = (r, key, value) => {
        calls.push([r.depth, key, value])
        return key === "keep" ? { depth: r.depth + 1 } as CrawlRules<{ depth: number }> : undefined
      }
      await run(mode, { keep: { keep: 1, drop: { x: 1 } }, drop: 2 }, () => undefined, { rules: { depth: 0 } as never, resolveRules: resolver })
      expect(calls).toEqual([[0, "keep", { keep: 1, drop: { x: 1 } }], [1, "keep", 1], [1, "drop", { x: 1 }], [0, "drop", 2]])
    }
  })

  it("X3 a hook's rules response is what the node's children are resolved from", async () => {
    for (const mode of MODES) {
      const top = { name: "top", any: leaf("any") } as CrawlRules<Rule>
      const seen = await visits(mode, { a: { info: { title: 1 } } }, (ctx) => (ctx.key === "a" ? { rules } : undefined), { rules: top, resolveRules })
      expect(seen.map((v) => (v.rules as Rule | undefined)?.name)).toEqual(["top", "any", "info", "title"])
    }
  })

  it("X4 path keys mean nothing to a resolver, and an array of rules is passed as given", async () => {
    for (const mode of MODES) {
      const pathKeys = { "/a": { name: "a" }, name: "root" } as CrawlRules<{ name: string }>
      const plain = await visits(mode, { a: 1 }, () => undefined, { rules: pathKeys, resolveRules: () => undefined })
      expect(plain.map((v) => v.rules)).toEqual([pathKeys, undefined])
      const list = [{ name: "first" }, { name: "second" }] as CrawlRules<{ name: string }>[]
      const seen = await visits(mode, { a: 1 }, () => undefined, { rules: list, resolveRules: (r) => (r as unknown as typeof list)[1] })
      expect(seen.map((v) => v.rules)).toEqual([list, { name: "second" }])
    }
  })

  it("X5 with keys and with follow rules", async () => {
    for (const mode of MODES) {
      const root = { defs: { info: { title: 1 } } }
      const seen = await visits(mode, { a: 1, b: 2 }, (ctx) => {
        if (ctx.path.length === 0) { return { keys: ["b"] } }
        if (ctx.key === "b") { return { follow: { parent: root.defs, key: "info", path: ["defs", "info"], rules: tree.children!.get("info") as CrawlRules<Rule> } } }
      }, { rules, resolveRules })
      expect(seen.map((v) => [v.path.join("/"), (v.rules as Rule | undefined)?.name])).toEqual([
        ["", "root"], ["b", "other"], ["defs/info", "info"], ["defs/info/title", "title"],
      ])
    }
  })
})

describe("C onCycle", () => {
  const cyclic = (): any => {
    const doc: any = { a: { b: {} } }
    doc.a.b.up = doc.a
    return doc
  }

  it("C1 called for a node whose children the cycle guard skips, after its hooks and before its exit hooks", async () => {
    for (const mode of MODES) {
      const log: string[] = []
      await run(mode, cyclic(), (ctx) => {
        const p = ctx.path.join("/")
        log.push(`hook ${p}`)
        return { exitHook: () => log.push(`exit ${p}`) }
      }, { circular: true, onCycle: (ctx) => { log.push(`cycle ${ctx.path.join("/")}`) } })
      expect(log).toEqual(["hook ", "hook a", "hook a/b", "hook a/b/up", "cycle a/b/up", "exit a/b/up", "exit a/b", "exit a", "exit "])
    }
  })

  it("C2 not called for a node a hook stopped, nor without circular", async () => {
    for (const mode of MODES) {
      const cycles: string[] = []
      const onCycle = (ctx: CrawlContext<any, any>) => { cycles.push(ctx.path.join("/")) }
      await run(mode, cyclic(), (ctx) => (ctx.key === "up" ? { done: true } : undefined), { circular: true, onCycle })
      await run(mode, cyclic(), (ctx) => (ctx.key === "up" ? { done: true } : undefined), { onCycle })
      expect(cycles).toEqual([])
    }
  })

  it("C3 sees the node as the hooks left it: a replaced value, state and rules", async () => {
    for (const mode of MODES) {
      const doc: any = { a: { b: 1 } }
      const seen: unknown[] = []
      await run(mode, doc, (ctx) => (ctx.key === "b" ? { value: doc.a, state: { s: 1 }, rules: { r: 1 } as never } : undefined), {
        circular: true,
        onCycle: (ctx) => { seen.push([ctx.key, ctx.value, ctx.state, ctx.rules]) },
      })
      expect(seen).toEqual([["b", doc.a, { s: 1 }, { r: 1 }]])
    }
  })

  it("C4 with several hooks", async () => {
    for (const mode of MODES) {
      const cycles: string[] = []
      await run(mode, cyclic(), [() => undefined, () => ({ state: {} })], { circular: true, onCycle: (ctx) => { cycles.push(ctx.path.join("/")) } })
      expect(cycles).toEqual(["a/b/up"])
    }
  })
})

describe("D depth", () => {
  it("D1 is the path length with lazy paths and reused contexts, also below follow targets and deep chains", async () => {
    for (const mode of MODES.filter((m) => m.params.lazyPath || m.params.reuseContext)) {
      const root = { defs: { x: { y: [1] } } }
      let checked = 0
      await run(mode, tricky(), (ctx) => {
        checked++
        expect(ctx.depth).toBe(ctx.path.length)
        if (ctx.key === "d") { return { follow: { parent: root.defs, key: "x", path: ["defs", "x"] } } }
      })
      expect(checked).toBe(29)
      let deep = 0
      await run(mode, deepChain(200), (ctx) => { if (ctx.depth === ctx.path.length) { deep++ } })
      expect(deep).toBe(402)
    }
  })

  it("D2 is not set on the default contexts: path.length is the depth there", () => {
    syncCrawl({ a: 1 }, (ctx) => { expect(ctx.depth).toBeUndefined() })
  })

  it("D3 lets a hook keep its ancestors without exit hooks", () => {
    const doc = { a: { b: { c: 1 } }, d: { e: 2 } }
    const parentsOf: Record<string, unknown[]> = {}
    const stack: unknown[] = []
    syncCrawl(doc, (ctx) => {
      stack.length = ctx.depth!
      if (typeof ctx.value !== "object") { parentsOf[String(ctx.key)] = [...stack] }
      stack.push(ctx.key)
    }, { reuseContext: true })
    expect(parentsOf).toEqual({ c: [undefined, "a", "b"], e: [undefined, "d"] })
  })
})

describe("O options in crawl", () => {
  it("O1 crawl with reuseContext gives every node its own context, with depth", async () => {
    const depths: number[] = []
    await crawl({ a: [1] }, async (ctx) => { depths.push(ctx.depth!) }, { reuseContext: true })
    expect(depths).toEqual([0, 1, 2])
  })
})
