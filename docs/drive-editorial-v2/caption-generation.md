# Caption Generation V2 — factual reporting and Messaging Bank references
Production change: caption-context-storage.sql was applied successfully as an additive migration. RLS and role access were read back; a synthetic write/read transaction passed and was rolled back. No legacy records modified.

The private generation endpoint source accepts explicitly selected verified source IDs and optional explicitly selected approved Messaging Bank IDs. Database retrieval uses the existing registry, never a duplicate bank. Locked text is preserved as an independent reference attached to the human review record. Commitments and aspirations are not evidence of completion. Bank text is not sent into the generation prompt or automatically rewritten; no targeting, ranking, or persuasion optimization. Factual model output uses verified source records and confirmed formatting preferences only.

Deployment status: caption-generation-v2 version 1 was deployed to Supabase with verify_jwt=true and a separate CHAI_CAPTION_ENABLED gate; live generation is not enabled. The Gemini code changes here are on drive-editorial-v2 only and are NOT deployed. A live Gemini model request has not been performed. Only synthetic data and generic editorial rules are in GitHub. The private Caption Chat transcript was not imported. Source and preference population, reviewer authorization, source verification, rate limiting, end-to-end tests, and connection to edition staging remain required. The source-reference recheck reduces stale data risk but does not provide a transactional snapshot across the network; add a database-side final validation before deployment.

Tests: node --test scripts/caption-generation-v2.test.mjs. Six helper mock checks passed when the reference helper was written; the complete integration suite has not been run. A live service-role database query confirmed 39 approved and locked records without exporting their text.


## Gemini free-tier integration (development branch only)

- Provider-independent core: `generateCaption` still accepts an injected `complete` function; the provider adapter lives in `ai-providers.mjs`.
- `CHAI_CAPTION_PROVIDER=gemini` (default), `CHAI_CAPTION_MODEL=gemini-3.5-flash-lite` (default). A supported free-tier model is allowlisted, but actual quota and access are determined by Google for the specific account.
- `GEMINI_API_KEY` is read only from the Edge Function's server-side environment and sent as `x-goog-api-key` to the Gemini generateContent API. It is never included in URL, outputs or GitHub. Never paste keys into this repository, public CI, or a chat.
- `CHAI_CAPTION_ALLOW_PAID_PROVIDER=false` by default. OpenAI and non-allowlisted Gemini models fail closed unless explicitly opted in server-side. The system has **no automatic fallback**, so free quota exhaustion does not trigger billable calls.
- `CHAI_CAPTION_ENABLED=false` remains the live-generation kill switch. A separate `CHAI_CAPTION_GENERATION_KEY` (32+ random characters) and Supabase JWT verification are required on requests.
- Generate an API key in [Google AI Studio](https://aistudio.google.com/api-keys) on a **Free** project, then add `GEMINI_API_KEY` under [Supabase Edge Function Secrets](https://supabase.com/dashboard/project/jrdtelveihwusdtpgnks/functions/secrets). Configure the provider, model and explicit disabled flags there. Supabase connector access does not expose an action to create secrets, so key provisioning remains a dashboard step.
- The free Gemini tier can use submitted data to improve Google's products. Limit this provider to verified public/synthetic source facts. Private Caption Chat transcripts, internal strategy and confidential context must never be included.
- No Google Search grounding or external tools are requested. Human verification remains mandatory; a JSON schema and source-ID references do **not** independently prove the truth of model-generated claims.
- Messaging Bank text stays out of the model input, and only approved locked selected references are attached to the review-only stored snapshot.
- Correction records take precedence over superseded source facts in the prompt. Changes in source, preferences, corrections or bank rows during generation prevent saving via re-read plus the database-side `caption_context_save_checked` RPC.

**Tests:** `node --test scripts/caption-generation-v2.test.mjs scripts/caption-providers-v2.test.mjs`. The repository CI runs them with no real credentials. A real Gemini request and actual Supabase end-to-end invocation remain blocked pending secure secret provisioning, authorized verification and explicit go-live approval. Production function and data are unchanged by this branch implementation.

**Next deploy gate:** verify CI and model availability on the Free tier, provision the key directly in Supabase, test only synthetic/public sources in a controlled environment, audit security and rate limiting, then request explicit enablement approval. No Canva and no mobile staging/publishing work is in this scope.
