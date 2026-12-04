-- Only approved, locked commitment wording linked to a registered manifesto point is eligible.
create view public.manifesto_caption_options with (security_invoker=true) as
select mi.id as manifesto_id,mi.pillar,mi.promise_text,mi.status as manifesto_status,
  mi.source_reference as manifesto_source,mi.updated_at as manifesto_updated_at,
  m.id as message_id,m.message_id as message_code,m.exact_text,m.language_code,
  m.source_reference as message_source,m.updated_at as message_updated_at,m.manifesto_pair_key,
  md5(jsonb_build_array(mi.id,mi.pillar,mi.promise_text,mi.status,mi.source_reference,mi.updated_at,
    m.id,m.exact_text,m.language_code,m.source_reference,m.updated_at,m.manifesto_pair_key)::text) as revision
from public.manifesto_items mi
join public.message_bank_items canonical on canonical.exact_text=mi.promise_text
  and canonical.language_code='en' and canonical.status='approved' and canonical.wording_locked
  and canonical.category='manifesto_commitment' and canonical.manifesto_pair_key is not null
join public.message_bank_items m on m.manifesto_pair_key=canonical.manifesto_pair_key
  and m.status='approved' and m.wording_locked and m.claim_type in ('commitment','aspiration')
where nullif(trim(mi.source_reference),'') is not null and nullif(trim(m.source_reference),'') is not null;
revoke all on public.manifesto_caption_options from public,anon,authenticated;
grant select on public.manifesto_caption_options to service_role;

