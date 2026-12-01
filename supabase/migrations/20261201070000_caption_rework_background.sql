alter table public.caption_rework add column attempt_id uuid;
grant update(status) on public.caption_rework to service_role;
create function public.caption_start_rework(p_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare attempt uuid;
begin
 insert into public.caption_rework as r(original_id,status,attempt_id,updated_at)
 select draft_id,'working',gen_random_uuid(),clock_timestamp()
 from public.caption_review_decisions where draft_id=p_id and decision='request_changes'
 on conflict(original_id) do update set status='working',attempt_id=excluded.attempt_id,updated_at=excluded.updated_at
 where r.status='failed' or (r.status='working' and r.updated_at<clock_timestamp()-interval '3 minutes')
 returning attempt_id into attempt;
 return attempt;
end $$;
create function public.caption_finish_rework(p_id uuid,p_attempt uuid,p_draft jsonb,p_expected jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare replacement uuid;
begin
 perform 1 from public.caption_rework where original_id=p_id and status='working' and attempt_id=p_attempt for update;
 if not found then return null; end if;
 select id into replacement from public.caption_context_save_checked(p_draft,p_expected);
 if replacement is not null then
  update public.caption_rework set status='ready',replacement_id=replacement,updated_at=clock_timestamp() where original_id=p_id;
 end if;
 return replacement;
end $$;
revoke all on function public.caption_start_rework(uuid) from public,anon,authenticated;
revoke all on function public.caption_finish_rework(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.caption_start_rework(uuid) to service_role;
grant execute on function public.caption_finish_rework(uuid,uuid,jsonb,jsonb) to service_role;