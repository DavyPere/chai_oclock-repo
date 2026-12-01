create table public.caption_revision_comments (
 id uuid primary key default gen_random_uuid(),
 draft_id uuid not null references public.caption_rework(replacement_id),
 session_id uuid not null,
 reviewer text not null check(length(btrim(reviewer)) between 1 and 100),
 comment text not null check(length(btrim(comment)) between 1 and 2000),
 created_at timestamptz not null default now()
);
create index caption_revision_comments_draft_created on public.caption_revision_comments(draft_id,created_at,id);
alter table public.caption_revision_comments enable row level security;
revoke all on public.caption_revision_comments from public,anon,authenticated;
grant select,insert on public.caption_revision_comments to service_role;