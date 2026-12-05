import type { JsonPath } from "../src"
import { MODES, deepChain, run, visits } from "./modes.ts"

// Block G: follow frames keep the follow's own path and a one-key list per stack slot instead of copying them. Paths,
// keys and values below follow targets must be those of the written nodes in every loop, also when follows at the same
// depth reuse a slot, when a follow target follows again, and below the eager path depth.

describe("G follow frames", () => {
  it("G1 consecutive follows from siblings reuse the slot: every target gets its own key, value and paths", async () => {
    for (const mode of MODES) {
      const defs = { a: { x: 1 }, b: { y: [2] }, c: 3 }
      const seen = await visits(mode, ["a", "b", "c"], (ctx) =>
        ctx.path.length === 1 ? { follow: { parent: defs, key: ctx.value as string, path: ["defs", ctx.value as string] }, done: true } : undefined)
      expect(seen.map((v) => [v.path.join("/"), v.key, v.value])).toEqual([
        ["", undefined, ["a", "b", "c"]],
        ["0", 0, "a"], ["defs/a", "a", defs.a], ["defs/a/x", "x", 1],
        ["1", 1, "b"], ["defs/b", "b", defs.b], ["defs/b/y", "y", defs.b.y], ["defs/b/y/0", 0, 2],
        ["2", 2, "c"], ["defs/c", "c", 3],
      ])
    }
  })

  it("G2 a follow target that follows again; array targets whose path ends with the index as a string", async () => {
    for (const mode of MODES) {
      const root = { list: [{ next: "1" }, { next: "2" }, { end: true }] }
      const seen = await visits(mode, { start: "0" }, (ctx) => {
        const next = ctx.key === "start" ? ctx.value : ctx.key === "next" ? ctx.value : undefined
        if (typeof next === "string") { return { follow: { parent: root.list, key: Number(next), path: ["list", next] } } }
      })
      expect(seen.map((v) => [v.path, v.key])).toEqual([
        [[], undefined], [["start"], "start"],
        [["list", 0], 0], [["list", 0, "next"], "next"],
        [["list", 1], 1], [["list", 1, "next"], "next"],
        [["list", 2], 2], [["list", 2, "end"], "end"],
      ])
    }
  })

  it("G3 a follow path longer than the eager path depth, with paths read at some descendants and at all", async () => {
    for (const mode of MODES) {
      const target = deepChain(150)
      const followPath: JsonPath = [...new Array(200).fill("p"), "t"]
      const holder = { t: target }
      const read: JsonPath[] = []
      await run(mode, { site: 1 }, (ctx) => {
        if (ctx.key === "site") { return { follow: { parent: holder, key: "t", path: followPath } } }
        if (ctx.key === "leaf" || ctx.key === "t") { read.push(ctx.path) }
      })
      expect(read[0]).toEqual(followPath)
      expect(read[1]).toEqual([...followPath, ...new Array(150).fill("k"), "leaf"])
      const all = await visits(mode, { site: 1 }, (ctx) => (ctx.key === "site" ? { follow: { parent: holder, key: "t", path: followPath } } : undefined))
      for (const v of all.slice(2)) { expect(v.path.slice(0, 201)).toEqual(followPath) }
      expect(Math.max(...all.map((v) => v.path.length))).toBe(201 + 150 + 1)
      expect(followPath).toHaveLength(201)
    }
  })

  it("G4 the follow path is read while the target is visited: the target's paths are those of the path given", async () => {
    for (const mode of MODES) {
      const holder = { t: { a: 1 } }
      const followPath = ["x", "t"]
      const seen = await visits(mode, [1, 2], (ctx) => {
        if (typeof ctx.key === "number") { return { follow: { parent: holder, key: "t", path: followPath } } }
      })
      // the same array for two follows, unchanged between them
      expect(seen.map((v) => v.path.join("/"))).toEqual(["", "0", "x/t", "x/t/a", "1", "x/t", "x/t/a"])
    }
  })
})
