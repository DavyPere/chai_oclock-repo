create table public.caption_manifesto_source_links (
  source_id uuid primary key references public.caption_context_sources(id),
  manifesto_id uuid not null references public.manifesto_items(id),
  linked_at timestamptz not null default now()
);
create index caption_manifesto_source_links_topic_idx on public.caption_manifesto_source_links(manifesto_id);
alter table public.caption_manifesto_source_links enable row level security;
revoke all on public.caption_manifesto_source_links from public,anon,authenticated;
grant select on public.caption_manifesto_source_links to service_role;

-- Carry forward previously verified editorial proposals under their exact recorded topic.
insert into public.caption_manifesto_source_links(source_id,manifesto_id)
select s.id,m.id from public.caption_context_sources s join public.manifesto_items m
  on s.source_ref='Reviewer’s requested wording · '||m.promise_text
where s.revoked_at is null and s.verified_by is not null and s.verified_at is not null;

create function public.caption_rework_source_ids(p_id uuid)
returns uuid[] language sql set search_path='' as $$
  with draft as (
    select source_ids,context_snapshot->'manifesto'->>'id' as manifesto_id
    from public.caption_context_drafts where id=p_id and deleted_at is null
  ), candidates as (
    select unnest(draft.source_ids) as source_id,0 as priority from draft
    union all
    select l.source_id,1 from draft
    join public.caption_manifesto_source_links l on l.manifesto_id::text=draft.manifesto_id
    join public.caption_context_sources s on s.id=l.source_id
      and s.revoked_at is null and s.verified_by is not null and s.verified_at is not null
  ), selected as (
    select source_id,min(priority) as priority from candidates group by source_id order by min(priority),source_id limit 10
  ) select coalesce(array_agg(source_id order by priority,source_id),'{}'::uuid[]) from selected;
$$;
revoke all on function public.caption_rework_source_ids(uuid) from public,anon,authenticated;
grant execute on function public.caption_rework_source_ids(uuid) to service_role;
