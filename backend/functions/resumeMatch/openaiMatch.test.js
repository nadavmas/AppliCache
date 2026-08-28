const { test, beforeEach } = require("node:test")
const assert = require("node:assert/strict")

const {
  analyzeMatch,
  categorizeOpenAiError,
  isSchemaKeywordRejection,
  createMatchBudget,
  resetMatchClientStateForTests,
  PROCESSING_BUDGET_MS,
  POST_ANALYSIS_RESERVE_MS,
  MAX_OPENAI_ATTEMPT_MS,
} = require("./openaiMatch")
const { MAX_BULLET_CHARS } = require("./matchCore")

const validResult = {
  matchScore: 85,
  strengths: ["a", "b", "c"],
  missingRequirements: ["x", "y", "z"],
}

/**
 * @param {Array<object | Error>} responses
 * @param {{ delayMs?: number | ((callIndex: number) => number), now?: { value: number } }} [timing]
 */
const fakeClient = (responses, timing = {}) => {
  const calls = []
  const optionsLog = []
  return {
    calls,
    optionsLog,
    chat: {
      completions: {
        create: async (request, options) => {
          calls.push(request)
          optionsLog.push(options)
          if (timing.now) {
            const extra =
              typeof timing.delayMs === "function"
                ? timing.delayMs(calls.length - 1)
                : (timing.delayMs ?? 0)
            timing.now.value += extra
          }
          const next = responses.shift()
          if (next instanceof Error) throw next
          return next
        },
      },
    },
  }
}

const completion = (content, extra = {}) => ({
  choices: [{ finish_reason: "stop", message: { content }, ...extra }],
})

const input = { jobEvidence: "job", resumeText: "resume" }

const budgetAt = (nowRef, remainingLambdaMs = PROCESSING_BUDGET_MS) =>
  createMatchBudget({
    now: () => nowRef.value,
    getRemainingTimeInMillis: () =>
      Math.max(0, remainingLambdaMs - nowRef.value),
  })

beforeEach(() => {
  resetMatchClientStateForTests()
})

test("analyzeMatch returns a validated result on a quick first response", async () => {
  const now = { value: 0 }
  const client = fakeClient([completion(JSON.stringify(validResult))], {
    now,
    delayMs: 50,
  })
  const out = await analyzeMatch({
    ...input,
    client,
    model: "test-model",
    budget: budgetAt(now),
  })

  assert.equal(out.ok, true)
  assert.deepEqual(out.result, validResult)
  assert.equal(out.retries, 0)
  assert.equal(client.calls.length, 1)
  assert.equal(client.optionsLog[0].maxRetries, 0)
  assert.ok(client.optionsLog[0].timeout <= MAX_OPENAI_ATTEMPT_MS)
  const schema = client.calls[0].response_format.json_schema.schema
  assert.equal(schema.properties.strengths.minItems, 3)
  assert.equal(schema.properties.matchScore.minimum, 0)
})

test("analyzeMatch retries once when a quick invalid response is followed by a valid repair", async () => {
  const now = { value: 0 }
  const client = fakeClient(
    [
      completion(JSON.stringify({ ...validResult, strengths: ["a"] })),
      completion(JSON.stringify(validResult)),
    ],
    { now, delayMs: 50 },
  )
  const out = await analyzeMatch({
    ...input,
    client,
    model: "test-model",
    budget: budgetAt(now),
  })

  assert.equal(out.ok, true)
  assert.equal(out.retries, 1)
  assert.equal(client.calls.length, 2)
  assert.ok(
    client.optionsLog[1].timeout < client.optionsLog[0].timeout ||
      client.optionsLog[1].timeout <= MAX_OPENAI_ATTEMPT_MS,
  )
})

test("analyzeMatch skips the repair retry when remaining time is insufficient", async () => {
  const now = { value: 0 }
  const spent =
    PROCESSING_BUDGET_MS - POST_ANALYSIS_RESERVE_MS - 100
  const client = fakeClient(
    [
      completion(JSON.stringify({ ...validResult, strengths: ["a"] })),
      completion(JSON.stringify(validResult)),
    ],
    { now, delayMs: spent },
  )
  const out = await analyzeMatch({
    ...input,
    client,
    model: "test-model",
    budget: budgetAt(now),
  })

  assert.deepEqual(out, { ok: false, category: "ANALYSIS_FAILED", retries: 1 })
  assert.equal(client.calls.length, 1)
})

test("a slow first attempt is bounded below a full-length second attempt", async () => {
  const now = { value: 0 }
  const client = fakeClient(
    [
      completion(JSON.stringify({ ...validResult, strengths: ["a"] })),
      completion(JSON.stringify(validResult)),
    ],
    { now, delayMs: (i) => (i === 0 ? 12000 : 50) },
  )
  const out = await analyzeMatch({
    ...input,
    client,
    model: "test-model",
    budget: budgetAt(now),
  })

  assert.equal(out.ok, true)
  assert.equal(client.calls.length, 2)
  assert.ok(client.optionsLog[0].timeout <= MAX_OPENAI_ATTEMPT_MS)
  assert.ok(client.optionsLog[1].timeout < client.optionsLog[0].timeout)
  assert.ok(client.optionsLog[1].timeout < MAX_OPENAI_ATTEMPT_MS)
})

test("analyzeMatch maps a timed-out first request to ANALYSIS_UNAVAILABLE without retrying", async () => {
  const now = { value: 0 }
  const timeout = Object.assign(new Error("timeout"), {
    name: "APIConnectionTimeoutError",
  })
  const client = fakeClient([timeout, completion(JSON.stringify(validResult))], {
    now,
    delayMs: 18000,
  })
  const out = await analyzeMatch({
    ...input,
    client,
    model: "m",
    budget: budgetAt(now),
  })

  assert.equal(out.ok, false)
  assert.equal(out.category, "ANALYSIS_UNAVAILABLE")
  assert.equal(client.calls.length, 1)
})

