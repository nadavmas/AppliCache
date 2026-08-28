/** @typedef {{ id: string, name: string }} Column */
/** @typedef {{ id: string, cells: Record<string, string>, pendingSave?: boolean, matchMeta?: object }} Row */
/** @typedef {{
 *   id: string,
 *   name: string,
 *   columns: Column[],
 *   rows: Row[],
 *   entriesEnabled: boolean,
 *   persisted: boolean,
 *   columnsLocked: boolean,
 * }} Board */

const newId = () => crypto.randomUUID()

/**
 * Reserved column ids written by POST /boards/{boardId}/entries/{rowId}/resume-match.
 * Mirrors MATCH_COLUMN_IDS in backend/functions/resumeMatch/matchCore.js.
 */
export const MATCH_COLUMN_IDS = {
  score: "applicache:match-score",
  strengths: "applicache:match-strengths",
  weaknesses: "applicache:match-weaknesses",
}

const MATCH_COLUMN_ID_SET = new Set(Object.values(MATCH_COLUMN_IDS))

/** Canonical labels plus legacy/misspelled names the backend may adopt. */
const MATCH_COLUMN_LABEL_SET = new Set([
  "Match Grade",
  "Strength Points",
  "Weakness Points",
  "ציון התאמה",
  "נקודות חוזק",
  "נקודות חולשה",
  "Streangth Points",
])

const MATCH_SCORE_LABEL_SET = new Set(["Match Grade", "ציון התאמה"])

/**
 * @param {string} columnId
 * @returns {boolean}
 */
export const isMatchColumnId = (columnId) => MATCH_COLUMN_ID_SET.has(columnId)

/**
 * Reserved ids are the primary identity. Adopted user columns (canonical or
 * legacy labels) are also treated as match columns so they stay read-only.
 * @param {{ id?: string, name?: string } | null | undefined} column
 * @returns {boolean}
 */
export const isMatchColumn = (column) => {
  if (!column || typeof column !== "object") return false
  if (isMatchColumnId(column.id)) return true
  return MATCH_COLUMN_LABEL_SET.has(String(column.name ?? "").trim())
}

/**
 * @param {string} columnId
 * @returns {boolean}
 */
export const isMatchScoreColumnId = (columnId) =>
  columnId === MATCH_COLUMN_IDS.score

/**
 * @param {{ id?: string, name?: string } | null | undefined} column
 * @returns {boolean}
 */
export const isMatchScoreColumn = (column) => {
  if (!column || typeof column !== "object") return false
  if (isMatchScoreColumnId(column.id)) return true
  return MATCH_SCORE_LABEL_SET.has(String(column.name ?? "").trim())
}

/** Mirrors DEFAULT_COLUMN_NAMES in backend/functions/boards/index.js */
const DEFAULT_COLUMN_NAMES = [
  "Company",
  "Job Title",
  "Job Description",
  "Status",
]

/**
 * @param {string} name
 * @returns {Board}
 */
export const createEmptyBoard = (name) => {
  const columns = DEFAULT_COLUMN_NAMES.map((colName) => ({
    id: newId(),
    name: colName,
  }))
  return {
    id: newId(),
    name,
    columns,
    rows: [],
    entriesEnabled: false,
    persisted: false,
    columnsLocked: true,
  }
}

/**
 * @param {unknown} raw
 * @returns {Column[]}
 */
const normalizeColumns = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_COLUMN_NAMES.map((colName) => ({
      id: newId(),
      name: colName,
    }))
  }
  const mapped = raw
    .map((c) => {
      if (!c || typeof c !== "object") return null
      const id =
        c.id != null && String(c.id).trim() !== ""
          ? String(c.id).trim()
          : ""
      const name = c.name != null ? String(c.name).trim() : ""
      if (!id) return null
      return { id, name: name || "Column" }
    })
    .filter(Boolean)
  if (mapped.length === 0) {
    return DEFAULT_COLUMN_NAMES.map((colName) => ({
      id: newId(),
      name: colName,
    }))
  }
  return mapped
}

/**
 * @param {unknown} raw
 * @param {Column[]} columns
 * @returns {Row[]}
 */
