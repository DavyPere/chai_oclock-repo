create or replace function public.caption_stage_post(p_post uuid,p_edition text,p_session uuid)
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
    if not exists(select 1 from public.content_packages c where c.id=staged.package_id and c.caption=post.caption_text and c.image_asset_id=post.asset_id) then
      raise exception 'staging_snapshot_changed';
    end if;
    update public.content_packages set intake_metadata=coalesce(intake_metadata,'{}'::jsonb)||jsonb_build_object('post_id',post.id,'post_code','CHAI-'||lpad(post.post_number::text,greatest(6,length(post.post_number::text)),'0')) where id=staged.package_id;
  end if;
  return query select staged.outcome::text,staged.package_id::uuid;
end $$;
