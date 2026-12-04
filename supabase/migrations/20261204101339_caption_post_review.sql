create table public.caption_posts (
  id uuid primary key default gen_random_uuid(),
  post_number bigint generated always as identity unique,
  draft_id uuid not null references public.caption_context_drafts(id),
  draft_revision text not null check (draft_revision ~ '^[0-9a-f]{32}$'),
  caption_text text not null,
  asset_id uuid not null references public.assets(id),
  status text not null default 'review' check (status in ('review','approved','rejected')),
  photo_cleared boolean not null check (photo_cleared),
  review_note text not null default '' check (length(review_note) <= 2000),
  reviewed_by text,
  reviewed_at timestamptz,
  created_session uuid not null,
  created_at timestamptz not null default now(),
  unique (draft_id,draft_revision,asset_id)
);
create index caption_posts_draft on public.caption_posts(draft_id);
create index caption_posts_asset on public.caption_posts(asset_id);

create table public.caption_whatsapp_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  created_at timestamptz not null default now()
);
create unique index caption_whatsapp_group_name on public.caption_whatsapp_groups(lower(btrim(name)));

create table public.caption_share_batches (
  id uuid primary key,
  post_id uuid not null references public.caption_posts(id),
  shared_at timestamptz not null,
  recorded_session uuid not null,
  recorded_at timestamptz not null default now(),
  voided_at timestamptz
);
create index caption_share_batches_post on public.caption_share_batches(post_id);
create table public.caption_share_events (
  batch_id uuid not null references public.caption_share_batches(id),
  group_id uuid not null references public.caption_whatsapp_groups(id),
  primary key(batch_id,group_id)
);
create index caption_share_events_group on public.caption_share_events(group_id);

create table public.caption_daily_requests (
  request_date date primary key,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_session uuid
);

alter table public.caption_posts enable row level security;
alter table public.caption_whatsapp_groups enable row level security;
alter table public.caption_share_batches enable row level security;
alter table public.caption_share_events enable row level security;
alter table public.caption_daily_requests enable row level security;
revoke all on public.caption_posts,public.caption_whatsapp_groups,public.caption_share_batches,public.caption_share_events,public.caption_daily_requests from public,anon,authenticated;
grant select,insert,update on public.caption_posts,public.caption_whatsapp_groups,public.caption_share_batches,public.caption_share_events,public.caption_daily_requests to service_role;
grant usage,select on sequence public.caption_posts_post_number_seq to service_role;

create function public.caption_open_daily_request() returns void
language sql security definer set search_path='' as $$
  insert into public.caption_daily_requests(request_date,requested_at)
  select (now() at time zone 'Africa/Nairobi')::date,
    ((now() at time zone 'Africa/Nairobi')::date + time '06:00') at time zone 'Africa/Nairobi'
  where (now() at time zone 'Africa/Nairobi')::time >= time '06:00'
  on conflict (request_date) do nothing;
$$;

create function public.caption_create_post(p_draft uuid,p_revision text,p_asset uuid,p_session uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare v public.caption_mobile_review%rowtype;
declare post_id uuid;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>now()) then raise exception 'unauthorized'; end if;
  lock table public.caption_context_sources,public.caption_context_corrections in share mode;
  perform 1 from public.caption_context_drafts where id=p_draft for update;
  select * into v from public.caption_mobile_review where id=p_draft;
  if not found or v.approval_available is not true or v.revision is distinct from p_revision
    or coalesce(v.decision,'') not in ('','approve')
    or exists(select 1 from jsonb_array_elements(v.sources) s where s->>'source_ref' ilike 'Synthetic %' or s->>'verified_by' like 'fixture-%')
    then raise exception 'current_verified_caption_required'; end if;
  if not exists(select 1 from public.assets a where a.id=p_asset and a.storage_bucket='source-media'
    and a.asset_type='source_image' and a.source in ('caption_staging_upload','field_report_upload')
    and a.mime_type in ('image/jpeg','image/png','image/webp')
    and exists(select 1 from storage.objects o where o.bucket_id=a.storage_bucket and o.name=a.storage_path))
    then raise exception 'photo_unavailable'; end if;
  insert into public.caption_posts(draft_id,draft_revision,caption_text,asset_id,photo_cleared,created_session)
  values(p_draft,p_revision,v.result->>'caption',p_asset,true,p_session)
  on conflict(draft_id,draft_revision,asset_id) do nothing returning id into post_id;
  if post_id is null then select id into post_id from public.caption_posts where draft_id=p_draft and draft_revision=p_revision and asset_id=p_asset; end if;
  return post_id;