test("analyzeMatch does not start OpenAI when the budget is already exhausted", async () => {
  const now = { value: PROCESSING_BUDGET_MS }
  const client = fakeClient([completion(JSON.stringify(validResult))])
  const out = await analyzeMatch({
    ...input,
    client,
    model: "m",
    budget: budgetAt(now),
  })

  assert.deepEqual(out, {
    ok: false,
    category: "ANALYSIS_UNAVAILABLE",
    retries: 0,
  })
  assert.equal(client.calls.length, 0)
})

test("analyzeMatch gives up with ANALYSIS_FAILED after the retry", async () => {
  const bad = () => completion(JSON.stringify({ matchScore: 200 }))
  const client = fakeClient([bad(), bad()])
  const out = await analyzeMatch({ ...input, client, model: "test-model" })

  assert.deepEqual(out, { ok: false, category: "ANALYSIS_FAILED", retries: 2 })
})

test("analyzeMatch treats truncation and refusal as ANALYSIS_FAILED without retrying", async () => {
  const truncated = fakeClient([
    { choices: [{ finish_reason: "length", message: { content: "{}" } }] },
  ])
  assert.equal(
    (await analyzeMatch({ ...input, client: truncated, model: "m" })).category,
    "ANALYSIS_FAILED",
  )
  assert.equal(truncated.calls.length, 1)

  const refused = fakeClient([
    { choices: [{ finish_reason: "stop", message: { refusal: "no" } }] },
  ])
  assert.equal(
    (await analyzeMatch({ ...input, client: refused, model: "m" })).category,
    "ANALYSIS_FAILED",
  )
  assert.equal(refused.calls.length, 1)
})

test("analyzeMatch maps transport failures to ANALYSIS_UNAVAILABLE", async () => {
  const rateLimited = Object.assign(new Error("rate limited"), { status: 429 })
  const client = fakeClient([rateLimited])
  const out = await analyzeMatch({ ...input, client, model: "m" })

  assert.equal(out.ok, false)
  assert.equal(out.category, "ANALYSIS_UNAVAILABLE")
})

test("categorizeOpenAiError separates availability from analysis failures", () => {
  const timeout = Object.assign(new Error("t"), {
    name: "APIConnectionTimeoutError",
  })
  assert.equal(categorizeOpenAiError(timeout), "ANALYSIS_UNAVAILABLE")
  assert.equal(
    categorizeOpenAiError(Object.assign(new Error("x"), { status: 503 })),
    "ANALYSIS_UNAVAILABLE",
  )
  assert.equal(
    categorizeOpenAiError(Object.assign(new Error("x"), { status: 400 })),
    "ANALYSIS_FAILED",
  )
})

test("isSchemaKeywordRejection only matches a 400 naming the bound keywords", () => {
  assert.equal(
    isSchemaKeywordRejection(
      Object.assign(new Error("Invalid schema: 'minItems' is not supported"), {
        status: 400,
      }),
    ),
    true,
  )
  assert.equal(
    isSchemaKeywordRejection(
      Object.assign(new Error("minItems"), { status: 500 }),
    ),
    false,
  )
  assert.equal(
    isSchemaKeywordRejection(
      Object.assign(new Error("something else"), { status: 400 }),
    ),
    false,
  )
})

test("schema-compatibility fallback stays on json_schema and still validates", async () => {
  const rejection = Object.assign(
    new Error("Invalid schema for response_format: 'minItems' is not permitted"),
    { status: 400 },
  )
  const client = fakeClient([rejection, completion(JSON.stringify(validResult))])
  const out = await analyzeMatch({ ...input, client, model: "m" })

  assert.equal(out.ok, true)
  assert.equal(client.calls.length, 2)
  const second = client.calls[1]
  assert.equal(second.response_format.type, "json_schema")
  assert.equal(second.response_format.json_schema.strict, true)
  const secondSchema = second.response_format.json_schema.schema
  assert.equal(secondSchema.additionalProperties, false)
  assert.deepEqual(secondSchema.required, [
    "matchScore",
    "strengths",
    "missingRequirements",
  ])
  assert.equal(secondSchema.properties.strengths.minItems, undefined)
  assert.equal(secondSchema.properties.matchScore.minimum, undefined)
  assert.equal(secondSchema.properties.matchScore.type, "integer")
  assert.equal(client.optionsLog[1].maxRetries, 0)
})

test("invalid outputs are rejected and never returned as a successful match", async () => {
  const payloads = [
    { ...validResult, extra: true },
    { ...validResult, matchScore: 50.5 },
    { ...validResult, matchScore: 101 },
    { ...validResult, strengths: ["a", "b"] },
    { ...validResult, strengths: ["a", "b", "c", "d"] },
    { ...validResult, strengths: ["a", "   ", "c"] },
    {
      ...validResult,
      strengths: ["a", "s".repeat(MAX_BULLET_CHARS + 1), "c"],
    },
    { matchScore: 85, strengths: ["a", "b", "c"] },
    "not-json",
  ]

  for (const payload of payloads) {
    resetMatchClientStateForTests()
    const content =
      typeof payload === "string" ? payload : JSON.stringify(payload)
    const client = fakeClient([
      completion(content),
      completion(content),
    ])
    const out = await analyzeMatch({ ...input, client, model: "m" })
    assert.equal(out.ok, false, JSON.stringify(payload))
    assert.equal(out.category, "ANALYSIS_FAILED")
  }
})
