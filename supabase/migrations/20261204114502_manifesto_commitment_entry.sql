create function public.manifesto_commitment_create(p_request uuid,p_manifesto uuid,p_text text,p_language text,p_session uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare topic public.manifesto_items%rowtype;
declare canonical public.message_bank_items%rowtype;
declare existing public.message_bank_items%rowtype;
declare saved uuid;
declare key text:='chai-commitment-'||p_request::text;
begin
  if not exists(select 1 from public.dashboard_sessions where id=p_session and actor='mobile-review-dashboard-v3' and expires_at>clock_timestamp()) then
    raise exception 'Reviewer access required';
  end if;
  if p_request is null or p_language is null or p_language not in ('en','sw') or nullif(trim(p_text),'') is null or length(p_text)>5000 then
    raise exception 'Invalid commitment';
  end if;
  perform pg_advisory_xact_lock(hashtext(key));
  select * into topic from public.manifesto_items where id=p_manifesto;
  if not found then raise exception 'Manifesto point unavailable';end if;
  select * into canonical from public.message_bank_items where exact_text=topic.promise_text
    and language_code='en' and status='approved' and wording_locked and category='manifesto_commitment'
    and manifesto_pair_key is not null limit 1;
  if not found then raise exception 'Approved manifesto point unavailable';end if;
  select * into existing from public.message_bank_items where canonical_key=key limit 1;
  if found then
    if existing.exact_text<>trim(p_text) or existing.language_code<>p_language or existing.manifesto_pair_key<>canonical.manifesto_pair_key then
      raise exception 'Request already used';
    end if;
    return existing.id;
  end if;
  saved:=public.create_message_bank_item('Commitment · '||topic.promise_text,'manifesto_commitment',canonical.pillar_id,
    trim(p_text),null,null,'commitment','not_required',null,
    'Reviewer-declared proposed commitment · '||topic.promise_text||' · '||canonical.manifesto_pair_key,
    'User-authored proposed commitment. This declaration is separate from the original manifesto document and requires wording approval.',
    null,null,null,'mobile-review-dashboard-v3');
  update public.message_bank_items set canonical_key=key,topic=topic.promise_text,
    manifesto_pair_key=canonical.manifesto_pair_key,language_code=p_language,eligible_channels='["WA"]'::jsonb
    where id=saved;
  return saved;
end $$;
revoke all on function public.manifesto_commitment_create(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.manifesto_commitment_create(uuid,uuid,text,text,uuid) to service_role;
