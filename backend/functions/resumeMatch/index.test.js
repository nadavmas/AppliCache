const { test, beforeEach } = require("node:test")
const assert = require("node:assert/strict")
const {
  GetItemCommand,
  UpdateItemCommand,
} = require("@aws-sdk/client-dynamodb")
const { marshall } = require("@aws-sdk/util-dynamodb")

process.env.TABLE_NAME = "TestTable"
process.env.PROCESSED_BUCKET_NAME = "TestBucket"

const { handler } = require("./index")
const { MATCH_COLUMN_IDS } = require("./matchCore")
const { createMatchBudget } = require("./openaiMatch")

const SUB = "user-sub-1"
const BOARD_ID = "board-1"
const ROW_ID = "row-1"
const RESUME_ID = "11111111-1111-4111-8111-111111111111"
const LONG_DESC = "We are looking for a senior engineer. ".repeat(10)

const validAnalysis = {
  ok: true,
  result: {
    matchScore: 85,
    strengths: ["a", "b", "c"],
    missingRequirements: ["x", "y", "z"],
  },
  model: "test-model",
  promptVersion: "match-v1",
  retries: 0,
}

const eventFor = (body = { resumeId: RESUME_ID }) => ({
  httpMethod: "POST",
  pathParameters: { boardId: BOARD_ID, rowId: ROW_ID },
  requestContext: { authorizer: { claims: { sub: SUB } } },
  body: JSON.stringify(body),
  headers: {},
})

const defaultColumns = [
  { id: "c-company", name: "Company" },
  { id: "c-title", name: "Job Title" },
  { id: "c-desc", name: "Job Description" },
  { id: "c-status", name: "Status" },
]

const boardRecord = (cells, columns = defaultColumns) => ({
  PK: `USER#${SUB}`,
  SK: `BOARD#${BOARD_ID}`,
  columns,
  rows: [{ rowId: ROW_ID, cells }],
  updatedAt: "2026-08-01T00:00:00.000Z",
})

const resumeRecord = () => ({
  PK: `USER#${SUB}`,
  SK: `RESUME#${RESUME_ID}`,
  entityType: "RESUME",
  processingStatus: "READY",
  processedTextKey: "processed/text.txt",
  fileName: "resume.pdf",
})

function mockClients({ board, resume = resumeRecord(), resumeText = "R".repeat(250) }) {
  const updateCalls = []
  const dynamo = {
    send: async (command) => {
      if (command instanceof UpdateItemCommand) {
        updateCalls.push(command)
        return {}
      }
      if (command instanceof GetItemCommand) {
        const sk = command.input.Key.SK.S
        if (sk.startsWith("BOARD#")) return { Item: marshall(board) }
        if (sk.startsWith("RESUME#")) return { Item: marshall(resume) }
        return {}
      }
      throw new Error(`unexpected command ${command.constructor.name}`)
    },
  }
  const s3 = {
    send: async () => ({
      Body: { transformToString: async () => resumeText },
    }),
  }
  return { dynamo, s3, updateCalls }
}

beforeEach(() => {
  process.env.TABLE_NAME = "TestTable"
  process.env.PROCESSED_BUCKET_NAME = "TestBucket"
})

test("handler returns INSUFFICIENT_JOB_INFO without OpenAI or DynamoDB writes", async () => {
  const { dynamo, s3, updateCalls } = mockClients({
    board: boardRecord({
      "c-company": "Acme",
      "c-title": "Backend Engineer",
      "c-desc": "",
      "c-status": "Applied",
    }),
  })
  let analyzeCalls = 0
  const res = await handler(eventFor(), {}, {
    dynamo,
    s3,
    analyzeMatch: async () => {
      analyzeCalls += 1
      return validAnalysis
    },
  })

  assert.equal(res.statusCode, 422)
  const body = JSON.parse(res.body)
  assert.equal(body.code, "INSUFFICIENT_JOB_INFO")
  assert.match(body.message, /Job Description or Requirements/i)
  assert.equal(analyzeCalls, 0)
  assert.equal(updateCalls.length, 0)
})

