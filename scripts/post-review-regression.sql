-- Roll back every fixture and mutation. No post is published by these checks.
begin;
do $$
declare
  fixture_session uuid := gen_random_uuid();
  draft public.caption_mobile_review%rowtype;
  post_id uuid;
  asset uuid;
  group_a uuid;
  group_b uuid;
  batch uuid := gen_random_uuid();
  second_batch uuid := gen_random_uuid();
  shared_at timestamptz;
  outcome text;
  result record;
  baseline_shares bigint;
  baseline_groups bigint;
begin
  select v.* into draft from public.caption_mobile_review v
    join public.caption_staging_packages s on s.draft_id=v.id
    where v.approval_available and v.decision='approve'
    order by s.staged_at limit 1;
  if draft.id is null then raise exception 'A current approved staged pair is required to run this regression.'; end if;
  select s.asset_id into asset from public.caption_staging_packages s where s.draft_id=draft.id limit 1;
  insert into public.dashboard_sessions(id,token_hash,actor,expires_at)
    values(fixture_session,md5(gen_random_uuid()::text),'mobile-review-dashboard-v3',now()+interval '1 hour');

  post_id:=public.caption_create_post(draft.id,draft.revision,asset,fixture_session);
  select share_count,group_count into baseline_shares,baseline_groups from public.caption_post_library where id=post_id;
  if post_id is distinct from public.caption_create_post(draft.id,draft.revision,asset,fixture_session) then raise exception 'Pair retries created a second ID.'; end if;
  update public.caption_posts set status='review' where id=post_id;
  select * into result from public.caption_stage_post(post_id,'morning',fixture_session);
  if result.outcome<>'post_approval_required' then raise exception 'An unapproved pair reached staging.'; end if;
  outcome:=public.caption_decide_post(post_id,'approve','Regression fixture','',fixture_session);
  if outcome<>'recorded' then raise exception 'Pair approval failed.'; end if;

  insert into public.caption_whatsapp_groups(name) values('Regression A '||batch) returning id into group_a;
  insert into public.caption_whatsapp_groups(name) values('Regression B '||batch) returning id into group_b;
  shared_at:=clock_timestamp();
  outcome:=public.caption_record_shares(batch,post_id,array[group_a,group_b],shared_at,fixture_session);
  if outcome<>'recorded' then raise exception 'Share recording failed.'; end if;
  outcome:=public.caption_record_shares(batch,post_id,array[group_b,group_a],shared_at,fixture_session);
  if outcome<>'already_recorded' then raise exception 'Retry was not idempotent.'; end if;
  select * into result from public.caption_post_library where id=post_id;
  if result.share_count<>baseline_shares+2 or result.group_count<>baseline_groups+2 then raise exception 'First share counts incorrect.'; end if;
  perform public.caption_record_shares(second_batch,post_id,array[group_a,group_b],clock_timestamp(),fixture_session);
  select * into result from public.caption_post_library where id=post_id;
  if result.share_count<>baseline_shares+4 or result.group_count<>baseline_groups+2 then raise exception 'Repeat sharing counts incorrect.'; end if;
  update public.caption_share_batches set voided_at=now() where id=second_batch;
  select * into result from public.caption_post_library where id=post_id;
  if result.share_count<>baseline_shares+2 then raise exception 'Undo did not update counts.'; end if;

  begin
    perform public.caption_create_post(draft.id,draft.revision,asset,gen_random_uuid());
    raise exception 'Expired or missing session accepted.';
  exception when others then if sqlerrm<>'unauthorized' then raise; end if; end;
  begin
    perform public.caption_record_shares(batch,post_id,array[group_a],shared_at,fixture_session);
    raise exception 'Idempotency key accepted changed groups.';
  exception when others then if sqlerrm<>'request_conflict' then raise; end if; end;

  update public.caption_context_drafts d set result=jsonb_set(d.result,'{caption}',to_jsonb((d.result->>'caption')||' changed')) where d.id=draft.id;
  update public.caption_posts set status='review' where id=post_id;
  outcome:=public.caption_decide_post(post_id,'approve','Regression fixture','',fixture_session);
  if outcome<>'refresh_required' then raise exception 'Changed caption retained approval.'; end if;
  if (select evidence_current from public.caption_post_library where id=post_id) then raise exception 'Stale pair displayed current evidence.'; end if;
  update public.caption_posts set status='approved' where id=post_id;
  select * into result from public.caption_stage_post(post_id,'morning',fixture_session);
  if result.outcome<>'approval_required' then raise exception 'Stale caption reached staging.'; end if;

  if has_table_privilege('anon','public.caption_posts','SELECT') or has_function_privilege('anon','public.caption_create_post(uuid,text,uuid,uuid)','EXECUTE') then raise exception 'Public role has private access.'; end if;
  perform public.caption_open_daily_request();
  perform public.caption_open_daily_request();
end $$;
rollback;
select 'passed: pair identity, approval, staging protection, retry deduplication, repeat counts, undo, stale revisions and private access' as post_review_regression;
