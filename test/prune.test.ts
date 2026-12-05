import { syncCrawl, type CrawlContext, type CrawlRules, type CrawlRulesContext, type RulesResolver } from "../src"
import { MODES, deepChain, paths, run, tricky, visits, type Visit } from "./modes.ts"
import type { JsonPath } from "../src"

// Block P: `prune`. Below a node with rules, a child whose rules resolve to `undefined` is not visited: no context, no
// hook call, and none of its descendants. Every behaviour runs in every loop (see modes.ts).

// What a crawl without `prune` visits, minus the nodes prune skips: a node is kept unless its parent had rules and its own
// rules are undefined, and every descendant of a skipped node is skipped too.
const expectedVisits = (all: Visit[]): string[] => {
  const kept: string[] = []
  const skipped: JsonPath[] = []
  const byPath = new Map(all.map((v) => [v.path.join("\u0000"), v]))
  for (const v of all) {
    if (skipped.some((p) => p.length <= v.path.length && p.every((k, i) => v.path[i] === k))) { continue }
    const parent = v.path.length === 0 ? undefined : byPath.get(v.path.slice(0, -1).join("\u0000"))
    if (parent !== undefined && parent.rules !== undefined && v.rules === undefined) {
      skipped.push(v.path)
      continue
    }
    kept.push(v.path.join("/"))
  }
  return kept
}

