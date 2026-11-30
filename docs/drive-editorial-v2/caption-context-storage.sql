-- Additive, private factual caption context; independent of legacy Canva and proposed edition tables.
create table public.caption_context_sources (
 id uuid primary key default gen_random_uuid(),
 source_ref text not null check (length(trim(source_ref)) between 1 and 1000),
 facts text not null check (length(trim(facts)) between 1 and 8000),
 verified_by text not null check (length(trim(verified_by)) between 1 and 200),
 verified_at timestamptz not null default now(),
 revoked_at timestamptz
);
create table public.caption_context_preferences (
 preference_key text primary key,
 preference_value text not null,
 confirmed_by text not null check (length(trim(confirmed_by)) between 1 and 200),
 confirmed_at timestamptz not null default now(),
 check ((preference_key='language' and preference_value in ('en','sw'))
 or (preference_key='length' and preference_value in ('brief','standard'))
 or (preference_key='date_format' and preference_value in ('iso','day_month_year'))
 or (preference_key='source_attribution' and preference_value in ('inline','end'))
 or (preference_key='paragraph_format' and preference_value in ('single','multiple'))
 or (preference_key='accessibility' and preference_value in ('plain_language','standard'))
 or (preference_key='factual_precision' and preference_value='explicit_uncertainty'))
);
create table public.caption_context_corrections (
 id uuid primary key default gen_random_uuid(),
 source_id uuid not null references public.caption_context_sources(id) on delete restrict,
 field text not null check(field in ('date','time','location','name','quantity','status','attribution')),
 corrected_value text not null check(length(trim(corrected_value)) between 1 and 500),
 verified_by text not null check(length(trim(verified_by)) between 1 and 200),
 verified_at timestamptz not null default now(),
 revoked_at timestamptz
);
create unique index caption_context_active_correction on public.caption_context_corrections(source_id,field) where revoked_at is null;
create table public.caption_context_drafts (
 id uuid primary key default gen_random_uuid(),
 source_ids uuid[] not null check(cardinality(source_ids) between 1 and 10),
 context_snapshot jsonb not null check(jsonb_typeof(context_snapshot)='object'),
 result jsonb not null check(jsonb_typeof(result)='object'),
 prompt_version text not null,
 model text not null,
 status text not null default 'review' check(status='review'),
 created_at timestamptz not null default now()
);
alter table public.caption_context_sources enable row level security;
alter table public.caption_context_preferences enable row level security;
alter table public.caption_context_corrections enable row level security;
alter table public.caption_context_drafts enable row level security;
revoke all on public.caption_context_sources,public.caption_context_preferences,public.caption_context_corrections,public.caption_context_drafts from public,anon,authenticated,service_role;
grant select,insert on public.caption_context_sources,public.caption_context_corrections,public.caption_context_drafts to service_role;
grant update(revoked_at) on public.caption_context_sources,public.caption_context_corrections to service_role;
grant select,insert,update,delete on public.caption_context_preferences to service_role;
-- Migration assertions: if permissions are not correct the migration fails.
do $$
declare t text; r text;
begin
 foreach t in array array['caption_context_sources','caption_context_preferences','caption_context_corrections','caption_context_drafts'] loop
  foreach r in array array['anon','authenticated'] loop
   if has_table_privilege(r,'public.'||t,'SELECT,INSERT,UPDATE,DELETE') then
     raise exception 'unexpected client access to %',t;
   end if;
  end loop;
  if not has_table_privilege('service_role','public.'||t,'SELECT') then raise exception 'service read missing'; end if;
 end loop;
end $$;
