// Provider boundary for factual, source-backed captions. No automatic fallback or paid opt-in.
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FREE_GEMINI_MODELS = new Set([DEFAULT_GEMINI_MODEL, "gemini-3.1-flash-lite"]);
const modelPattern = /^[a-z0-9][a-z0-9._-]{2,79}$/;

export function createCaptionProvider({
  provider = "gemini", model, geminiApiKey, openAiApiKey, allowPaid = false, request = fetch,
} = {}) {
  if (provider === "gemini") {
    const selected = model || DEFAULT_GEMINI_MODEL;
    if (!modelPattern.test(selected) || !selected.startsWith("gemini-")) throw Error("invalid_model");
    // A non-allowlisted model could incur charges; require an explicit server-side opt-in.
    if (!FREE_GEMINI_MODELS.has(selected) && !allowPaid) throw Error("paid_model_not_approved");
    if (!geminiApiKey) throw Error("generation_not_configured");
    return { provider, model: selected, complete: createGeminiCompleter({key: geminiApiKey, request}) };
  }
  if (provider === "openai") {
    if (!allowPaid) throw Error("paid_model_not_approved");
    if (!model || !modelPattern.test(model)) throw Error("invalid_model");
    if (!openAiApiKey) throw Error("generation_not_configured");
    return { provider, model, complete: createOpenAICompleter({key: openAiApiKey, request}) };
  }
  throw Error("unsupported_provider");
}

// Gemini's generateContent API accepts a JSON Schema and a separate system instruction.
export function createGeminiCompleter({key, request = fetch}) {
  return async ({model, instructions, input, schema}) => {
    if (!key) throw Error("generation_not_configured");
    if (!modelPattern.test(model) || !model.startsWith("gemini-")) throw Error("invalid_model");
    const response = await request(
      "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
      {
        method: "POST",
        headers: {"Content-Type": "application/json", "x-goog-api-key": key},
        body: JSON.stringify({
          systemInstruction: {parts: [{text: instructions}]},
          contents: [{role: "user", parts: [{text: input}]}],
          generationConfig: {
            responseMimeType: "application/json", responseJsonSchema: schema,
            temperature: 0.2, maxOutputTokens: 2048,
          },
        }),
        signal: AbortSignal.timeout(60000),
        redirect: "error",
      },
    );
    if (!response.ok) throw Error("model_request_failed_" + response.status);
    const data = await response.json();
    const candidates = data?.candidates;
    if (!Array.isArray(candidates) || candidates.length !== 1 || candidates[0]?.finishReason !== "STOP") {
      const reason = String(candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || "NO_CANDIDATE")
        .replace(/[^A-Z_]/g, "").slice(0, 40);
      throw Error("model_incomplete_" + (reason || "UNKNOWN"));
    }
    const parts = candidates[0]?.content?.parts;
    if (!Array.isArray(parts) || parts.length !== 1 ||
        typeof parts[0]?.text !== "string") throw Error("invalid_model_response_parts");
    try { return JSON.parse(parts[0].text); }
    catch { throw Error("invalid_model_response"); }
  };
}

// Optional future adapter; disabled unless a separate, explicit paid-provider flag is set.
export function createOpenAICompleter({key, request = fetch}) {
  return async ({model, instructions, input, schema}) => {
    if (!key) throw Error("generation_not_configured");
    const response = await request("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {Authorization: "Bearer " + key, "Content-Type": "application/json"},
      body: JSON.stringify({
        model, instructions, input, store: false, max_output_tokens: 2000,
        text: {format: {type: "json_schema", name: "factual_caption", strict: true, schema}},
      }),
      signal: AbortSignal.timeout(60000),
      redirect: "error",
    });
    if (!response.ok) throw Error("model_request_failed_" + response.status);
    const data = await response.json();
    if (data.status !== "completed") throw Error("model_incomplete");
    const parts = (data.output ?? []).flatMap(x => x.type === "message" ? (x.content ?? []) : []);
    if (parts.some(x => x.type === "refusal")) throw Error("model_refusal");
    const text = parts.filter(x => x.type === "output_text").map(x => x.text);
    if (text.length !== 1) throw Error("invalid_model_response");
    try { return JSON.parse(text[0]); }
    catch { throw Error("invalid_model_response"); }
  };
}