const normalizeRows = (raw, columns) => {
  if (!Array.isArray(raw)) return []
  return raw.map((r) => {
    if (!r || typeof r !== "object") {
      return {
        id: newId(),
        cells: Object.fromEntries(columns.map((c) => [c.id, ""])),
        pendingSave: false,
      }
    }
    const id = typeof r.id === "string" && r.id ? r.id : newId()
    let cells = {}
    if (
      r.cells &&
      typeof r.cells === "object" &&
      !Array.isArray(r.cells)
    ) {
      cells = { ...r.cells }
    } else {
      cells = Object.fromEntries(columns.map((c) => [c.id, ""]))
    }
    for (const c of columns) {
      if (cells[c.id] === undefined) cells[c.id] = ""
    }
    const row = { id, cells, pendingSave: false }
    if (r.matchMeta && typeof r.matchMeta === "object") {
      row.matchMeta = r.matchMeta
    }
    return row
  })
}

/**
 * Build a client Board from API payload (preserves server boardId and column ids).
 * @param {{
 *   boardId: string,
 *   boardName: string,
 *   columns?: Array<{ id?: string, name?: string }>,
 *   rows?: Array<{ id?: string, cells?: Record<string, string> }>,
 * }} server
 * @returns {Board}
 */
export const boardFromServer = (server) => {
  const boardId = server.boardId
  const boardName = server.boardName ?? ""
  const columns = normalizeColumns(server.columns)
  const rows = normalizeRows(server.rows, columns)
  const hasEntries = rows.length > 0
  return {
    id: boardId,
    name: boardName,
    columns,
    rows,
    entriesEnabled: hasEntries,
    persisted: true,
    columnsLocked: true,
  }
}

/**
 * @param {Board} board
 * @param {string} columnName
 * @returns {Board}
 */
export const addColumnToBoard = (board, columnName) => {
  const col = { id: newId(), name: columnName }
  const nextRows = board.rows.map((row) => ({
    ...row,
    cells: { ...row.cells, [col.id]: "" },
  }))
  return {
    ...board,
    columns: [...board.columns, col],
    rows: nextRows,
  }
}

/**
 * @param {Board} board
 * @returns {Board}
 */
export const addRowToBoard = (board) => {
  const cells = Object.fromEntries(
    board.columns.map((c) => [c.id, ""]),
  )
  const row = { id: newId(), cells, pendingSave: true }
  return {
    ...board,
    rows: [...board.rows, row],
  }
}

/**
 * @param {Board} board
 * @param {string} rowId
 * @param {string} columnId
 * @param {string} value
 * @returns {Board}
 */
export const updateCell = (board, rowId, columnId, value) => ({
  ...board,
  rows: board.rows.map((row) =>
    row.id !== rowId
      ? row
      : {
          ...row,
          cells: { ...row.cells, [columnId]: value },
        },
  ),
})

/**
 * Apply a resume-match response to the board it came from: adopt the server's column
 * list, backfill blanks for any column the server appended, and replace the analyzed
 * row. Never mutates the input board.
 * @param {Board} board
 * @param {{
 *   columns: Array<{ id?: string, name?: string }>,
 *   row: { id: string, cells: Record<string, string>, matchMeta?: object },
 * }} response
 * @returns {Board}
 */
export const mergeMatchResponseIntoBoard = (board, response) => {
  if (!board || !response?.row?.id) return board

  const columns = normalizeColumns(response.columns)
  const rows = board.rows.map((row) => {
    const cells = { ...row.cells }
    for (const col of columns) {
      if (cells[col.id] === undefined) cells[col.id] = ""
    }
    if (row.id !== response.row.id) return { ...row, cells }
    const next = {
      ...row,
      cells: { ...response.row.cells },
      pendingSave: false,
    }
    if (response.row.matchMeta && typeof response.row.matchMeta === "object") {
      next.matchMeta = response.row.matchMeta
    }
    return next
  })

  return { ...board, columns, rows }
}

/** Shown when Save is blocked because every cell is blank (add or edit entry). */
export const ENTRY_SAVE_REQUIRES_FILLED_FIELD_MESSAGE =
  "At least one field must be filled in."

/**
 * True if at least one cell has non-whitespace content (save validation).
 * @param {Record<string, string>} cells
 * @returns {boolean}
 */
export const entryCellsHaveAtLeastOneFilledValue = (cells) => {
  if (!cells || typeof cells !== "object") return false
  return Object.values(cells).some(
    (v) => typeof v === "string" && v.trim().length > 0,
  )
}
