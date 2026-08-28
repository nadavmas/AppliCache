const {
  DynamoDBClient,
  GetItemCommand,
  UpdateItemCommand,
} = require("@aws-sdk/client-dynamodb")
const { marshall, unmarshall } = require("@aws-sdk/util-dynamodb")
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3")
const { analyzeMatch, createMatchBudget } = require("./openaiMatch")
const {
  applyMatchToRows,
  buildJobEvidence,
  formatMatchCells,
  hasSufficientJobEvidence,
  resolveMatchColumns,
} = require("./matchCore")

const dynamo = new DynamoDBClient({})
const s3 = new S3Client({})

const CORS_ALLOW_HEADERS =
  "Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token"
const CORS_ALLOW_METHODS = "OPTIONS,GET,POST,PATCH,DELETE"

/** @type {string[] | null} */
let memoCorsAllowedOrigins = null

function normalizeOrigin(value) {
  return String(value ?? "")
    .trim()
    .replace(/\/+$/, "")
}

function getCorsAllowedOriginsList() {
  if (memoCorsAllowedOrigins != null) return memoCorsAllowedOrigins
  const raw = process.env.CORS_ALLOWED_ORIGINS ?? ""
  memoCorsAllowedOrigins = raw
    .split(",")
    .map((s) => normalizeOrigin(s))
    .filter(Boolean)
  return memoCorsAllowedOrigins
}

/**
 * @param {{ headers?: Record<string, string | undefined> }} event
 * @returns {string | null}
 */
function resolveAllowedOrigin(event) {
  const allowed = getCorsAllowedOriginsList()
  if (allowed.length === 0) return null
  const raw = event.headers?.Origin ?? event.headers?.origin ?? ""
  const norm = normalizeOrigin(raw)
  if (!norm) return null
  return allowed.some((a) => normalizeOrigin(a) === norm) ? norm : null
}

/**
 * @param {{ headers?: Record<string, string | undefined> }} event
 */
function buildCorsHeaders(event) {
  const acao = resolveAllowedOrigin(event)
  /** @type {Record<string, string>} */
  const h = {
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
  }
  if (acao) h["Access-Control-Allow-Origin"] = acao
  return h
}

const getSub = (event) =>
  event.requestContext?.authorizer?.claims?.sub ?? null

const getHttpMethod = (event) => {
  if (event.httpMethod) return String(event.httpMethod).toUpperCase()
  return event.requestContext?.http?.method?.toUpperCase() ?? ""
}

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const RESUME_TEXT_MAX_CHARS = 15000
const RESUME_TEXT_MIN_CHARS = 200
const JOB_EVIDENCE_MAX_CHARS = 8000
const MAX_WRITE_RETRIES = 2

/** Same shape as `sanitizeColumns` in the boards Lambda. */
const sanitizeColumns = (raw) => {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const c of raw) {
    if (!c || typeof c !== "object") continue
    const id = c.id != null ? String(c.id).trim() : ""
    const name = c.name != null ? String(c.name).trim() : ""
    if (!id) continue
    out.push({ id, name: name || "Column" })
  }
  return out
}

const rowIdOf = (row) => {
  if (!row || typeof row !== "object") return null
  if (typeof row.rowId === "string") return row.rowId
  if (typeof row.id === "string") return row.id
  return null
}

const findRow = (rows, rowId) =>
  (Array.isArray(rows) ? rows : []).find((r) => rowIdOf(r) === rowId) ?? null

const mapRowForApi = (row) => {
  const id = rowIdOf(row)
  const cells =
    row?.cells && typeof row.cells === "object" && !Array.isArray(row.cells)
      ? row.cells
      : {}
  const dto = { id, cells }
  if (typeof row?.createdAt === "string") dto.createdAt = row.createdAt
  if (typeof row?.updatedAt === "string") dto.updatedAt = row.updatedAt
  if (row?.matchMeta && typeof row.matchMeta === "object") {
    dto.matchMeta = row.matchMeta
  }
  return dto
}

