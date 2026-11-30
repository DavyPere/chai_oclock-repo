import { generateCaption } from "../caption-generation-v2/caption-engine.mjs";
import { createCaptionProvider } from "../caption-generation-v2/ai-providers.mjs";

const sourceId = "12345678-1234-4234-8234-123456789abc";
const messageId = "22345678-1234-4234-8234-123456789abc";
const verified = { verified_by: "fixture", verified_at: "2026-01-01", revoked_at: null };
const bankText = "Synthetic commitment to catalogue maps.";
const db = {
  sources: async () => [{ ...verified, id: sourceId, source_ref: "Fictional library notice", facts: "The fictional public library opens at 9:00 a.m. on Saturday." }],
  preferences: async () => [{ preference_key: "length", preference_value: "brief", confirmed_by: "fixture", confirmed_at: "2026-01-01" }],
  corrections: async () => [{ ...verified, source_id: sourceId, field: "time", corrected_value: "10:00 a.m. on Saturday" }],
  messages: async () => [{ id: messageId, status: "approved", wording_locked: true, claim_type: "commitment", exact_text: bankText }],
  save: async () => ({ id: "memory-only" }),
};
const json = (status: number, body: unknown) => Response.json(body, {status, headers: {"cache-control":"no-store"}});
Deno.serve(async req => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || req.headers.get("authorization") !== "Bearer " + key) return json(403, {error:"operator_required"});
  if (req.method !== "POST") return json(405, {error:"post_required"});
  const reader = req.body?.getReader();
  let raw = "";
  if (reader) {
    const decoder = new TextDecoder("utf-8", {fatal:true});
    try {
      let size = 0;
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 64) { await reader.cancel(); return json(413, {error:"too_large"}); }
        raw += decoder.decode(value,{stream:true});
      }
      raw += decoder.decode();
    } catch { return json(400,{error:"invalid_body"}); }
  }
  if (raw.trim() && !/^\{\s*\}$/.test(raw.trim())) return json(400,{error:"empty_object_required"});
  try {
    const ai = createCaptionProvider({ provider:"gemini", model:"gemini-3.5-flash-lite", geminiApiKey:Deno.env.get("GEMINI_API_KEY") });
    const result = await generateCaption({ sourceIds:[sourceId], messageIds:[messageId], model:ai.model, db,
      complete: async args => {
        if (JSON.parse(args.input).format.length !== "brief" || args.input.includes(bankText)) throw Error("fixture_context_failed");
        return ai.complete(args);
      }
    });
    const report = [result.caption, ...result.claims.map(c=>c.claim)].join(" ");
    if (result.disposition !== "draft" || !/\b10(?::00)?\s*a\.?m/i.test(result.caption) ||
        !/Saturday/i.test(result.caption) || /\b(?:0?9|nine)\b/i.test(report) || report.includes(bankText) ||
        result.messaging_references[0]?.exact_text !== bankText) throw Error("fixture_assertion_failed");
    return json(200,{model:ai.model,caption:result.caption,claims:result.claims});
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return json(502,{error:/^(generation_not_configured|model_request_failed_\d{3}|model_incomplete|invalid_model_response|fixture_\w+_failed)$/.test(code)?code:"test_failed"});
  }
});
