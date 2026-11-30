-- Proposed additive schema for factual public-information editions.
-- Not a production migration. Review and test on an isolated database first.
begin;
create table public.editorial_editions (
  id uuid primary key default gen_random_uuid(),
  edition_date date not null,
  edition text not null check (edition in ('morning','evening')),
  source_refs jsonb not null check (jsonb_typeof(source_refs)='array' and jsonb_array_length(source_refs)>0),
  drive_file_id text not null check (drive_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  image_context text not null check (length(trim(image_context))>0),
  image_permission_confirmed boolean not null default false,
  created_at timestamptz not null default now()
);
create table public.editorial_revisions (
  id uuid primary key default gen_random_uuid(),
  edition_id uuid not null references public.editorial_editions(id) on delete restrict,
  revision_no integer not null check (revision_no>0),
  caption text not null check (length(trim(caption)) between 1 and 5000),
  created_at timestamptz not null default now(),
  unique (edition_id,revision_no),
  unique (edition_id,id)
);
create table public.editorial_review_events (
  id uuid primary key default gen_random_uuid(),
  edition_id uuid not null,
  revision_id uuid not null,
  decision text not null check (decision in ('revise','approve','reject')),
  feedback_kind text not null check (feedback_kind in ('one_off','factual_correction','format_preference','none')),
  feedback text,
  reviewer text not null check (length(trim(reviewer))>0),
  created_at timestamptz not null default now(),
  foreign key (edition_id,revision_id) references public.editorial_revisions(edition_id,id) on delete restrict,
  check (feedback_kind='none' or coalesce(length(trim(feedback)),0)>0)
);
-- Explicitly confirmed preferences for factual reporting, not audience or persuasion optimization.
create table public.editorial_format_preferences (
  id uuid primary key default gen_random_uuid(),
  preference_key text not null unique check (preference_key in ('language','length','date_format','source_attribution','paragraph_format','accessibility','factual_precision')),
  preference_value text not null check (length(trim(preference_value)) between 1 and 500),
  confirmed_by text not null check (length(trim(confirmed_by))>0),
  source_review_event_id uuid references public.editorial_review_events(id) on delete restrict,
  updated_at timestamptz not null default now()
);
create index editorial_editions_date_idx on public.editorial_editions(edition_date,edition);
create index editorial_review_events_revision_idx on public.editorial_review_events(revision_id,created_at);
alter table public.editorial_editions enable row level security;
alter table public.editorial_revisions enable row level security;
alter table public.editorial_review_events enable row level security;
alter table public.editorial_format_preferences enable row level security;
revoke all on public.editorial_editions,public.editorial_revisions,public.editorial_review_events,public.editorial_format_preferences from public,anon,authenticated;
grant select,insert on public.editorial_editions,public.editorial_revisions,public.editorial_review_events to service_role;
grant select,insert,update on public.editorial_format_preferences to service_role;
commit;
