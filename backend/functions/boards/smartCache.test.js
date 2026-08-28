const test = require("node:test")
const assert = require("node:assert/strict")

const { isLongTextColumn, mapAiLookupToCells } = require("./smartCache")

test("isLongTextColumn recognizes the default Job Description column", () => {
  assert.equal(isLongTextColumn("Job Description"), true)
})

test("isLongTextColumn recognizes custom description and requirements columns", () => {
  assert.equal(isLongTextColumn("Requirements"), true)
  assert.equal(isLongTextColumn("Job requirements"), true)
  assert.equal(isLongTextColumn("Responsibilities"), true)
  assert.equal(isLongTextColumn("Qualifications"), true)
  assert.equal(isLongTextColumn("Notes"), true)
})

test("isLongTextColumn does not treat identity columns as long text", () => {
  assert.equal(isLongTextColumn("Company"), false)
  assert.equal(isLongTextColumn("Job Title"), false)
  assert.equal(isLongTextColumn("Status"), false)
})

test("mapAiLookupToCells fills Job Description on a new-board column set", () => {
  const columns = [
    { id: "c-company", name: "Company" },
    { id: "c-title", name: "Job Title" },
    { id: "c-desc", name: "Job Description" },
    { id: "c-status", name: "Status" },
  ]
  const lookup = {
    company: "Acme",
    "job title": "Engineer",
    "job description": "Build APIs and own production.",
    status: "Applied",
  }
  const cells = mapAiLookupToCells(columns, lookup, "https://example.com/job")
  assert.equal(cells["c-desc"], "Build APIs and own production.")
  assert.equal(cells["c-company"], "Acme")
})

test("mapAiLookupToCells fills a custom Requirements column on an existing board", () => {
  const columns = [
    { id: "c-company", name: "Company" },
    { id: "c-title", name: "Job Title" },
    { id: "c-req", name: "Requirements" },
    { id: "c-status", name: "Status" },
  ]
  const lookup = {
    company: "Globex",
    "job title": "Analyst",
    requirements: "SQL, Python, and stakeholder communication.",
    status: "",
  }
  const cells = mapAiLookupToCells(columns, lookup, "https://example.com/job")
  assert.equal(
    cells["c-req"],
    "SQL, Python, and stakeholder communication.",
  )
  assert.equal(cells["c-status"], "Applied")
})
