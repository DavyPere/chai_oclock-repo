create table public.caption_ideas (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 1 and 160),
  notes text not null default '' check (length(notes) <= 5000),
  status text not null default 'new' check (status in ('new','used','archived')),
  created_session uuid references public.dashboard_sessions(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index caption_ideas_created_idx on public.caption_ideas(created_at desc,id);
alter table public.caption_ideas enable row level security;
revoke all on public.caption_ideas from public,anon,authenticated;
grant select,insert,update on public.caption_ideas to service_role;

alter table public.caption_context_drafts
  add column deleted_at timestamptz,
  add column deleted_session uuid references public.dashboard_sessions(id) on delete set null;

create or replace view public.caption_mobile_review with (security_invoker=true) as
select d.id,d.created_at,d.result,d.context_snapshot,s.sources,c.corrections,
 md5(jsonb_build_array(d.result,d.context_snapshot,s.sources,c.corrections,d.status)::text) as revision,
 (d.result->>'disposition'='draft' and d.status='review' and
 jsonb_array_length(s.sources)=cardinality(d.source_ids) and not exists (
 select 1 from jsonb_array_elements(s.sources) a where a->>'revoked_at' is not null or a->>'verified_by' is null or a->>'verified_at' is null or not exists(
 select 1 from jsonb_array_elements(d.context_snapshot->'sources') b where a->>'id'=b->>'id' and a->>'facts'=b->>'facts' and a->>'source_ref'=b->>'source_ref' and (a->>'verified_at')::timestamptz=(b->>'verified_at')::timestamptz))
 and c.normalized @> coalesce(d.context_snapshot->'verified_corrections','[]') and c.normalized <@ coalesce(d.context_snapshot->'verified_corrections','[]')) as approval_available,
 r.decision,r.reviewer,r.note,r.decided_at
from public.caption_context_drafts d
cross join lateral(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') sources from public.caption_context_sources t where t.id=any(d.source_ids)) s
cross join lateral(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') corrections,
 coalesce(jsonb_agg(jsonb_build_object('record_id',t.source_id,'source_ref',t.source_id,'field',t.field,'corrected_value',trim(t.corrected_value)) order by t.id),'[]') normalized
 from public.caption_context_corrections t where t.source_id=any(d.source_ids) and t.revoked_at is null and t.verified_at is not null and t.verified_by is not null) c
left join public.caption_review_decisions r on r.draft_id=d.id
where d.deleted_at is null;

create function public.caption_remove_draft(p_id uuid,p_revision text,p_session uuid)
returns text language plpgsql security definer set search_path='' as $$
declare current_revision text;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session
    and actor='mobile-review-dashboard-v3' and expires_at>clock_timestamp()) then
    raise exception 'Reviewer access required';
  end if;
  perform 1 from public.caption_context_drafts where id=p_id for update;
  if not found then return 'not_found'; end if;
  if exists(select 1 from public.caption_context_drafts where id=p_id and deleted_at is not null) then
    return 'deleted';
  end if;
  select revision into current_revision from public.caption_mobile_review where id=p_id;
  if current_revision is distinct from p_revision then return 'refresh_required'; end if;
  update public.caption_context_drafts set deleted_at=clock_timestamp(),deleted_session=p_session where id=p_id;
  update public.caption_rework set status='failed',updated_at=clock_timestamp()
    where original_id=p_id and status='working';
  update public.content_packages set status='rejected',approved_at=null
    where published_at is null and status<>'published'
      and (intake_metadata->>'caption_draft_id'=p_id::text
        or id in (select package_id from public.caption_staging_packages where draft_id=p_id));
  return 'deleted';
end $$;
revoke all on function public.caption_remove_draft(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.caption_remove_draft(uuid,text,uuid) to service_role;
