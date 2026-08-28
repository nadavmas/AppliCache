const test = require("node:test")
const assert = require("node:assert/strict")

const {
  MATCH_COLUMN_IDS,
  MATCH_COLUMN_NAMES,
  applyMatchToRows,
  buildJobEvidence,
  formatMatchCells,
  hasSufficientJobEvidence,
  resolveMatchColumns,
  validateMatchResult,
  MAX_BULLET_CHARS,
} = require("./matchCore")

const longDescription = "We are looking for a senior engineer. ".repeat(10)

const baseColumns = [
  { id: "c-company", name: "Company" },
  { id: "c-title", name: "Job Title" },
  { id: "c-desc", name: "Job Description" },
  { id: "c-status", name: "Status" },
]

test("buildJobEvidence skips match columns, url columns and blanks", () => {
  const columns = [
    ...baseColumns,
    { id: "c-url", name: "Job URL" },
    { id: "c-link", name: "Posting Link" },
    { id: MATCH_COLUMN_IDS.score, name: "Match Grade" },
    { id: MATCH_COLUMN_IDS.strengths, name: "Strength Points" },
    { id: "c-empty", name: "Notes" },
  ]
  const cells = {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-desc": longDescription,
    "c-status": "Applied",
    "c-url": "https://example.com/job",
    "c-link": "https://example.com/apply",
    [MATCH_COLUMN_IDS.score]: "85%",
    [MATCH_COLUMN_IDS.strengths]: "• a\n• b\n• c",
    "c-empty": "   ",
  }

  const evidence = buildJobEvidence(columns, cells)

  assert.ok(evidence.text.includes("Company: Acme"))
  assert.ok(evidence.text.includes("Job Description:"))
  assert.ok(!evidence.text.includes("https://example.com"))
  assert.ok(!evidence.text.includes("85%"))
  assert.ok(!evidence.text.includes("Notes:"))
  assert.equal(evidence.longestValueChars, longDescription.trim().length)
  assert.equal(evidence.longestDescriptiveChars, longDescription.trim().length)
})

test("a new board with the default Job Description column can supply evidence", () => {
  const evidence = buildJobEvidence(baseColumns, {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-desc": longDescription,
    "c-status": "Applied",
  })
  assert.equal(hasSufficientJobEvidence(evidence), true)
  assert.ok(evidence.text.includes("Job Description:"))
})

test("an existing board with a populated custom requirements column is sufficient", () => {
  const columns = [
    { id: "c-company", name: "Company" },
    { id: "c-title", name: "Job Title" },
    { id: "c-status", name: "Status" },
    { id: "c-req", name: "Requirements" },
  ]
  const evidence = buildJobEvidence(columns, {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-status": "Applied",
    "c-req": longDescription,
  })
  assert.equal(hasSufficientJobEvidence(evidence), true)
  assert.ok(evidence.text.includes("Requirements:"))
})

test("company, title, and status alone are never sufficient, even if long", () => {
  const longCompany = "Acme Worldwide ".repeat(20)
  const evidence = buildJobEvidence(baseColumns, {
    "c-company": longCompany,
    "c-title": "Backend Engineer",
    "c-desc": "",
    "c-status": "Applied",
  })
  assert.equal(hasSufficientJobEvidence(evidence), false)
  assert.equal(evidence.longestDescriptiveChars, 0)
})

test("a description column that is blank or whitespace-only is insufficient", () => {
  const blank = buildJobEvidence(baseColumns, {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-desc": "   \n\t  ",
    "c-status": "Applied",
  })
  assert.equal(hasSufficientJobEvidence(blank), false)
  assert.ok(!blank.text.includes("Job Description:"))
})

test("hasSufficientJobEvidence rejects a three-field row and accepts a description", () => {
  const thin = buildJobEvidence(baseColumns, {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-desc": "",
    "c-status": "Applied",
  })
  assert.equal(hasSufficientJobEvidence(thin), false)

  const rich = buildJobEvidence(baseColumns, {
    "c-company": "Acme",
    "c-title": "Backend Engineer",
    "c-desc": longDescription,
    "c-status": "Applied",
  })
  assert.equal(hasSufficientJobEvidence(rich), true)
})

