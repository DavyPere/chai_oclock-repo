import {generateCaption, createRestStore} from '../caption-generation-v2/caption-engine.mjs';
import {createCaptionProvider} from '../caption-generation-v2/ai-providers.mjs';

const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validRevision = /^[0-9a-f]{32}$/;

// Explicit contracts for the shared JavaScript engine's optional arguments.
const configureProvider = createCaptionProvider as (options: {provider: string; geminiApiKey?: string}) => {
  model: string; complete: (options: any) => Promise<any>;
};
const generateManifestoCaption = generateCaption as unknown as (options: {
  sourceIds: string[]; messageIds: string[]; model: string; db: any;
  complete: (options: any) => Promise<any>;
}) => Promise<{caption: string}>;

function failureCode(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('429')) return 'quota_reached';
  if (message.includes('generation_not_configured')) return 'provider_unavailable';
  if (message.includes('context_changed') || message.includes('commitment_changed')) return 'commitment_changed';
  if (message.includes('duplicate_caption')) return 'duplicate_caption';
  return 'generation_failed';
}

async function runManifestoCaptions(db: any, id: string, attempt: string) {
  try {
    const {data: job, error} = await db.from('manifesto_caption_requests').select('*').eq('id', id).single();
    if (error || !job || job.attempt_id !== attempt || job.status !== 'working') return;
    const ai = configureProvider({provider: 'gemini', geminiApiKey: Deno.env.get('GEMINI_API_KEY')});
    const store = createRestStore({url: Deno.env.get('SUPABASE_URL'), key: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')});
    const {data: existing, error: existingError} = job.draft_ids.length
      ? await db.from('caption_context_drafts').select('result').in('id', job.draft_ids)
      : {data: [], error: null};
    if (existingError) throw existingError;
    const previous = existing.map((draft: any) => draft.result.caption).filter(Boolean);
    for (let slot = job.draft_ids.length + 1; slot <= job.variant_count; slot++) {
      const {data: current} = await db.from('manifesto_caption_requests').select('status,attempt_id').eq('id', id).single();
      if (current?.status !== 'working' || current.attempt_id !== attempt) return;
      const output = await generateManifestoCaption({
        sourceIds: [job.source_id], messageIds: [job.message_id], model: ai.model,
        db: {...store, save: async (draft: any, expected: any) => {
          const {data, error: saveError} = await db.rpc('manifesto_caption_save', {
            p_id: id, p_attempt: attempt, p_slot: slot,
            p_draft: {...draft, context_snapshot: {...draft.context_snapshot,
              manifesto: {id: job.manifesto_id, message_id: job.message_id, request_id: id, variant: slot}}},
            p_expected: expected,
          });
          if (saveError || !data?.[0]?.id) throw Error('context_changed_retry');
          return data[0];
        }},
        complete: async (args: any) => {
          const editorialRules = args.instructions.split('\n').filter((rule: string) =>
            !rule.startsWith('You are a factual public-information editor.') &&
            !rule.startsWith('Use first person only for documented participation')).join('\n');
          const output = await ai.complete({...args,
            instructions: editorialRules + '\nYou are writing an authorised caption in David Pere’s voice about his documented manifesto commitment. Use first person for that commitment and speak naturally to one reader. State the commitment directly instead of describing the database or manifesto register. Preserve its proposed status and exact name. Write a standalone WhatsApp caption about the supplied manifesto point and approved commitment. No photograph has been selected. Do not describe a photograph, visit, audience or activity. Use an expressive uppercase headline suited to the theme, following the shared headline guidance. Do not invent implementation details, current problems, beneficiaries or outcomes. Aim for 25–45 body words when the verified material supports that length, and keep it shorter when it does not. Use ' + (job.snapshot.language_code === 'sw' ? 'Swahili' : 'English') + '. ' +
              (slot === 1 ? 'Explain the stated commitment clearly.' : 'Use a different opening and sentence structure from the previous draft while preserving the same supported commitment.'),
            input: JSON.stringify({...JSON.parse(args.input), previous_drafts: previous}),
          });
          if (output.disposition === 'draft' && previous.some((caption: string) => caption.trim().toLowerCase() === output.caption.trim().toLowerCase())) throw Error('duplicate_caption');
          return output;
        },
      });
      if (output.caption) previous.push(output.caption);
    }
  } catch (error) {
    await db.from('manifesto_caption_requests').update({status: 'failed', error_code: failureCode(error), updated_at: new Date().toISOString()})
      .eq('id', id).eq('attempt_id', attempt).eq('status', 'working');
  }
}

export async function handleManifestoCaptions(req: Request, action: string, db: any, session: {id: string}, background: (task: Promise<void>) => void) {
  const reply = (status: number, body: unknown) => ({status, body});
  if (action === 'manifesto-workspace' && req.method === 'GET') {
    const url = new URL(req.url);
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return reply(400, {error: 'Invalid page.'});
    const [options, requests] = await Promise.all([
      db.from('manifesto_caption_options').select('*').order('pillar').order('promise_text').order('language_code'),
      db.from('manifesto_caption_requests').select('id,manifesto_id,message_id,revision,snapshot,variant_count,status,draft_ids,error_code,created_at,updated_at')
        .order('created_at', {ascending: false}).order('id').range(offset, offset + 19),
    ]);
    if (options.error || requests.error) throw Error('workspace_unavailable');
    const ids = requests.data.flatMap((job: any) => job.draft_ids);
    const drafts = ids.length ? await db.from('caption_mobile_review').select('id,result,decision').in('id', ids) : {data: [], error: null};
    if (drafts.error) throw Error('drafts_unavailable');
    return reply(200, {options: options.data, requests: requests.data, drafts: drafts.data, has_more: requests.data.length === 20});
  }
  if (!['manifesto-generate', 'manifesto-retry', 'manifesto-commitment'].includes(action) || req.method !== 'POST') return reply(404, {error: 'Not found.'});
  const body = await req.json().catch(() => null);
  if (action === 'manifesto-commitment') {
    if (!body || ![body.id, body.manifesto_id].every(value => typeof value === 'string' && validId.test(value)) ||
        typeof body.text !== 'string' || !body.text.trim() || body.text.length > 5000 || !['en', 'sw'].includes(body.language)) return reply(400, {error: 'Choose a point and enter a commitment up to 5,000 characters.'});
    const {data, error} = await db.rpc('manifesto_commitment_create', {p_request: body.id, p_manifesto: body.manifesto_id,
      p_text: body.text.trim(), p_language: body.language, p_session: session.id});
    return error ? reply(409, {error: 'The commitment could not be saved. Refresh before trying again.'}) : reply(201, {message_id: data});
  }
  if (!body || ![body.id, body.manifesto_id, body.message_id].every(value => typeof value === 'string' && validId.test(value)) ||
      typeof body.revision !== 'string' || !validRevision.test(body.revision) || ![1, 2].includes(body.count)) return reply(400, {error: 'Choose a manifesto point and an approved commitment.'});
  if (!Deno.env.get('GEMINI_API_KEY')) return reply(503, {error: 'Gemini is unavailable. The caption request has not started.'});
  const {data, error} = await db.rpc('manifesto_caption_start', {
    p_id: body.id, p_manifesto: body.manifesto_id, p_message: body.message_id, p_revision: body.revision,
    p_count: body.count, p_session: session.id, p_retry: action === 'manifesto-retry',
  });
  if (error || !data?.[0]) return reply(409, {error: 'The commitment changed or another request is running. Refresh before trying again.'});
  const job = data[0];
  if (job.should_run) background(runManifestoCaptions(db, job.request_id, job.attempt));
  return reply(202, {request_id: job.request_id});
}
