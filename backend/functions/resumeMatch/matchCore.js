/**
 * Pure helpers for POST /boards/{boardId}/entries/{rowId}/resume-match.
 * No AWS SDK, no OpenAI, no process.env — everything here is unit-testable.
 */

/**
 * Fixed column ids. Board columns cannot carry metadata (`sanitizeColumns` and
 * `normalizeColumnsFromPatchBody` both reduce a column to `{ id, name }`), so the
 * id itself is the marker. User columns always get `crypto.randomUUID()`, so these
 * literals cannot collide.
 */
const MATCH_COLUMN_IDS = {
  score: "applicache:match-score",
  strengths: "applicache:match-strengths",
  weaknesses: "applicache:match-weaknesses",
}

const MATCH_COLUMN_KEYS = ["score", "strengths", "weaknesses"]

/** Canonical visible labels for newly written match columns. */
const MATCH_COLUMN_NAMES = {
  [MATCH_COLUMN_IDS.score]: "Match Grade",
  [MATCH_COLUMN_IDS.strengths]: "Strength Points",
  [MATCH_COLUMN_IDS.weaknesses]: "Weakness Points",
}

/**
 * Adopt-by-name aliases, including Hebrew labels from the first release and the
 * misspelling "Streangth Points". Identity is still the reserved id when present;
 * these strings only reuse an existing user column so we do not duplicate it.
 */
const MATCH_COLUMN_NAME_ALIASES = {
  score: ["Match Grade", "ציון התאמה"],
  strengths: ["Strength Points", "נקודות חוזק", "Streangth Points"],
  weaknesses: ["Weakness Points", "נקודות חולשה"],
}

const MATCH_COLUMN_ID_SET = new Set(Object.values(MATCH_COLUMN_IDS))

const MATCH_COLUMN_LABEL_SET = new Set(
  Object.values(MATCH_COLUMN_NAME_ALIASES).flat(),
)

/** Same cap the boards Lambda enforces. */
const MAX_COLUMNS = 64

/** A bare URL is not evidence, and it invites the model to imagine a posting it cannot read. */
const isUrlColumnName = (name) => {
  const n = String(name ?? "").toLowerCase()
  return n.includes("url") || n.includes("link")
}

/**
 * Company / title / status identify the row; they are not a job posting.
 * Matching is exact after trim+case-fold so a custom "Requirements" column is
 * never treated as identity.
 */
const IDENTITY_COLUMN_NAMES = new Set([
  "company",
  "job title",
  "title",
  "status",
])

const normalizeColumnName = (name) =>
  String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")

const isIdentityColumnName = (name) =>
  IDENTITY_COLUMN_NAMES.has(normalizeColumnName(name))

const MIN_EVIDENCE_TOTAL_CHARS = 200
const MIN_EVIDENCE_LONGEST_VALUE_CHARS = 120
const MAX_BULLET_CHARS = 300

/**
 * Flatten a row into `name: value` lines the model can read.
 * Every non-match, non-URL cell is included (content, not the column title, is
 * the evidence). Identity fields still appear in the prompt as context, but
 * `longestDescriptiveChars` ignores them so Company/Title/Status alone cannot
 * pass the sufficiency gate.
 * @param {{ id: string, name: string }[]} columns
 * @param {Record<string, unknown>} cells
 * @returns {{
 *   text: string,
 *   totalChars: number,
 *   longestValueChars: number,
 *   longestDescriptiveChars: number,
 * }}
 */
function buildJobEvidence(columns, cells) {
  const lines = []
  let totalChars = 0
  let longestValueChars = 0
  let longestDescriptiveChars = 0
  const source = cells && typeof cells === "object" ? cells : {}

  for (const col of Array.isArray(columns) ? columns : []) {
    if (!col || typeof col !== "object") continue
    if (MATCH_COLUMN_ID_SET.has(col.id)) continue
    if (isUrlColumnName(col.name)) continue
    const raw = source[col.id]
    const value = raw == null ? "" : String(raw).trim()
    if (!value) continue
    const name = String(col.name ?? "").trim() || "Field"
    lines.push(`${name}: ${value}`)
    totalChars += value.length
    if (value.length > longestValueChars) longestValueChars = value.length
    if (
      !isIdentityColumnName(name) &&
      value.length > longestDescriptiveChars
    ) {
      longestDescriptiveChars = value.length
    }
  }

  return {
    text: lines.join("\n"),
    totalChars,
    longestValueChars,
    longestDescriptiveChars,
  }
}

/**
 * A row of Company / Job Title / Status cannot support an honest score, even
 * when those identity cells are long. Any other populated column (default
 * Job Description, or a custom requirements/notes field) can, as long as the
 * content itself is long enough.
 * @param {{ totalChars?: number, longestDescriptiveChars?: number, longestValueChars?: number }} evidence
 * @returns {boolean}
 */
function hasSufficientJobEvidence(evidence) {
  if (!evidence || typeof evidence !== "object") return false
  const descriptive =
    typeof evidence.longestDescriptiveChars === "number"
      ? evidence.longestDescriptiveChars
      : evidence.longestValueChars
  return (
    evidence.totalChars >= MIN_EVIDENCE_TOTAL_CHARS &&
    descriptive >= MIN_EVIDENCE_LONGEST_VALUE_CHARS
  )
}

const aliasNamesForKey = (key) => MATCH_COLUMN_NAME_ALIASES[key] ?? []

/**
 * Resolve the three target columns: reuse by reserved id (and normalize the
 * visible name), else adopt a column that already carries a canonical, legacy,
 * or misspelled label, else append. Idempotent across calls.
 * @param {{ id: string, name: string }[]} columns
 * @param {number} [maxColumns]
 * @returns {{ ok: true, columns: { id: string, name: string }[], columnIds: Record<string, string>, addedColumnIds: string[] }
 *   | { ok: false, code: "TOO_MANY_COLUMNS" }}
 */
