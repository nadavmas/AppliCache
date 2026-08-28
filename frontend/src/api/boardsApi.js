import { fetchAuthSession } from "aws-amplify/auth"

const getBaseUrl = () => {
  const raw = import.meta.env.VITE_API_URL
  if (!raw || typeof raw !== "string") return null
  return raw.replace(/\/$/, "")
}

export const isBoardsApiConfigured = () => Boolean(getBaseUrl())

const getIdToken = async () => {
  const session = await fetchAuthSession()
  const token = session.tokens?.idToken
  if (!token) return null
  return typeof token.toString === "function" ? token.toString() : String(token)
}

const parseErrorBody = async (res) => {
  try {
    const data = await res.json()
    if (data && typeof data.message === "string") return data.message
  } catch {
    // ignore
  }
  return `Request failed (${res.status})`
}

// CORS + Cognito: browser sends preflight for Authorization / Content-Type; GET only needs Authorization (Bearer id token)
/**
 * @returns {Promise<{
 *   boards: Array<{
 *     boardId: string,
 *     boardName: string,
 *     entityType?: string,
 *     createdAt: string,
 *     updatedAt: string,
 *     columns: Array<{ id: string, name: string }>,
 *     rows: Array<{ id: string, cells: Record<string, string> }>,
 *   }>,
 * }>}
 */
export const listBoards = async () => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const res = await fetch(`${base}/boards`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

/**
 * Fetch one board by id (full columns and rows from DynamoDB).
 * @returns {Promise<{
 *   boardId: string,
 *   boardName: string,
 *   entityType?: string,
 *   createdAt: string,
 *   updatedAt: string,
 *   columns: Array<{ id: string, name: string }>,
 *   rows: Array<{ id: string, cells: Record<string, string> }>,
 * }>}
 */
export const getBoard = async (boardId) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const pathId = encodeURIComponent(boardId)
  const res = await fetch(`${base}/boards/${pathId}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Table not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

// POST: Authorization + Content-Type: application/json (triggers preflight; API must allow OPTIONS without auth — see SAM AddDefaultAuthorizersToCorsPreflight)
/**
 * @param {string} boardName
 * @param {Array<{ id: string, name: string }>} [columns] When provided (e.g. from a draft), persisted to DynamoDB; otherwise the API uses its default three columns.
 * @returns {Promise<{
 *   boardId: string,
 *   boardName: string,
 *   entityType: string,
 *   createdAt: string,
 *   updatedAt: string,
 *   columns: Array<{ id: string, name: string }>,
 *   rows: Array<{ id: string, cells: Record<string, string> }>,
 * }>}
 */
export const createBoard = async (boardName, columns) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const body =
    Array.isArray(columns) && columns.length > 0
      ? {
          boardName,
          columns: columns.map((c) => ({
            id: String(c.id),
            name: String(c.name ?? ""),
          })),
        }
      : { boardName }
  const res = await fetch(`${base}/boards`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

/**
 * Update board metadata (name and columns).
 * @param {string} boardId
 * @param {{ boardName: string, columns: Array<{ id: string, name: string }> }} boardData
 * @returns {Promise<{
 *   boardId: string,
 *   boardName: string,
 *   entityType?: string,
 *   createdAt: string,
 *   updatedAt: string,
 *   columns: Array<{ id: string, name: string }>,
 *   rows: Array<{ id: string, cells: Record<string, string> }>,
 * }>}
 */
export const updateBoard = async (boardId, boardData) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const pathId = encodeURIComponent(boardId)
  const res = await fetch(`${base}/boards/${pathId}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      boardName: boardData.boardName,
      columns: boardData.columns.map((c) => ({
        id: String(c.id),
        name: String(c.name ?? ""),
      })),
    }),
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Table not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

/**
 * Delete a persisted board and all its entries (single DynamoDB item).
 * @param {string} boardId
 * @returns {Promise<void>}
 */
