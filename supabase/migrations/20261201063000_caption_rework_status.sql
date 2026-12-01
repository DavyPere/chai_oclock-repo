create table public.caption_rework (
  original_id uuid primary key references public.caption_review_decisions(draft_id),
  status text not null check(status in ('working','ready','failed')),
  replacement_id uuid unique references public.caption_context_drafts(id),
  updated_at timestamptz not null default now(),
  check ((status='ready') = (replacement_id is not null)),
  check (original_id is distinct from replacement_id)
);
alter table public.caption_rework enable row level security;
revoke all on public.caption_rework from public,anon,authenticated;
grant select on public.caption_rework to service_role;