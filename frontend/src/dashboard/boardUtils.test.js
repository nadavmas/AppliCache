import test from "node:test"
import assert from "node:assert/strict"

import {
  MATCH_COLUMN_IDS,
  createEmptyBoard,
  isMatchColumn,
  isMatchColumnId,
  isMatchScoreColumn,
  mergeMatchResponseIntoBoard,
} from "./boardUtils.js"

const baseColumns = [
  { id: "c-company", name: "Company" },
  { id: "c-desc", name: "Job Description" },
]

const buildBoard = () => ({
  id: "b-1",
  name: "Board",
  columns: baseColumns.map((c) => ({ ...c })),
  rows: [
    {
      id: "r-1",
      cells: { "c-company": "Acme", "c-desc": "long text" },
      pendingSave: false,
    },
    {
      id: "r-2",
      cells: { "c-company": "Globex", "c-desc": "other text" },
      pendingSave: false,
    },
  ],
  entriesEnabled: true,
  persisted: true,
  columnsLocked: true,
})

const canonicalMatchColumns = [
  { id: MATCH_COLUMN_IDS.score, name: "Match Grade" },
  { id: MATCH_COLUMN_IDS.strengths, name: "Strength Points" },
  { id: MATCH_COLUMN_IDS.weaknesses, name: "Weakness Points" },
]

const buildResponse = () => ({
  columns: [...baseColumns, ...canonicalMatchColumns],
  row: {
    id: "r-1",
    cells: {
      "c-company": "Acme",
      "c-desc": "long text",
      [MATCH_COLUMN_IDS.score]: "85%",
      [MATCH_COLUMN_IDS.strengths]: "• a\n• b\n• c",
      [MATCH_COLUMN_IDS.weaknesses]: "• x\n• y\n• z",
    },
    matchMeta: { resumeId: "res-1", fileName: "resume.pdf" },
  },
})

test("createEmptyBoard includes the default Job Description column", () => {
  const board = createEmptyBoard("Jobs")
  assert.deepEqual(
    board.columns.map((c) => c.name),
    ["Company", "Job Title", "Job Description", "Status"],
  )
})

test("mergeMatchResponseIntoBoard adopts the server columns and backfills every row", () => {
  const board = buildBoard()
  const merged = mergeMatchResponseIntoBoard(board, buildResponse())

  assert.equal(merged.columns.length, 5)
  assert.equal(merged.rows[1].cells[MATCH_COLUMN_IDS.score], "")
  assert.equal(merged.rows[1].cells[MATCH_COLUMN_IDS.strengths], "")
  assert.equal(merged.rows[1].cells["c-company"], "Globex")
})

test("mergeMatchResponseIntoBoard renders the canonical match labels", () => {
  const merged = mergeMatchResponseIntoBoard(buildBoard(), buildResponse())
  const names = merged.columns.map((c) => c.name)
  assert.ok(names.includes("Match Grade"))
  assert.ok(names.includes("Strength Points"))
  assert.ok(names.includes("Weakness Points"))
  assert.ok(!names.includes("Streangth Points"))
  assert.ok(!names.includes("ציון התאמה"))
})

test("mergeMatchResponseIntoBoard replaces only the analyzed row", () => {
  const board = buildBoard()
  const merged = mergeMatchResponseIntoBoard(board, buildResponse())

  assert.equal(merged.rows[0].cells[MATCH_COLUMN_IDS.score], "85%")
  assert.equal(merged.rows[0].pendingSave, false)
  assert.deepEqual(merged.rows[0].matchMeta, {
    resumeId: "res-1",
    fileName: "resume.pdf",
  })
  assert.equal(merged.rows[1].matchMeta, undefined)
})

test("mergeMatchResponseIntoBoard never mutates the input board", () => {
  const board = buildBoard()
  const snapshot = JSON.stringify(board)
  mergeMatchResponseIntoBoard(board, buildResponse())

  assert.equal(JSON.stringify(board), snapshot)
})

test("mergeMatchResponseIntoBoard is a no-op without a row in the response", () => {
  const board = buildBoard()
  assert.equal(mergeMatchResponseIntoBoard(board, { columns: [] }), board)
})

test("match columns stay identified by reserved id even with a legacy label", () => {
  const legacy = {
    id: MATCH_COLUMN_IDS.score,
    name: "ציון התאמה",
  }
  assert.equal(isMatchColumnId(legacy.id), true)
  assert.equal(isMatchColumn(legacy), true)
  assert.equal(isMatchScoreColumn(legacy), true)
})

test("adopted canonical and misspelled labels stay read-only match columns", () => {
  assert.equal(isMatchColumn({ id: "user-1", name: "Match Grade" }), true)
  assert.equal(isMatchColumn({ id: "user-2", name: "Strength Points" }), true)
  assert.equal(isMatchColumn({ id: "user-3", name: "Weakness Points" }), true)
  assert.equal(isMatchColumn({ id: "user-4", name: "Streangth Points" }), true)
  assert.equal(isMatchScoreColumn({ id: "user-1", name: "Match Grade" }), true)
  assert.equal(isMatchColumn({ id: "user-5", name: "Company" }), false)
  assert.equal(isMatchColumnId("user-1"), false)
})