function resolveMatchColumns(columns, maxColumns = MAX_COLUMNS) {
  const next = (Array.isArray(columns) ? columns : []).map((c) => ({
    id: String(c.id),
    name: String(c.name ?? ""),
  }))
  /** @type {Record<string, string>} */
  const columnIds = {}
  /** @type {string[]} */
  const addedColumnIds = []
  /** @type {Set<string>} */
  const claimedIds = new Set()

  for (const key of MATCH_COLUMN_KEYS) {
    const reservedId = MATCH_COLUMN_IDS[key]
    const displayName = MATCH_COLUMN_NAMES[reservedId]
    const aliases = aliasNamesForKey(key)

    const existingById = next.find((c) => c.id === reservedId)
    if (existingById) {
      existingById.name = displayName
      columnIds[key] = existingById.id
      claimedIds.add(existingById.id)
      continue
    }

    const existingByName = next.find((c) => {
      if (claimedIds.has(c.id) || MATCH_COLUMN_ID_SET.has(c.id)) return false
      return aliases.includes(c.name.trim())
    })
    if (existingByName) {
      existingByName.name = displayName
      columnIds[key] = existingByName.id
      claimedIds.add(existingByName.id)
      continue
    }

    if (next.length >= maxColumns) {
      return { ok: false, code: "TOO_MANY_COLUMNS" }
    }
    next.push({ id: reservedId, name: displayName })
    columnIds[key] = reservedId
    addedColumnIds.push(reservedId)
    claimedIds.add(reservedId)
  }

  return { ok: true, columns: next, columnIds, addedColumnIds }
}

/**
 * @param {{ matchScore: number, strengths: string[], missingRequirements: string[] }} result
 * @returns {{ score: string, strengths: string, weaknesses: string }}
 */
function formatMatchCells(result) {
  const bullets = (items) => items.map((item) => `• ${item}`).join("\n")
  return {
    score: `${result.matchScore}%`,
    strengths: bullets(result.strengths),
    weaknesses: bullets(result.missingRequirements),
  }
}

/**
 * Write the match into the target row and backfill new column ids across every row,
 * so `normalizeCellsForBoard` still passes for later dashboard and extension edits.
 * @param {unknown[]} rows
 * @param {string} rowId
 * @param {Record<string, string>} columnIds
 * @param {{ score: string, strengths: string, weaknesses: string }} formatted
 * @param {{ addedColumnIds?: string[], now?: string, matchMeta?: object }} [options]
 * @returns {{ ok: boolean, rows: unknown[] }}
 */
function applyMatchToRows(rows, rowId, columnIds, formatted, options = {}) {
  const { addedColumnIds = [], now, matchMeta } = options
  let found = false

  const nextRows = (Array.isArray(rows) ? rows : []).map((row) => {
    if (!row || typeof row !== "object") return row
    const cells =
      row.cells && typeof row.cells === "object" && !Array.isArray(row.cells)
        ? { ...row.cells }
        : {}
    for (const id of addedColumnIds) {
      if (cells[id] === undefined) cells[id] = ""
    }

    const rid =
      typeof row.rowId === "string"
        ? row.rowId
        : typeof row.id === "string"
          ? row.id
          : null
    if (rid !== rowId) return { ...row, cells }

    found = true
    cells[columnIds.score] = formatted.score
    cells[columnIds.strengths] = formatted.strengths
    cells[columnIds.weaknesses] = formatted.weaknesses
    const updated = { ...row, cells }
    if (now) updated.updatedAt = now
    if (matchMeta) updated.matchMeta = matchMeta
    return updated
  })

  return { ok: found, rows: nextRows }
}

/**
 * @param {unknown} value
 * @returns {string[] | null}
 */
function normalizeBulletList(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  const out = []
  for (const item of value) {
    if (typeof item !== "string") return null
    const trimmed = item.trim()
    if (!trimmed) return null
    if (trimmed.length > MAX_BULLET_CHARS) return null
    out.push(trimmed)
  }
  return out
}

/**
 * The authority on the model output, independent of what the JSON schema enforced.
 * Does not coerce malformed payloads into a success (no truncation, no extra keys
 * dropped, no string-to-int conversion).
 * @param {unknown} raw
 * @returns {{ ok: true, result: { matchScore: number, strengths: string[], missingRequirements: string[] } } | { ok: false }}
 */
function validateMatchResult(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false }

  const allowedKeys = new Set(["matchScore", "strengths", "missingRequirements"])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) return { ok: false }
  }

  const { matchScore } = raw
  if (
    typeof matchScore !== "number" ||
    !Number.isInteger(matchScore) ||
    matchScore < 0 ||
    matchScore > 100
  ) {
    return { ok: false }
  }

  const strengths = normalizeBulletList(raw.strengths)
  if (!strengths) return { ok: false }
  const missingRequirements = normalizeBulletList(raw.missingRequirements)
  if (!missingRequirements) return { ok: false }

  return { ok: true, result: { matchScore, strengths, missingRequirements } }
}

module.exports = {
  MATCH_COLUMN_IDS,
  MATCH_COLUMN_NAMES,
  MATCH_COLUMN_NAME_ALIASES,
  MATCH_COLUMN_LABEL_SET,
  MAX_COLUMNS,
  MAX_BULLET_CHARS,
  MIN_EVIDENCE_TOTAL_CHARS,
  MIN_EVIDENCE_LONGEST_VALUE_CHARS,
  isIdentityColumnName,
  buildJobEvidence,
  hasSufficientJobEvidence,
  resolveMatchColumns,
  formatMatchCells,
  applyMatchToRows,
  validateMatchResult,
}
