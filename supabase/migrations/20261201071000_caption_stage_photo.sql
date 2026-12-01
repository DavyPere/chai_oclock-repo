create table public.caption_staging_packages (
 draft_id uuid not null references public.caption_context_drafts(id),
 edition text not null check(edition in ('morning','evening')),
 asset_id uuid not null references public.assets(id),
 package_id uuid not null unique references public.content_packages(id),
 session_id uuid not null,
 staged_at timestamptz not null default now(),
 primary key(draft_id,edition,asset_id)
);
alter table public.caption_staging_packages enable row level security;
revoke all on public.caption_staging_packages from public,anon,authenticated;
grant select on public.caption_staging_packages to service_role;

create function public.caption_stage_photo(p_id uuid,p_revision text,p_edition text,p_asset uuid,p_session uuid,p_actor text)
returns table(outcome text,package_id uuid)
language plpgsql security definer set search_path='' as $$
declare v public.caption_mobile_review%rowtype;
declare package uuid;
declare stage_date date := (clock_timestamp() at time zone 'Africa/Nairobi')::date;
begin
 if p_edition is null or p_edition not in ('morning','evening') then
   return query select 'invalid_edition',null::uuid;return;
 end if;
 lock table public.caption_context_sources,public.caption_context_corrections in share mode;
 perform 1 from public.caption_context_drafts where id=p_id for update;
 select * into v from public.caption_mobile_review where id=p_id;
 if not found or v.decision is distinct from 'approve' or v.approval_available is not true or v.revision is distinct from p_revision
 or exists(select 1 from jsonb_array_elements(v.sources) s where s->>'source_ref' ilike 'Synthetic %' or s->>'verified_by' like 'fixture-%')
 then return query select 'approval_required',null::uuid;return;end if;
 if not exists(select 1 from public.assets a where a.id=p_asset and a.storage_bucket='source-media'
   and a.asset_type='source_image' and a.mime_type in ('image/jpeg','image/png','image/webp')
   and a.source in ('caption_staging_upload','field_report_upload')
   and exists(select 1 from storage.objects o where o.bucket_id=a.storage_bucket and o.name=a.storage_path))
 then return query select 'photo_unavailable',null::uuid;return;end if;
 select a.package_id into package from public.caption_staging_packages a
 where a.draft_id=p_id and a.edition=p_edition and a.asset_id=p_asset;
 if package is not null then return query select 'already_staged',package;return;end if;
 insert into public.content_packages(edition,content_type,headline,caption,staged_date,status,approved_at,image_asset_id,source_image_asset_id,submitted_by,intake_metadata)
 values(p_edition,'caption_photo','Photo and caption',v.result->>'caption',stage_date,'approved',v.decided_at,p_asset,p_asset,p_actor,jsonb_build_object('caption_draft_id',p_id,'mode','photo'))
 returning id into package;
 insert into public.caption_staging_packages(draft_id,edition,asset_id,package_id,session_id) values(p_id,p_edition,p_asset,package,p_session);
 return query select 'staged',package;
end $$;
revoke all on function public.caption_stage_photo(uuid,text,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.caption_stage_photo(uuid,text,text,uuid,uuid,text) to service_role;