async function getBoard(tableName, pk, boardId, dynamoClient) {
  const res = await dynamoClient.send(
    new GetItemCommand({
      TableName: tableName,
      Key: marshall({ PK: pk, SK: `BOARD#${boardId}` }),
    }),
  )
  if (!res.Item) return null
  const row = unmarshall(res.Item)
  if (!String(row.SK ?? "").startsWith("BOARD#")) return null
  return row
}

exports.handler = async (event, context = {}, deps = {}) => {
  const startedAt = Date.now()
  const dynamoClient = deps.dynamo ?? dynamo
  const s3Client = deps.s3 ?? s3
  const runAnalysis = deps.analyzeMatch ?? analyzeMatch
  const makeBudget = deps.createMatchBudget ?? createMatchBudget
  const nowMs = deps.now ?? Date.now
  const budget = makeBudget({
    now: nowMs,
    getRemainingTimeInMillis:
      typeof context.getRemainingTimeInMillis === "function"
        ? () => context.getRemainingTimeInMillis()
        : undefined,
  })
  const method = getHttpMethod(event)

  const corsHeadersFor = () => buildCorsHeaders(event)
  const json = (statusCode, body) => ({
    statusCode,
    headers: {
      ...corsHeadersFor(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })

  if (method === "OPTIONS") {
    return {
      statusCode: 200,
      headers: {
        ...corsHeadersFor(),
        "Access-Control-Max-Age": "86400",
      },
      body: "",
    }
  }

  const boardId =
    event.pathParameters?.boardId != null
      ? String(event.pathParameters.boardId).trim()
      : ""
  const rowId =
    event.pathParameters?.rowId != null
      ? String(event.pathParameters.rowId).trim()
      : ""

  /** One structured line per request. No resume text, no job values, no prompt, no sub. */
  const logRequest = (fields) => {
    console.log(
      JSON.stringify({
        type: "resume-match",
        boardId,
        rowId,
        durationMs: Date.now() - startedAt,
        ...fields,
      }),
    )
  }

  const fail = (statusCode, code, message, fields = {}) => {
    logRequest({ status: statusCode, code, ...fields })
    return json(statusCode, { message, code })
  }

  if (method !== "POST") {
    return fail(405, "METHOD_NOT_ALLOWED", "Method not allowed")
  }

  const tableName = process.env.TABLE_NAME
  const processedBucket = process.env.PROCESSED_BUCKET_NAME
  if (!tableName || !processedBucket) {
    return fail(500, "SERVER_ERROR", "Server configuration error")
  }

  const sub = getSub(event)
  if (!sub) {
    return fail(401, "UNAUTHORIZED", "Unauthorized")
  }
  const pk = `USER#${sub}`

  if (!boardId || !rowId) {
    return fail(400, "INVALID_BODY", "boardId and rowId are required")
  }

  let payload
  try {
    const raw = event.body ?? "{}"
    const text = event.isBase64Encoded
      ? Buffer.from(raw, "base64").toString("utf8")
      : raw
    payload = JSON.parse(text)
  } catch {
    return fail(400, "INVALID_BODY", "Invalid JSON body")
  }

  const resumeId =
    payload && typeof payload.resumeId === "string"
      ? payload.resumeId.trim()
      : ""
  if (!UUID_V4.test(resumeId)) {
    return fail(400, "INVALID_BODY", "resumeId must be a UUID")
  }

  let board
  try {
    board = await getBoard(tableName, pk, boardId, dynamoClient)
  } catch (err) {
    return fail(500, "SERVER_ERROR", "Something went wrong", {
      errorName: err?.name,
    })
  }
  if (!board) {
    return fail(404, "BOARD_NOT_FOUND", "Board not found", { resumeId })
  }

  const columns = sanitizeColumns(board.columns)
  const row = findRow(board.rows, rowId)
  if (!row) {
    return fail(404, "ROW_NOT_FOUND", "Entry not found", { resumeId })
  }

  const evidence = buildJobEvidence(columns, row.cells)
  if (!hasSufficientJobEvidence(evidence)) {
    return fail(
      422,
      "INSUFFICIENT_JOB_INFO",
      "This job does not have enough detail to score reliably. Add a Job Description or Requirements column, fill it with the posting text, then try again.",
      { resumeId, jobEvidenceChars: evidence.totalChars },
    )
  }

  let resume
  try {
    const res = await dynamoClient.send(
      new GetItemCommand({
        TableName: tableName,
        Key: marshall({ PK: pk, SK: `RESUME#${resumeId}` }),
      }),
    )
    resume = res.Item ? unmarshall(res.Item) : null
  } catch (err) {
    return fail(500, "SERVER_ERROR", "Something went wrong", {
      errorName: err?.name,
    })
  }
  if (!resume || String(resume.entityType ?? "") !== "RESUME") {
    return fail(404, "RESUME_NOT_FOUND", "Resume not found", { resumeId })
  }

  const processingStatus = String(resume.processingStatus ?? "")
  if (processingStatus !== "READY") {
    return fail(
      409,
      "RESUME_NOT_READY",
      `That resume is not ready yet (${processingStatus || "UNKNOWN"}). Try again shortly.`,
      { resumeId },
    )
  }

  const processedTextKey =
    typeof resume.processedTextKey === "string"
      ? resume.processedTextKey.trim()
      : ""
  if (!processedTextKey) {
    return fail(
      422,
      "RESUME_TEXT_MISSING",
      "We could not read that resume's text. Re-upload it and try again.",
      { resumeId },
    )
  }

  let resumeText = ""
  try {
    const obj = await s3Client.send(
      new GetObjectCommand({
        Bucket: processedBucket,
        Key: processedTextKey,
      }),
    )
    resumeText = (await obj.Body.transformToString("utf-8")).trim()
  } catch (err) {
    const name = String(err?.name ?? "")
    if (name === "NoSuchKey" || name === "NotFound" || name === "AccessDenied") {
      return fail(
        422,
        "RESUME_TEXT_MISSING",
        "We could not read that resume's text. Re-upload it and try again.",
        { resumeId, errorName: name },
      )
    }
    return fail(500, "SERVER_ERROR", "Something went wrong", {
      resumeId,
      errorName: name,
    })
  }

  if (resumeText.length < RESUME_TEXT_MIN_CHARS) {
    return fail(
      422,
      "RESUME_TEXT_MISSING",
      "We could not read that resume's text. Re-upload it and try again.",
      { resumeId, resumeChars: resumeText.length },
    )
  }

  if (!budget.canStartOpenAiAttempt()) {
    return fail(
      503,
      "ANALYSIS_UNAVAILABLE",
      "The analysis service is busy. Try again in a moment.",
      { resumeId, remainingMs: budget.remainingOverallMs() },
    )
  }

  const openAiStartedAt = Date.now()
  const analysis = await runAnalysis({
    jobEvidence: evidence.text.slice(0, JOB_EVIDENCE_MAX_CHARS),
    resumeText: resumeText.slice(0, RESUME_TEXT_MAX_CHARS),
    budget,
  })
  const openAiMs = Date.now() - openAiStartedAt

  if (!analysis.ok) {
    const category = analysis.category
    if (category === "ANALYSIS_UNAVAILABLE") {
      return fail(
        503,
        "ANALYSIS_UNAVAILABLE",
        "The analysis service is busy. Try again in a moment.",
        { resumeId, openAiMs, retries: analysis.retries },
      )
    }
    if (category === "SERVER_ERROR") {
      return fail(500, "SERVER_ERROR", "Server configuration error", {
        resumeId,
        openAiMs,
      })
    }
    return fail(
      502,
      "ANALYSIS_FAILED",
      "We could not analyze this match. Try again.",
      { resumeId, openAiMs, retries: analysis.retries },
    )
  }

  const formatted = formatMatchCells(analysis.result)
  const analyzedAt = new Date().toISOString()
  const matchMeta = {
    resumeId,
    fileName: String(resume.fileName ?? ""),
    matchScore: analysis.result.matchScore,
    analyzedAt,
    model: analysis.model,
    promptVersion: analysis.promptVersion,
  }

  let writeRetries = 0
  for (let attempt = 0; attempt <= MAX_WRITE_RETRIES; attempt += 1) {
    let fresh
    try {
      fresh = await getBoard(tableName, pk, boardId, dynamoClient)
    } catch (err) {
      return fail(500, "SERVER_ERROR", "Something went wrong", {
        resumeId,
        openAiMs,
        errorName: err?.name,
      })
    }
    if (!fresh) {
      return fail(404, "BOARD_NOT_FOUND", "Board not found", {
        resumeId,
        openAiMs,
      })
    }

    const freshColumns = sanitizeColumns(fresh.columns)
    const resolved = resolveMatchColumns(freshColumns)
    if (!resolved.ok) {
      return fail(
        422,
        "TOO_MANY_COLUMNS",
        "This board has no room for the match columns. Remove a column and try again.",
        { resumeId, openAiMs },
      )
    }

    const now = new Date().toISOString()
    const applied = applyMatchToRows(
      Array.isArray(fresh.rows) ? fresh.rows : [],
      rowId,
      resolved.columnIds,
      formatted,
      { addedColumnIds: resolved.addedColumnIds, now, matchMeta },
    )
    if (!applied.ok) {
      return fail(404, "ROW_NOT_FOUND", "Entry not found", {
        resumeId,
        openAiMs,
      })
    }

    const prevUpdatedAt =
      typeof fresh.updatedAt === "string" ? fresh.updatedAt : null
    const conditionParts = ["attribute_exists(PK)", "attribute_exists(SK)"]
    const values = {
      ":cols": resolved.columns,
      ":rows": applied.rows,
      ":now": now,
    }
    if (prevUpdatedAt) {
      conditionParts.push("#updatedAt = :prevUpdatedAt")
      values[":prevUpdatedAt"] = prevUpdatedAt
    }

    try {
      // One write, so columns and cells can never diverge.
      await dynamoClient.send(
        new UpdateItemCommand({
          TableName: tableName,
          Key: marshall({ PK: pk, SK: `BOARD#${boardId}` }),
          UpdateExpression:
            "SET #columns = :cols, #rows = :rows, #updatedAt = :now",
          ExpressionAttributeNames: {
            "#columns": "columns",
            "#rows": "rows",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: marshall(values, {
            removeUndefinedValues: true,
          }),
          ConditionExpression: conditionParts.join(" AND "),
        }),
      )
    } catch (err) {
      if (err?.name === "ConditionalCheckFailedException") {
        writeRetries += 1
        if (attempt < MAX_WRITE_RETRIES) continue
        return fail(
          409,
          "BOARD_CONFLICT",
          "The board changed while we were analyzing. Try again.",
          { resumeId, openAiMs, retries: writeRetries },
        )
      }
      return fail(500, "SERVER_ERROR", "Something went wrong", {
        resumeId,
        openAiMs,
        errorName: err?.name,
      })
    }

    const savedRow = findRow(applied.rows, rowId)
    logRequest({
      status: 200,
      code: "OK",
      resumeId,
      openAiMs,
      jobEvidenceChars: evidence.totalChars,
      resumeChars: resumeText.length,
      matchScore: analysis.result.matchScore,
      retries: analysis.retries + writeRetries,
    })

    return json(200, {
      boardId,
      updatedAt: now,
      columns: resolved.columns,
      row: mapRowForApi(savedRow),
      match: {
        matchScore: analysis.result.matchScore,
        strengths: analysis.result.strengths,
        missingRequirements: analysis.result.missingRequirements,
        resumeId,
        fileName: matchMeta.fileName,
        analyzedAt,
      },
      // Resolved ids, not the reserved literals: an existing column with the same
      // display name is adopted rather than duplicated.
      matchColumnIds: { ...resolved.columnIds },
    })
  }

  return fail(
    409,
    "BOARD_CONFLICT",
    "The board changed while we were analyzing. Try again.",
    { resumeId, retries: writeRetries },
  )
}