describe("P prune", () => {
  it("P1 a child whose path-key rules resolve to undefined is skipped with its subtree, in every loop", async () => {
    for (const mode of MODES) {
      const rules = { "/a": { "/b": { name: "b" } }, "/l": { "/*": { name: "item" } } } as CrawlRules
      const doc = { a: { b: { c: 1 }, x: { y: 1 } }, l: [1, [2]], z: { w: 1 } }
      const seen = await visits(mode, doc, () => undefined, { rules, prune: true })
      // a/x, z and a/b/c have no rules below a node with rules; l/1/0 neither (l/1's rules have no path key)
      expect(paths(seen)).toEqual(["", "a", "a/b", "l", "l/0", "l/1"])
      const all = await visits(mode, doc, () => undefined, { rules })
      expect(paths(seen)).toEqual(expectedVisits(all))
    }
  })

  it("P2 a resolveRules result of undefined is pruned; the resolver is called for every child of a node with rules", async () => {
    for (const mode of MODES) {
      const calls: unknown[] = []
      const resolveRules: RulesResolver<{ depth: number }> = (r, key) => {
        calls.push(key)
        return key === "keep" ? { depth: r.depth + 1 } : undefined
      }
      const seen = await visits(mode, { keep: { keep: { keep: 1, drop: 2 }, drop: { x: 1 } }, drop: [1, 2] }, () => undefined, { rules: { depth: 0 }, resolveRules, prune: true })
      expect(seen.map((v) => [v.path.join("/"), (v.rules as { depth: number }).depth])).toEqual([["", 0], ["keep", 1], ["keep/keep", 2], ["keep/keep/keep", 3]])
      expect(calls).toEqual(["keep", "keep", "keep", "drop", "drop", "drop"])
    }
  })

  it("P3 nothing is pruned below a node without rules: without rules, below a hook's rules: undefined, below a /** rule", async () => {
    for (const mode of MODES) {
      const doc = { a: { b: [1, { c: 2 }] }, d: 3 }
      const all = paths(await visits(mode, doc, () => undefined))
      expect(paths(await visits(mode, doc, () => undefined, { prune: true }))).toEqual(all)
      // the root has rules, a gets none (pruned would be wrong: a is resolved from the root's rules and kept by "/a")
      const unruled = await visits(mode, doc, (ctx) => (ctx.key === "a" ? { rules: undefined } : undefined), { rules: { "/a": { name: "a" } } as CrawlRules, prune: true })
      expect(paths(unruled)).toEqual(["", "a", "a/b", "a/b/0", "a/b/1", "a/b/1/c"])
      expect(paths(await visits(mode, doc, () => undefined, { rules: { "/**": { any: true } } as CrawlRules, prune: true }))).toEqual(all)
    }
  })

  it("P4 function rules returning undefined are pruned; a /** function returning undefined keeps /** for the subtree", async () => {
    for (const mode of MODES) {
      const doc = { x: { y: 1 }, z: { y: 2 } }
      const exact = { "/*": ({ key }: CrawlRulesContext) => (key === "x" ? { name: "x", "/y": { name: "y" } } : undefined) } as CrawlRules
      expect(paths(await visits(mode, doc, () => undefined, { rules: exact, prune: true }))).toEqual(["", "x", "x/y"])
      const global = { "/**": ({ key }: CrawlRulesContext) => (key === "y" ? { name: "y" } : undefined) } as CrawlRules
      expect(paths(await visits(mode, doc, () => undefined, { rules: global, prune: true }))).toEqual(["", "x", "x/y", "z", "z/y"])
    }
  })

  it("P5 arrays with holes, keys responses and the exit hooks of a node whose children are all pruned", async () => {
    for (const mode of MODES) {
      // index 2 is a hole: skipped as without prune, even with a rule; a listed hole is visited with the value undefined
      const rules = { "/2": { name: "two" }, "/3": { name: "three" }, "/5": { name: "five" } } as CrawlRules
      const doc = [0, 1, , 3, 4, 5]
      expect(paths(await visits(mode, doc, () => undefined, { rules, prune: true }))).toEqual(["", "3", "5"])
      const listed = await visits(mode, doc, (ctx) => (ctx.path.length === 0 ? { keys: [5, 4, 2, 1] } : undefined), { rules, prune: true })
      expect(listed.map((v) => [v.path.join("/"), v.value])).toEqual([["", doc], ["5", 5], ["2", undefined]])
      const log: string[] = []
      await run(mode, { a: { b: 1, c: 2 }, d: 1 }, (ctx) => {
        const at = ctx.path.join("/")
        log.push(at)
        return { exitHook: () => { log.push(`out ${at}`) } }
      }, { rules: { "/a": { name: "a" } } as CrawlRules, prune: true })
      expect(log).toEqual(["", "a", "out a", "out "])
    }
  })

  it("P6 visits like a crawl without prune minus the pruned subtrees, on tricky documents, deep chains and with rules from hooks", async () => {
    const docs: Array<[string, unknown]> = [["tricky", tricky()], ["chain-300", deepChain(300)]]
    // every other key has rules; rule sets are rebuilt at some nodes by the hook
    const rules = { "/**": ({ key }: CrawlRulesContext) => (typeof key === "number" || key.length % 2 === 1 ? { odd: true } : undefined) } as CrawlRules
    const tree = { "/a": { "/*": { "/b": { "/*": { "/*": { leaf: true } } } } }, "/c": { "/__proto__": { "/p": {} } }, "/s1": { "/s": { "/*": {} } }, "/k": { "/k": { "/k": { "/*": {} } } } } as CrawlRules
    for (const mode of MODES) {
      for (const [name, doc] of docs) {
        for (const r of [rules, tree]) {
          const respond = (ctx: CrawlContext<any, any>) => (ctx.key === "e" ? { rules: { "/*": { e: true } } as CrawlRules } : undefined)
          const pruned = await visits(mode, doc, respond, { rules: r, prune: true })
          const all = await visits(mode, doc, respond, { rules: r })
          expect(paths(pruned), `${mode.name} ${name}`).toEqual(expectedVisits(all))
          // the visited nodes see what they would see without prune
          const byPath = new Map(all.map((v) => [v.path.join("/"), v]))
          for (const v of pruned) { expect(v, `${mode.name} ${name} ${v.path.join("/")}`).toEqual(byPath.get(v.path.join("/"))) }
        }
      }
    }
  })

  it("P7 deep documents: paths and depth of the nodes after pruned siblings, below the eager path depth", async () => {
    for (const mode of MODES) {
      let doc: any = { leaf: 1, skip: 2 }
      let rule: any = { "/leaf": { leaf: true } }
      for (let i = 0; i < 200; i++) {
        doc = { skip: { x: i }, k: doc, n: i }
        rule = { "/k": rule }
      }
      const seen = await visits(mode, doc, () => undefined, { rules: rule, prune: true })
      expect(seen).toHaveLength(202)
      expect(seen[201].path).toEqual([...new Array(200).fill("k"), "leaf"])
      if (mode.params.reuseContext || mode.params.lazyPath) {
        const depths: number[] = []
        await run(mode, doc, (ctx) => { depths.push(ctx.depth!) }, { rules: rule, prune: true })
        expect(depths).toEqual(seen.map((v) => v.path.length))
      }
    }
  })

  it("P8 follow targets: a follow with rules gives the target its rules (the target is never pruned); without rules nothing below it is pruned", async () => {
    for (const mode of MODES) {
      const root = { defs: { t: { a: 1, b: 2 } } }
      const withRules = await visits(mode, { site: 1, other: 2 }, (ctx) =>
        ctx.key === "site" ? { follow: { parent: root.defs, key: "t", path: ["defs", "t"], rules: { "/a": { name: "a" } } as CrawlRules } } : undefined,
      { rules: { "/site": { name: "site" } } as CrawlRules, prune: true })
      expect(paths(withRules)).toEqual(["", "site", "defs/t", "defs/t/a"])
      const without = await visits(mode, { site: 1 }, (ctx) =>
        ctx.key === "site" ? { follow: { parent: root.defs, key: "t", path: ["defs", "t"] } } : undefined,
      { rules: { "/site": { name: "site" } } as CrawlRules, prune: true })
      expect(paths(without)).toEqual(["", "site", "defs/t", "defs/t/a", "defs/t/b"])
    }
  })

  it("P9 the root is visited whatever its rules; hooks of a pruned crawl stop and terminate as usual", async () => {
    for (const mode of MODES) {
      expect(paths(await visits(mode, 5, () => undefined, { rules: {} as CrawlRules, prune: true }))).toEqual([""])
      expect(paths(await visits(mode, { a: 1 }, () => undefined, { rules: {} as CrawlRules, prune: true }))).toEqual([""])
      const rules = { "/a": { "/b": {} }, "/c": {} } as CrawlRules
      const stopped = await visits(mode, { a: { b: 1 }, c: 2 }, (ctx) => (ctx.key === "a" ? { done: true } : ctx.key === "c" ? { terminate: true } : undefined), { rules, prune: true })
      expect(paths(stopped)).toEqual(["", "a", "c"])
    }
  })

  it("P10 the general sync loop: prune runs out of line, so crawls without it are unchanged and a 10 000-deep chain finishes", () => {
    const doc = deepChain(10_000)
    let n = 0
    let rule: any = {}
    const root = rule
    for (let i = 0; i < 10_000; i++) { rule = rule["/k"] = {} }
    syncCrawl(doc, () => { n++ }, { rules: root, prune: true })
    // every k down the chain, and nothing else (n and leaf have no rules)
    expect(n).toBe(10_001)
  })
})
