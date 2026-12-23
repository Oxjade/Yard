import assert from "node:assert/strict"
import { test } from "node:test"
import { csvCell, csvOf } from "./csv"

test("csv: text that starts like a formula is defused, numbers are not", () => {
  for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1"]) assert.ok(csvCell(bad).replace(/^"/, "").startsWith("'"), JSON.stringify(bad))
  assert.equal(csvCell(-3), "-3")
  assert.equal(csvCell("silver ring"), "silver ring")
  assert.equal(csvCell(null), "")
})

test("csv: quotes, commas and line breaks stay in their cell", () => {
  assert.equal(csvOf(["a", "b"], [['say "hi", all', "one\ntwo"], [1, null]]), 'a,b\r\n"say ""hi"", all","one\ntwo"\r\n1,\r\n')
})