test("handler does not call OpenAI or mutate the board when remaining time is too low", async () => {
  const { dynamo, s3, updateCalls } = mockClients({
    board: boardRecord({
      "c-company": "Acme",
      "c-title": "Backend Engineer",
      "c-desc": LONG_DESC,
      "c-status": "Applied",
    }),
  })
  let analyzeCalls = 0
  const started = Date.now()
  const res = await handler(
    eventFor(),
    { getRemainingTimeInMillis: () => 800 },
    {
      dynamo,
      s3,
      analyzeMatch: async () => {
        analyzeCalls += 1
        return validAnalysis
      },
    },
  )
  const elapsed = Date.now() - started

  assert.equal(res.statusCode, 503)
  assert.equal(JSON.parse(res.body).code, "ANALYSIS_UNAVAILABLE")
  assert.equal(analyzeCalls, 0)
  assert.equal(updateCalls.length, 0)
  assert.ok(elapsed < 2000, `handler took ${elapsed}ms, expected a controlled return`)
})

test("handler does not write to DynamoDB after a timed-out analysis", async () => {
  const { dynamo, s3, updateCalls } = mockClients({
    board: boardRecord({
      "c-company": "Acme",
      "c-title": "Backend Engineer",
      "c-desc": LONG_DESC,
      "c-status": "Applied",
    }),
  })
  const res = await handler(eventFor(), {}, {
    dynamo,
    s3,
    analyzeMatch: async () => ({
      ok: false,
      category: "ANALYSIS_UNAVAILABLE",
      retries: 0,
    }),
  })

  assert.equal(res.statusCode, 503)
  assert.equal(JSON.parse(res.body).code, "ANALYSIS_UNAVAILABLE")
  assert.equal(updateCalls.length, 0)
})

test("handler does not write to DynamoDB after an invalid final OpenAI result", async () => {
  const { dynamo, s3, updateCalls } = mockClients({
    board: boardRecord({
      "c-company": "Acme",
      "c-title": "Backend Engineer",
      "c-desc": LONG_DESC,
      "c-status": "Applied",
    }),
  })
  const res = await handler(eventFor(), {}, {
    dynamo,
    s3,
    analyzeMatch: async () => ({
      ok: false,
      category: "ANALYSIS_FAILED",
      retries: 1,
    }),
  })

  assert.equal(res.statusCode, 502)
  assert.equal(JSON.parse(res.body).code, "ANALYSIS_FAILED")
  assert.equal(updateCalls.length, 0)
})

test("handler writes canonical match columns after a valid analysis", async () => {
  const { dynamo, s3, updateCalls } = mockClients({
    board: boardRecord({
      "c-company": "Acme",
      "c-title": "Backend Engineer",
      "c-desc": LONG_DESC,
      "c-status": "Applied",
    }),
  })
  const res = await handler(
    eventFor(),
    { getRemainingTimeInMillis: () => 20000 },
    { dynamo, s3, analyzeMatch: async () => validAnalysis },
  )

  assert.equal(res.statusCode, 200)
  assert.equal(updateCalls.length, 1)
  const body = JSON.parse(res.body)
  assert.equal(
    body.columns.find((c) => c.id === MATCH_COLUMN_IDS.score).name,
    "Match Grade",
  )
  assert.equal(
    body.columns.find((c) => c.id === MATCH_COLUMN_IDS.strengths).name,
    "Strength Points",
  )
  assert.equal(
    body.columns.find((c) => c.id === MATCH_COLUMN_IDS.weaknesses).name,
    "Weakness Points",
  )
})

test("createMatchBudget never allows an OpenAI attempt that would skip the reserve", () => {
  let now = 26000
  const budget = createMatchBudget({
    now: () => now,
    getRemainingTimeInMillis: () => 29000 - now,
  })
  assert.equal(budget.canStartOpenAiAttempt(), false)
  now = 0
  const fresh = createMatchBudget({
    now: () => now,
    getRemainingTimeInMillis: () => 29000,
  })
  assert.equal(fresh.canStartOpenAiAttempt(), true)
  assert.ok(fresh.attemptTimeoutMs() <= 18000)
})