create table public.manifesto_caption_requests (
  id uuid primary key,
  manifesto_id uuid not null references public.manifesto_items(id),
  message_id uuid not null references public.message_bank_items(id),
  source_id uuid not null references public.caption_context_sources(id),
  revision text not null,
  snapshot jsonb not null,
  variant_count integer not null check(variant_count in (1,2)),
  status text not null default 'working' check(status in ('working','ready','failed')),
  attempt_id uuid not null default gen_random_uuid(),
  draft_ids uuid[] not null default '{}',
  error_code text,
  created_session uuid references public.dashboard_sessions(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index manifesto_caption_requests_created_idx on public.manifesto_caption_requests(created_at desc);
alter table public.manifesto_caption_requests enable row level security;
revoke all on public.manifesto_caption_requests from public,anon,authenticated;
grant select,update on public.manifesto_caption_requests to service_role;

create function public.manifesto_caption_start(p_id uuid,p_manifesto uuid,p_message uuid,p_revision text,p_count integer,p_session uuid,p_retry boolean default false)
returns table(request_id uuid,attempt uuid,should_run boolean)
language plpgsql security definer set search_path='' as $$
declare option public.manifesto_caption_options%rowtype;
declare job public.manifesto_caption_requests%rowtype;
declare source uuid;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>clock_timestamp()) then
    raise exception 'Reviewer access required';
  end if;
  if p_count is null or p_count not in (1,2) then raise exception 'Invalid caption count';end if;
  perform pg_advisory_xact_lock(hashtext('chai-manifesto-caption-generation'));
  select * into job from public.manifesto_caption_requests where id=p_id for update;
  if found then
    if job.manifesto_id<>p_manifesto or job.message_id<>p_message or job.variant_count<>p_count or job.revision<>p_revision then
      raise exception 'Request already used';
    end if;
    if job.status='ready' or (job.status='working' and job.updated_at>clock_timestamp()-interval '3 minutes') or not p_retry then
      return query select job.id,job.attempt_id,false;return;
    end if;
  elsif p_retry then
    raise exception 'Request unavailable';
  end if;
  select * into option from public.manifesto_caption_options where manifesto_id=p_manifesto and message_id=p_message and revision=p_revision limit 1;
  if not found then raise exception 'Approved commitment changed';end if;
  if exists(select 1 from public.manifesto_caption_requests where status='working' and updated_at>clock_timestamp()-interval '3 minutes') then
    raise exception 'Another caption request is running';
  end if;
  update public.manifesto_caption_requests set status='failed',error_code='interrupted',updated_at=clock_timestamp() where status='working';
  if job.id is not null then
    update public.manifesto_caption_requests set status='working',error_code=null,attempt_id=gen_random_uuid(),updated_at=clock_timestamp() where id=p_id returning * into job;
  else
    insert into public.caption_context_sources(source_ref,facts,verified_by,verified_at)
    values(option.manifesto_source||' · '||option.manifesto_pair_key||' · Approved commitment',
      'The manifesto register lists '||quote_literal(option.promise_text)||' under '||option.pillar||' with status '||quote_literal(option.manifesto_status)||'. Source: '||option.manifesto_source||'. The approved '||option.language_code||' commitment wording is '||quote_literal(option.exact_text)||'. Wording source: '||option.message_source||'. These sources establish the stated proposal or commitment only. They do not establish completed work or outcomes.',
      'Approved manifesto register and locked Messaging Bank commitment',clock_timestamp()) returning id into source;
    insert into public.manifesto_caption_requests(id,manifesto_id,message_id,source_id,revision,snapshot,variant_count,created_session)
      values(p_id,p_manifesto,p_message,source,p_revision,to_jsonb(option),p_count,p_session) returning * into job;
  end if;
  return query select job.id,job.attempt_id,true;
end $$;
revoke all on function public.manifesto_caption_start(uuid,uuid,uuid,text,integer,uuid,boolean) from public,anon,authenticated;
grant execute on function public.manifesto_caption_start(uuid,uuid,uuid,text,integer,uuid,boolean) to service_role;

create function public.manifesto_caption_save(p_id uuid,p_attempt uuid,p_slot integer,p_draft jsonb,p_expected jsonb)
returns table(id uuid) language plpgsql security definer set search_path='' as $$
declare job public.manifesto_caption_requests%rowtype;
declare saved uuid;
begin
  select * into job from public.manifesto_caption_requests where manifesto_caption_requests.id=p_id for update;
  if not found or job.status<>'working' or job.attempt_id<>p_attempt or p_slot<>cardinality(job.draft_ids)+1 or p_slot>job.variant_count then return;end if;
  -- Prevent approval/wording changes during a model invocation from persisting a draft.
  lock table public.manifesto_items,public.message_bank_items in share mode;
  if not exists(select 1 from public.manifesto_caption_options where manifesto_id=job.manifesto_id and message_id=job.message_id and revision=job.revision) then
    raise exception 'Commitment changed';
  end if;
  if p_draft->'source_ids'<>jsonb_build_array(job.source_id) then raise exception 'Invalid source';end if;
  select checked.id into saved from public.caption_context_save_checked(p_draft,p_expected) checked;
  if saved is null then raise exception 'Context changed';end if;
  update public.manifesto_caption_requests set draft_ids=array_append(draft_ids,saved),
    status=case when p_slot=variant_count then 'ready' else 'working' end,updated_at=clock_timestamp()
    where manifesto_caption_requests.id=p_id;
  return query select saved;
end $$;
revoke all on function public.manifesto_caption_save(uuid,uuid,integer,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.manifesto_caption_save(uuid,uuid,integer,jsonb,jsonb) to service_role;

-- New entries need their own stable wording identifier, as the imported register now requires one.
alter table public.message_bank_items alter column message_id set default ('CHAI-MSG-'||gen_random_uuid()::text);

create function public.invalidate_manifesto_caption_sources()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if TG_TABLE_NAME='message_bank_items' then
    update public.caption_context_sources set revoked_at=clock_timestamp()
    where revoked_at is null and id in (select source_id from public.manifesto_caption_requests
      where message_id=old.id or snapshot->>'manifesto_pair_key'=old.manifesto_pair_key);
  else
    update public.caption_context_sources set revoked_at=clock_timestamp()
    where revoked_at is null and id in (select source_id from public.manifesto_caption_requests where manifesto_id=old.id);
  end if;
  return new;
end $$;
revoke all on function public.invalidate_manifesto_caption_sources() from public,anon,authenticated;
create trigger manifesto_caption_source_changed after update of pillar,promise_text,status,source_reference on public.manifesto_items
for each row when (old.pillar is distinct from new.pillar or old.promise_text is distinct from new.promise_text
  or old.status is distinct from new.status or old.source_reference is distinct from new.source_reference)
execute function public.invalidate_manifesto_caption_sources();
create trigger manifesto_caption_commitment_changed after update of exact_text,source_reference,status,wording_locked,language_code,manifesto_pair_key on public.message_bank_items
for each row when (old.exact_text is distinct from new.exact_text or old.source_reference is distinct from new.source_reference
  or old.status is distinct from new.status or old.wording_locked is distinct from new.wording_locked
  or old.language_code is distinct from new.language_code or old.manifesto_pair_key is distinct from new.manifesto_pair_key)
execute function public.invalidate_manifesto_caption_sources();
