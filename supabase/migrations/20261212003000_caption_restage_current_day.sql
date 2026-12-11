CREATE OR REPLACE FUNCTION public.caption_stage_photo(
  p_id uuid, p_revision text, p_edition text, p_asset uuid, p_session uuid, p_actor text
)
RETURNS TABLE(outcome text, package_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v public.caption_mobile_review%rowtype;
  package uuid;
  stage_date date := (clock_timestamp() AT TIME ZONE 'Africa/Nairobi')::date;
BEGIN
  IF p_edition IS NULL OR p_edition NOT IN ('morning','evening') THEN
    RETURN QUERY SELECT 'invalid_edition', NULL::uuid;
    RETURN;
  END IF;
  LOCK TABLE public.caption_context_sources, public.caption_context_corrections IN SHARE MODE;
  PERFORM 1 FROM public.caption_context_drafts WHERE id=p_id FOR UPDATE;
  SELECT * INTO v FROM public.caption_mobile_review WHERE id=p_id;
  IF NOT FOUND OR v.decision IS DISTINCT FROM 'approve'
     OR v.approval_available IS NOT TRUE OR v.revision IS DISTINCT FROM p_revision
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v.sources) s
       WHERE s->>'source_ref' ILIKE 'Synthetic %' OR s->>'verified_by' LIKE 'fixture-%'
     ) THEN
    RETURN QUERY SELECT 'approval_required', NULL::uuid;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.assets a
    WHERE a.id=p_asset AND a.storage_bucket='source-media'
      AND a.asset_type='source_image'
      AND a.mime_type IN ('image/jpeg','image/png','image/webp')
      AND a.source IN ('caption_staging_upload','field_report_upload')
      AND EXISTS (
        SELECT 1 FROM storage.objects o
        WHERE o.bucket_id=a.storage_bucket AND o.name=a.storage_path
      )
  ) THEN
    RETURN QUERY SELECT 'photo_unavailable', NULL::uuid;
    RETURN;
  END IF;

  -- Same-day retries reuse the exact approved snapshot.
  -- An explicit request on a later day creates a package dated for that day.
  SELECT a.package_id INTO package
  FROM public.caption_staging_packages a
  JOIN public.content_packages c ON c.id=a.package_id
  WHERE a.draft_id=p_id AND a.edition=p_edition AND a.asset_id=p_asset
    AND c.staged_date=stage_date AND c.status='approved'
    AND c.caption=v.result->>'caption' AND c.image_asset_id=p_asset;
  IF package IS NOT NULL THEN
    RETURN QUERY SELECT 'already_staged', package;
    RETURN;
  END IF;

  INSERT INTO public.content_packages(
    edition,content_type,headline,caption,staged_date,status,approved_at,
    image_asset_id,source_image_asset_id,submitted_by,intake_metadata
  )
  VALUES (
    p_edition,'caption_photo','Photo and caption',v.result->>'caption',
    stage_date,'approved',v.decided_at,p_asset,p_asset,p_actor,
    jsonb_build_object('caption_draft_id',p_id,'mode','photo')
  )
  RETURNING id INTO package;
  INSERT INTO public.caption_staging_packages(
    draft_id,edition,asset_id,package_id,session_id
  ) VALUES (p_id,p_edition,p_asset,package,p_session)
  ON CONFLICT (draft_id,edition,asset_id) DO UPDATE
  SET package_id=EXCLUDED.package_id, session_id=EXCLUDED.session_id,
      staged_at=clock_timestamp();
  RETURN QUERY SELECT 'staged', package;
END
$function$;
