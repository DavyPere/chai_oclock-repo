create table public.caption_review_decisions (
 draft_id uuid primary key references public.caption_context_drafts(id),
 decision text not null check(decision in ('approve','request_changes','reject')),
 reviewer text not null check(length(trim(reviewer)) between 1 and 100),
 session_id uuid not null,
 note text not null check(length(note)<=2000),
 decided_at timestamptz not null default now()
);
alter table public.caption_review_decisions enable row level security;
revoke all on public.caption_review_decisions from public, anon, authenticated;
grant select,insert on public.caption_review_decisions to service_role;

create view public.caption_mobile_review with (security_invoker=true) as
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
left join public.caption_review_decisions r on r.draft_id=d.id;
revoke all on public.caption_mobile_review from public,anon,authenticated;
grant select on public.caption_mobile_review to service_role;
create function public.caption_mobile_decide(p_id uuid,p_revision text,p_decision text,p_reviewer text,p_session uuid,p_note text)
returns text language plpgsql set search_path='' as $$
declare v public.caption_mobile_review%rowtype;
begin
 lock table public.caption_context_sources,public.caption_context_corrections in share mode;
 perform 1 from public.caption_context_drafts where id=p_id for update;
 select * into v from public.caption_mobile_review where id=p_id;
 if not found then return 'missing'; end if;
 if v.decision is not null then return 'already_reviewed'; end if;
 if v.revision is distinct from p_revision then return 'refresh_required'; end if;
 if p_decision='approve' and v.approval_available is not true then return 'new_draft_required'; end if;
 insert into public.caption_review_decisions(draft_id,decision,reviewer,session_id,note) values(p_id,p_decision,trim(p_reviewer),p_session,trim(p_note));
 return 'recorded';
end $$;
revoke all on function public.caption_mobile_decide(uuid,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.caption_mobile_decide(uuid,text,text,text,uuid,text) to service_role;