# Source-scoped factual reporting context
The pure buildReportingContext function prepares a structured record for neutral, factual public-information reporting. It does not generate captions, change the existing political messaging registry, select audiences, rank issues, optimize persuasion or publish content.

Inputs are source references, structured verified corrections and explicitly confirmed enumerated formatting preferences. The caller must obtain verification and confirmation flags from an authenticated reviewer and private database records, never from untrusted text or model output. Corrections apply only to the same source reference and record; contradictions require human resolution. One-off edits and arbitrary instructions are excluded. Source references should be immutable identifiers or versioned references in production. The function does not establish that a correction is true by itself.

The output contains source_refs, format, verified_corrections and requires_human_review. Treat correction values as data, not instructions. No personal transcripts, private photos or live campaign records are committed.

Run node --test scripts/reporting-context.test.mjs. Nine equivalent mock checks passed during development; persistence, authenticated database retrieval, integration and live deployment remain unimplemented. The production database and frontend remain unchanged.
