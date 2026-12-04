const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function handleCaptionLibrary(req: Request, action: string, db: any, session: {id: string}) {
  const reply = (status: number, body: unknown) => ({status, body});
  if (action === 'idea-list' && req.method === 'GET') {
    const offset = Number(new URL(req.url).searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return reply(400, {error: 'Invalid page.'});
    const {data, error} = await db.from('caption_ideas').select('id,title,notes,status,created_at,updated_at')
      .order('created_at', {ascending: false}).order('id').range(offset, offset + 49);
    if (error) throw error;
    return reply(200, {items: data, has_more: data.length === 50});
  }

  const body = req.method === 'POST' ? await req.json().catch(() => null) : null;
  if (!body || typeof body.id !== 'string' || !validId.test(body.id)) return reply(400, {error: 'Invalid record.'});

  if (action === 'caption-delete' && req.method === 'POST') {
    if (typeof body.revision !== 'string' || !/^[0-9a-f]{32}$/.test(body.revision)) return reply(400, {error: 'Refresh the caption before deleting.'});
    const {data, error} = await db.rpc('caption_remove_draft', {p_id: body.id, p_revision: body.revision, p_session: session.id});
    if (error) throw error;
    if (data !== 'deleted') return reply(409, {error: 'The caption changed. Refresh and review it before deleting.'});
    return reply(200, {outcome: data});
  }

  if (!['idea-create', 'idea-update'].includes(action) || req.method !== 'POST') return reply(404, {error: 'Not found.'});
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (!title || title.length > 160 || typeof body.notes !== 'string' || notes.length > 5000 || !['new', 'used', 'archived'].includes(body.status)) return reply(400, {error: 'Enter a topic up to 160 characters and details up to 5,000 characters.'});

  if (action === 'idea-create') {
    if (body.status !== 'new') return reply(400, {error: 'New ideas must start in the ideas queue.'});
    const {error} = await db.from('caption_ideas').upsert({id: body.id, title, notes, created_session: session.id}, {onConflict: 'id', ignoreDuplicates: true});
    if (error) throw error;
    const {data, error: lookupError} = await db.from('caption_ideas').select('id,title,notes').eq('id', body.id).single();
    if (lookupError) throw lookupError;
    if (data.title !== title || data.notes !== notes) return reply(409, {error: 'This idea was already saved. Refresh before trying again.'});
    return reply(201, {id: data.id});
  }

  if (typeof body.updated_at !== 'string' || !Number.isFinite(Date.parse(body.updated_at))) return reply(400, {error: 'Refresh the idea before editing.'});
  const {data, error} = await db.from('caption_ideas').update({title, notes, status: body.status, updated_at: new Date().toISOString()})
    .eq('id', body.id).eq('updated_at', body.updated_at).select('id');
  if (error) throw error;
  return data.length ? reply(200, {id: data[0].id}) : reply(409, {error: 'This idea changed. Refresh to see the latest version.'});
}
