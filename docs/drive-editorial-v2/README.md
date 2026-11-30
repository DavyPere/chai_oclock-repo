# Drive-first editorial workflow — development proposal
This branch is intentionally isolated from main and is not deployed. Existing Canva jobs and dashboard endpoints are unchanged. The new workflow is for factual public information, event records and source-backed reporting; preserve the repository's existing boundaries on political persuasion, voter targeting and automatic publishing.

## Existing components
- Supabase already hosts content_packages, message_bank_items, approval_events, field_reports and assets.
- submit-content requires template_id and render_payload; approval currently queues a Canva render job.
- latest-content is live but its source was not found at the expected repository path.
- Do not reuse the Canva intake or approval path for a Drive-only package until its contracts are explicitly changed and tested.

## New route
1. Select a source-backed factual report and an authorized photo from the existing private Drive folder.
2. Create an edition record with date (Africa/Nairobi), morning/evening, source references and Drive file ID.
3. Store each caption revision separately; record reviewer and decisions. Explicitly confirmed factual reporting/format preferences may be stored; one-off edits and factual corrections do not automatically change preferences.
4. Approve a specific revision and exact photograph. A later revision invalidates that approval for handoff. Verify image permissions and source claims before approval. No Canva job.
5. A dedicated authenticated staging endpoint should return edition ID, approved revision ID, caption and actual image bytes (or short-lived authenticated retrieval reference). Never expose Drive tokens or public links. The existing iOS publishing flow remains manual.
6. Publication logging records human-confirmed sharing only, never assumes delivery from opening the share sheet.

## Development gates
- Review schema-proposal.sql and run it on an isolated database before creating a production migration.
- Define server-side authorization for the existing x-chai-key client and browser reviewer separately; no direct public table access.
- Add a Drive read-only credential scoped to the image folder and verify access without making it public.
- Implement atomic approval and approved-edition retrieval, idempotent staging and revision checks.
- Test no Canva jobs, unauthenticated denial, invalid sources, mismatched images, duplicate edition handling, latest revision approval, stale approval rejection and private image retrieval.
- Inspect current Shortcut actions and latest-content response before changing any mobile contract.
- Do not import private Caption Chat transcripts into this public repository. Store only explicitly authorized factual reporting preferences in private database storage.

## Implemented prototype (not deployed)
- Apply schema-proposal.sql followed by edition-rpc.sql in an isolated database. edition-rpc-test.sql checks permissions, state transitions, duplicate slots and stale approvals. The GitHub test workflow uses disposable PostgreSQL 17 without production credentials.
- The Edge Function source is supabase/functions/editorial-edition-v2/index.ts. It uses a dedicated randomly generated review credential (CHAI_EDITOR_REVIEW_KEY, minimum 32 characters); this is distinct from the existing sync key. Do not commit credentials. Gateway/auth configuration must be reviewed in staging before deployment.
- POST JSON action=create, revise, review or get. A create requires edition_date, edition, nonempty source_refs, drive_file_id, image_context and caption. Revise requires edition_id, current revision_id and caption; optional feedback_kind and feedback. Review requires edition_id, current revision_id and decision; approve also requires true source_accuracy_confirmed, true image_permission_confirmed and matching drive_file_id. Get accepts edition_id or edition_date and edition. The designated reviewer is a service role label, not an individual identity; individual reviewer authorization remains a deployment gate.
- Get returns the latest revision status. It deliberately reports image_bytes_verified=false and ready_to_stage=false: a Drive reference does not establish image integrity or retrieval permission. No Drive OAuth, AI generation, preference application or Shortcut/publishing integration is implemented. No production migrations or secrets have been changed.
