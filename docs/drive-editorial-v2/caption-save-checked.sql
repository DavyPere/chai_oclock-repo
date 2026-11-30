-- Compare the source snapshot at the same database statement that persists a review-only draft.
create function public.caption_context_save_checked(p_draft jsonb, p_expected jsonb)
returns table(id uuid) language sql security invoker set search_path = '' as $$
 with requested as (
  select array(select value::uuid from jsonb_array_elements_text(p_draft->'source_ids')) as ids,
         array(select (value->>'id')::uuid from jsonb_array_elements(p_expected->'messages')) as mids
 ), actual as (
  select
   coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from
    (select id,source_ref,facts,verified_by,verified_at,revoked_at from public.caption_context_sources
     where id=any(requested.ids) and revoked_at is null) s),'[]'::jsonb) as sources,
   coalesce((select jsonb_agg(to_jsonb(p) order by p.preference_key) from
    (select preference_key,preference_value,confirmed_by,confirmed_at from public.caption_context_preferences) p),'[]'::jsonb) as preferences,
   coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from
    (select id,source_id,field,corrected_value,verified_by,verified_at,revoked_at from public.caption_context_corrections
     where source_id=any(requested.ids) and revoked_at is null) c),'[]'::jsonb) as corrections,
   coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from
    (select id,status,wording_locked,claim_type,verification_status,exact_text,caption_exact,source_url,source_reference,language_code,updated_at
     from public.message_bank_items where id=any(requested.mids) and status='approved' and wording_locked=true) m),'[]'::jsonb) as messages
  from requested
 ), expected as (
  select
   coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from jsonb_to_recordset(p_expected->'sources') as s(id uuid,source_ref text,facts text,verified_by text,verified_at timestamptz,revoked_at timestamptz)),'[]'::jsonb) as sources,
   coalesce((select jsonb_agg(to_jsonb(p) order by p.preference_key) from jsonb_to_recordset(p_expected->'preferences') as p(preference_key text,preference_value text,confirmed_by text,confirmed_at timestamptz)),'[]'::jsonb) as preferences,
   coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from jsonb_to_recordset(p_expected->'corrections') as c(id uuid,source_id uuid,field text,corrected_value text,verified_by text,verified_at timestamptz,revoked_at timestamptz)),'[]'::jsonb) as corrections,
   coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from jsonb_to_recordset(p_expected->'messages') as m(id uuid,status text,wording_locked boolean,claim_type text,verification_status text,exact_text text,caption_exact text,source_url text,source_reference text,language_code text,updated_at timestamptz)),'[]'::jsonb) as messages
 )
 insert into public.caption_context_drafts as d(source_ids,context_snapshot,result,prompt_version,model,status)
 select requested.ids,p_draft->'context_snapshot',p_draft->'result',p_draft->>'prompt_version',p_draft->>'model','review'
 from requested,actual,expected
 where cardinality(requested.ids) between 1 and 10
 and jsonb_array_length(actual.sources)=cardinality(requested.ids)
 and actual.sources=expected.sources and actual.preferences=expected.preferences
 and actual.corrections=expected.corrections and actual.messages=expected.messages
 returning d.id;
$$;
revoke all on function public.caption_context_save_checked(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.caption_context_save_checked(jsonb,jsonb) to service_role;