end $$;

create function public.caption_decide_post(p_post uuid,p_decision text,p_reviewer text,p_note text,p_session uuid)
returns text language plpgsql security definer set search_path='' as $$
declare post public.caption_posts%rowtype;
declare v public.caption_mobile_review%rowtype;
declare result text;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>now()) then raise exception 'unauthorized'; end if;
  if p_decision is null or p_decision not in ('approve','reject') or length(btrim(coalesce(p_reviewer,''))) not between 1 and 100 or length(coalesce(p_note,''))>2000 then raise exception 'invalid_decision'; end if;
  lock table public.caption_context_sources,public.caption_context_corrections in share mode;
  perform 1 from public.caption_context_drafts where id=(select draft_id from public.caption_posts where id=p_post) for update;
  select * into post from public.caption_posts where id=p_post for update;
  if not found then return 'missing'; end if;
  if post.status<>'review' then return 'already_reviewed'; end if;
  if p_decision='approve' then
    select * into v from public.caption_mobile_review where id=post.draft_id;
    if v.approval_available is not true or v.revision is distinct from post.draft_revision or coalesce(v.decision,'') not in ('','approve') then return 'refresh_required'; end if;
    if not exists(select 1 from public.assets a join storage.objects o on o.bucket_id=a.storage_bucket and o.name=a.storage_path where a.id=post.asset_id) then return 'photo_unavailable'; end if;
    if v.decision is null then
      result:=public.caption_mobile_decide(post.draft_id,post.draft_revision,'approve',p_reviewer,p_session,coalesce(p_note,''));
      if result<>'recorded' then return result; end if;
    end if;
  end if;
  update public.caption_posts set status=case p_decision when 'approve' then 'approved' else 'rejected' end,
    reviewed_by=btrim(p_reviewer),review_note=coalesce(p_note,''),reviewed_at=now() where id=p_post;
  return 'recorded';
end $$;

create function public.caption_stage_post(p_post uuid,p_edition text,p_session uuid)
returns table(outcome text,package_id uuid)
language plpgsql security definer set search_path='' as $$
declare post public.caption_posts%rowtype;
declare staged record;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>now()) then raise exception 'unauthorized'; end if;
  lock table public.caption_context_sources,public.caption_context_corrections in share mode;
  perform 1 from public.caption_context_drafts where id=(select draft_id from public.caption_posts where id=p_post) for update;
  select * into post from public.caption_posts where id=p_post for update;
  if not found or post.status<>'approved' then return query select 'post_approval_required',null::uuid;return;end if;
  select * into staged from public.caption_stage_photo(post.draft_id,post.draft_revision,p_edition,post.asset_id,p_session,'post-review');
  if staged.package_id is not null then
    update public.content_packages set intake_metadata=coalesce(intake_metadata,'{}'::jsonb)||jsonb_build_object('post_id',post.id,'post_code','CHAI-'||lpad(post.post_number::text,greatest(6,length(post.post_number::text)),'0')) where id=staged.package_id;
  end if;
  return query select staged.outcome::text,staged.package_id::uuid;
end $$;