export const deleteBoard = async (boardId) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const pathId = encodeURIComponent(boardId)
  const res = await fetch(`${base}/boards/${pathId}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Board not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  if (res.status === 204) {
    return
  }
  const text = await res.text()
  if (!text?.trim()) {
    return
  }
  try {
    return JSON.parse(text)
  } catch {
    return
  }
}

/**
 * Append a row entry to a persisted board (DynamoDB list_append).
 * @param {string} boardId
 * @param {{ cells: Record<string, string> }} entryData
 * @returns {Promise<{
 *   row: { id: string, cells: Record<string, string>, createdAt: string, updatedAt: string },
 *   updatedAt: string,
 * }>}
 */
export const addBoardEntry = async (boardId, entryData) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const pathId = encodeURIComponent(boardId)
  const res = await fetch(`${base}/boards/${pathId}/entries`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ cells: entryData.cells }),
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Table not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

/**
 * Update an existing row on a board (PATCH).
 * @param {string} boardId
 * @param {string} rowId
 * @param {{ cells: Record<string, string> }} entryData
 * @returns {Promise<{
 *   row: { id: string, cells: Record<string, string>, createdAt: string, updatedAt: string },
 *   updatedAt: string,
 * }>}
 */
export const updateBoardEntry = async (boardId, rowId, entryData) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const b = encodeURIComponent(boardId)
  const r = encodeURIComponent(rowId)
  const res = await fetch(`${base}/boards/${b}/entries/${r}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ cells: entryData.cells }),
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Table or entry not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}

/**
 * Error thrown by checkResumeMatch: carries the stable server `code` so the caller
 * can map it to a user-facing message.
 */
class ResumeMatchError extends Error {
  constructor(message, code) {
    super(message)
    this.name = "ResumeMatchError"
    this.code = code
  }
}

const parseErrorPayload = async (res) => {
  try {
    const data = await res.json()
    const message =
      data && typeof data.message === "string" ? data.message : ""
    const code = data && typeof data.code === "string" ? data.code : ""
    if (message) return { message, code }
  } catch {
    // ignore
  }
  return { message: `Request failed (${res.status})`, code: "" }
}

/**
 * Score a saved row against a processed resume; the server writes the result into
 * three reserved board columns and returns the full post-write columns and row.
 * @param {string} boardId
 * @param {string} rowId
 * @param {string} resumeId
 * @returns {Promise<{
 *   boardId: string,
 *   updatedAt: string,
 *   columns: Array<{ id: string, name: string }>,
 *   row: { id: string, cells: Record<string, string>, createdAt?: string, updatedAt?: string, matchMeta?: object },
 *   match: {
 *     matchScore: number,
 *     strengths: string[],
 *     missingRequirements: string[],
 *     resumeId: string,
 *     fileName: string,
 *     analyzedAt: string,
 *   },
 *   matchColumnIds: { score: string, strengths: string, weaknesses: string },
 * }>}
 */
export const checkResumeMatch = async (boardId, rowId, resumeId) => {
  const base = getBaseUrl()
  if (!base) {
    throw new ResumeMatchError("VITE_API_URL is not set", "SERVER_ERROR")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new ResumeMatchError("Not signed in", "UNAUTHORIZED")
  }
  const b = encodeURIComponent(boardId)
  const r = encodeURIComponent(rowId)
  const res = await fetch(`${base}/boards/${b}/entries/${r}/resume-match`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ resumeId }),
  })
  if (res.status === 401) {
    throw new ResumeMatchError(
      "Session expired. Please sign in again.",
      "UNAUTHORIZED",
    )
  }
  if (!res.ok) {
    const { message, code } = await parseErrorPayload(res)
    throw new ResumeMatchError(message, code)
  }
  return res.json()
}

/**
 * Remove a row from a board (DELETE).
 * @param {string} boardId
 * @param {string} rowId
 * @returns {Promise<{ updatedAt: string }>}
 */
export const deleteBoardEntry = async (boardId, rowId) => {
  const base = getBaseUrl()
  if (!base) {
    throw new Error("VITE_API_URL is not set")
  }
  const idToken = await getIdToken()
  if (!idToken) {
    throw new Error("Not signed in")
  }
  const b = encodeURIComponent(boardId)
  const r = encodeURIComponent(rowId)
  const res = await fetch(`${base}/boards/${b}/entries/${r}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  })
  if (res.status === 401) {
    throw new Error("Session expired. Please sign in again.")
  }
  if (res.status === 404) {
    throw new Error("Table or entry not found.")
  }
  if (!res.ok) {
    throw new Error(await parseErrorBody(res))
  }
  return res.json()
}