test("resolveMatchColumns creates the three canonical columns once and is idempotent", () => {
  const first = resolveMatchColumns(baseColumns)
  assert.equal(first.ok, true)
  assert.equal(first.columns.length, 7)
  assert.deepEqual(first.addedColumnIds, [
    MATCH_COLUMN_IDS.score,
    MATCH_COLUMN_IDS.strengths,
    MATCH_COLUMN_IDS.weaknesses,
  ])
  assert.equal(
    first.columns.find((c) => c.id === MATCH_COLUMN_IDS.score).name,
    "Match Grade",
  )
  assert.equal(
    first.columns.find((c) => c.id === MATCH_COLUMN_IDS.strengths).name,
    "Strength Points",
  )
  assert.equal(
    first.columns.find((c) => c.id === MATCH_COLUMN_IDS.weaknesses).name,
    "Weakness Points",
  )

  const second = resolveMatchColumns(first.columns)
  const third = resolveMatchColumns(second.columns)
  assert.equal(second.columns.length, 7)
  assert.equal(third.columns.length, 7)
  assert.deepEqual(third.columnIds, first.columnIds)
  assert.deepEqual(third.addedColumnIds, [])
})

test("resolveMatchColumns normalizes reserved ids that still have legacy labels", () => {
  const columns = [
    ...baseColumns,
    { id: MATCH_COLUMN_IDS.score, name: "ציון התאמה" },
    { id: MATCH_COLUMN_IDS.strengths, name: "נקודות חוזק" },
    { id: MATCH_COLUMN_IDS.weaknesses, name: "נקודות חולשה" },
  ]
  const resolved = resolveMatchColumns(columns)

  assert.deepEqual(resolved.addedColumnIds, [])
  assert.equal(resolved.columnIds.score, MATCH_COLUMN_IDS.score)
  assert.equal(
    resolved.columns.find((c) => c.id === MATCH_COLUMN_IDS.score).name,
    "Match Grade",
  )
  assert.equal(
    resolved.columns.find((c) => c.id === MATCH_COLUMN_IDS.strengths).name,
    "Strength Points",
  )
  assert.equal(
    resolved.columns.find((c) => c.id === MATCH_COLUMN_IDS.weaknesses).name,
    "Weakness Points",
  )
  assert.equal(
    resolved.columns.filter((c) => c.id === MATCH_COLUMN_IDS.score).length,
    1,
  )
})

test("resolveMatchColumns adopts a user-created canonical label", () => {
  const columns = [...baseColumns, { id: "user-made", name: "Match Grade" }]
  const resolved = resolveMatchColumns(columns)

  assert.equal(resolved.columnIds.score, "user-made")
  assert.equal(resolved.columns.length, 7)
  assert.equal(
    resolved.columns.filter((c) => c.name === "Match Grade").length,
    1,
  )
  assert.equal(
    resolved.columns.find((c) => c.id === "user-made").name,
    "Match Grade",
  )
})

test("resolveMatchColumns adopts the misspelled Streangth Points label and canonicalizes it", () => {
  const columns = [
    ...baseColumns,
    { id: "user-str", name: "Streangth Points" },
  ]
  const resolved = resolveMatchColumns(columns)

  assert.equal(resolved.columnIds.strengths, "user-str")
  assert.equal(
    resolved.columns.find((c) => c.id === "user-str").name,
    "Strength Points",
  )
  assert.equal(
    resolved.columns.filter((c) => c.name === "Streangth Points").length,
    0,
  )
})

test("resolveMatchColumns prefers the reserved id when a legacy label also exists", () => {
  const columns = [
    ...baseColumns,
    { id: MATCH_COLUMN_IDS.score, name: "ציון התאמה" },
    { id: "user-grade", name: "Match Grade" },
  ]
  const resolved = resolveMatchColumns(columns)

  assert.equal(resolved.columnIds.score, MATCH_COLUMN_IDS.score)
  assert.equal(
    resolved.columns.find((c) => c.id === MATCH_COLUMN_IDS.score).name,
    "Match Grade",
  )
  assert.equal(
    resolved.columns.find((c) => c.id === "user-grade").id,
    "user-grade",
  )
})