create function public.caption_record_shares(p_request uuid,p_post uuid,p_groups uuid[],p_shared_at timestamptz,p_session uuid)
returns text language plpgsql security definer set search_path='' as $$
declare existing public.caption_share_batches%rowtype;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>now()) then raise exception 'unauthorized'; end if;
  if p_request is null or p_shared_at is null or p_shared_at>now()+interval '5 minutes' or p_groups is null or cardinality(p_groups) not between 1 and 100 or exists(select 1 from unnest(p_groups) g where g is null) then raise exception 'invalid_share'; end if;
  if cardinality(p_groups)<>(select count(distinct g) from unnest(p_groups) g) or cardinality(p_groups)<>(select count(*) from public.caption_whatsapp_groups where id=any(p_groups)) then raise exception 'invalid_groups'; end if;
  if not exists(select 1 from public.caption_posts where id=p_post and status='approved' and reviewed_at<=p_shared_at) then raise exception 'approved_post_required'; end if;
  insert into public.caption_share_batches(id,post_id,shared_at,recorded_session) values(p_request,p_post,p_shared_at,p_session) on conflict(id) do nothing;
  select * into existing from public.caption_share_batches where id=p_request for update;
  if existing.post_id<>p_post or existing.shared_at<>p_shared_at or existing.recorded_session<>p_session or existing.voided_at is not null then raise exception 'request_conflict'; end if;
  if exists(select 1 from public.caption_share_events where batch_id=p_request) then
    if (select array_agg(group_id order by group_id) from public.caption_share_events where batch_id=p_request) is distinct from (select array_agg(g order by g) from unnest(p_groups) g) then raise exception 'request_conflict'; end if;
    return 'already_recorded';
  end if;
  insert into public.caption_share_events(batch_id,group_id) select p_request,g from unnest(p_groups) g;
  return 'recorded';
end $$;

create view public.caption_post_library with(security_invoker=true) as
select p.*, 'CHAI-'||lpad(p.post_number::text,greatest(6,length(p.post_number::text)),'0') as post_code,
  coalesce(v.approval_available and v.revision=p.draft_revision and coalesce(v.decision,'') in ('','approve'),false) as evidence_current,
  a.storage_bucket,a.storage_path,
  (select count(*) from public.caption_share_batches b join public.caption_share_events e on e.batch_id=b.id where b.post_id=p.id and b.voided_at is null) as share_count,
  (select count(distinct e.group_id) from public.caption_share_batches b join public.caption_share_events e on e.batch_id=b.id where b.post_id=p.id and b.voided_at is null) as group_count,
  (select count(*) from public.caption_posts other join public.caption_share_batches b on b.post_id=other.id join public.caption_share_events e on e.batch_id=b.id where other.asset_id=p.asset_id and b.voided_at is null) as photo_share_count,
  (select max(shared_at) from public.caption_share_batches where post_id=p.id and voided_at is null) as last_shared_at
from public.caption_posts p
join public.caption_mobile_review v on v.id=p.draft_id
join public.assets a on a.id=p.asset_id;
revoke all on public.caption_post_library from public,anon,authenticated;
grant select on public.caption_post_library to service_role;

revoke all on function public.caption_open_daily_request(),public.caption_create_post(uuid,text,uuid,uuid),public.caption_decide_post(uuid,text,text,text,uuid),public.caption_stage_post(uuid,text,uuid),public.caption_record_shares(uuid,uuid,uuid[],timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.caption_open_daily_request(),public.caption_create_post(uuid,text,uuid,uuid),public.caption_decide_post(uuid,text,text,text,uuid),public.caption_stage_post(uuid,text,uuid),public.caption_record_shares(uuid,uuid,uuid[],timestamptz,uuid) to service_role;

-- Existing staged pairs enter the combined review queue with their existing photograph.
insert into public.caption_posts(draft_id,draft_revision,caption_text,asset_id,photo_cleared,created_session,created_at)
select distinct on(s.draft_id,s.asset_id) s.draft_id,v.revision,v.result->>'caption',s.asset_id,true,s.session_id,s.staged_at
from public.caption_staging_packages s join public.caption_mobile_review v on v.id=s.draft_id
where v.result->>'disposition'='draft'
order by s.draft_id,s.asset_id,s.staged_at
on conflict(draft_id,draft_revision,asset_id) do nothing;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('chai-daily-preparation','0 3 * * *','select public.caption_open_daily_request()');
select public.caption_open_daily_request();
