alter table public.caption_rework
  add column stage text not null default 'starting',
  add column error_code text,
  add column error_detail text,
  add column attempt_count integer not null default 0,
  add column next_retry_at timestamptz;
grant update(stage,error_code,error_detail,updated_at,next_retry_at) on public.caption_rework to service_role;

create or replace function public.caption_start_rework(p_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare attempt uuid;
begin
  perform 1 from public.caption_context_drafts where id=p_id and deleted_at is null for update;
  if not found then return null;end if;
  insert into public.caption_rework as r(original_id,status,stage,attempt_id,attempt_count,updated_at)
  select draft_id,'working','loading',gen_random_uuid(),1,clock_timestamp()
  from public.caption_review_decisions where draft_id=p_id and decision='request_changes'
  on conflict(original_id) do update set status='working',stage='loading',attempt_id=excluded.attempt_id,
    attempt_count=r.attempt_count+1,error_code=null,error_detail=null,next_retry_at=null,updated_at=excluded.updated_at
  where (r.status='failed' or (r.status='working' and r.updated_at<clock_timestamp()-interval '3 minutes'))
    and (r.next_retry_at is null or r.next_retry_at<=clock_timestamp())
  returning attempt_id into attempt;
  return attempt;
end $$;

create or replace function public.caption_finish_rework(p_id uuid,p_attempt uuid,p_draft jsonb,p_expected jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare replacement uuid;
begin
  perform 1 from public.caption_context_drafts where id=p_id and deleted_at is null for update;
  if not found then return null;end if;
  perform 1 from public.caption_rework where original_id=p_id and status='working' and attempt_id=p_attempt for update;
  if not found then return null;end if;
  select saved.id into replacement from public.caption_context_save_checked(p_draft,p_expected) saved;
  if replacement is not null then
    update public.caption_rework set status='ready',stage='complete',replacement_id=replacement,
      error_code=null,error_detail=null,next_retry_at=null,updated_at=clock_timestamp() where original_id=p_id;
  end if;
  return replacement;
end $$;