test("resolveMatchColumns refuses to exceed the column cap", () => {
  const columns = Array.from({ length: 64 }, (_, i) => ({
    id: `c-${i}`,
    name: `Column ${i}`,
  }))
  assert.deepEqual(resolveMatchColumns(columns), {
    ok: false,
    code: "TOO_MANY_COLUMNS",
  })
})

test("applyMatchToRows backfills every row and replaces only the target", () => {
  const resolved = resolveMatchColumns(baseColumns)
  const formatted = formatMatchCells({
    matchScore: 85,
    strengths: ["a", "b", "c"],
    missingRequirements: ["x", "y", "z"],
  })
  const rows = [
    {
      rowId: "r-1",
      cells: { "c-company": "Acme" },
      createdAt: "2026-08-01T10:00:00.000Z",
      updatedAt: "2026-08-01T10:00:00.000Z",
    },
    { rowId: "r-2", cells: { "c-company": "Globex" } },
  ]

  const applied = applyMatchToRows(rows, "r-1", resolved.columnIds, formatted, {
    addedColumnIds: resolved.addedColumnIds,
    now: "2026-08-28T09:15:00.000Z",
    matchMeta: { resumeId: "res-1" },
  })

  assert.equal(applied.ok, true)
  assert.equal(applied.rows[0].createdAt, "2026-08-01T10:00:00.000Z")
  assert.equal(applied.rows[0].updatedAt, "2026-08-28T09:15:00.000Z")
  assert.equal(applied.rows[0].cells[MATCH_COLUMN_IDS.score], "85%")
  assert.equal(
    applied.rows[0].cells[MATCH_COLUMN_IDS.strengths],
    "• a\n• b\n• c",
  )
  assert.deepEqual(applied.rows[0].matchMeta, { resumeId: "res-1" })
  assert.equal(applied.rows[1].cells[MATCH_COLUMN_IDS.score], "")
  assert.equal(applied.rows[1].matchMeta, undefined)
  assert.equal(applied.rows[1].updatedAt, undefined)
})

test("applyMatchToRows reports a missing target row", () => {
  const resolved = resolveMatchColumns(baseColumns)
  const formatted = formatMatchCells({
    matchScore: 1,
    strengths: ["a", "b", "c"],
    missingRequirements: ["x", "y", "z"],
  })
  const applied = applyMatchToRows([], "r-1", resolved.columnIds, formatted)
  assert.equal(applied.ok, false)
})

test("validateMatchResult accepts a well-formed result", () => {
  const validated = validateMatchResult({
    matchScore: 0,
    strengths: ["a", "b", "c"],
    missingRequirements: ["x", "y", "z"],
  })
  assert.equal(validated.ok, true)
  assert.deepEqual(validated.result.strengths, ["a", "b", "c"])
})

test("validateMatchResult rejects malformed results", () => {
  const valid = {
    matchScore: 50,
    strengths: ["a", "b", "c"],
    missingRequirements: ["x", "y", "z"],
  }
  const cases = [
    { ...valid, matchScore: 101 },
    { ...valid, matchScore: -1 },
    { ...valid, matchScore: 50.5 },
    { ...valid, matchScore: "50" },
    { ...valid, strengths: ["a", "b"] },
    { ...valid, strengths: ["a", "b", "c", "d"] },
    { ...valid, strengths: ["a", "  ", "c"] },
    { ...valid, strengths: ["a", "s".repeat(MAX_BULLET_CHARS + 1), "c"] },
    { ...valid, missingRequirements: ["x", 2, "z"] },
    { ...valid, extra: true },
    { matchScore: 50, strengths: ["a", "b", "c"] },
    null,
    [],
  ]
  for (const input of cases) {
    assert.equal(validateMatchResult(input).ok, false, JSON.stringify(input))
  }
})

test("MATCH_COLUMN_NAMES stay on the canonical English labels", () => {
  assert.deepEqual(MATCH_COLUMN_NAMES, {
    [MATCH_COLUMN_IDS.score]: "Match Grade",
    [MATCH_COLUMN_IDS.strengths]: "Strength Points",
    [MATCH_COLUMN_IDS.weaknesses]: "Weakness Points",
  })
})
