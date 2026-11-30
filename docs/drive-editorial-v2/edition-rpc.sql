-- Development-only RPC. Apply after schema-proposal.sql on an isolated database.
begin;
alter table public.editorial_editions add constraint editorial_one_slot unique (edition_date,edition);
alter table public.editorial_review_events add column event_seq bigint generated always as identity;
alter table public.editorial_review_events add column source_accuracy_confirmed boolean not null default false;
alter table public.editorial_review_events add column image_permission_confirmed boolean not null default false;
grant usage, select on sequence public.editorial_review_events_event_seq_seq to service_role;
create function public.editorial_edition_action(p_action text,p_body jsonb,p_actor text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
 e public.editorial_editions%rowtype;
 r public.editorial_revisions%rowtype;
 v_decision text;
 v_kind text;
 v_feedback text;
 v_event_id uuid;
 v_id uuid;
begin
 if p_actor is null or length(trim(p_actor))=0 or jsonb_typeof(p_body) is distinct from 'object' then
   raise exception 'invalid_request' using errcode='22023';
 end if;
 if p_action='create' then
   if jsonb_typeof(p_body->'source_refs') is distinct from 'array' then
     raise exception 'sources_required' using errcode='22023';
   end if;
   if jsonb_array_length(p_body->'source_refs')=0 or exists (
      select 1 from jsonb_array_elements(p_body->'source_refs') as s(value)
      where jsonb_typeof(s.value) is distinct from 'string' or length(trim(s.value #>> '{}'))=0
   ) then raise exception 'sources_required' using errcode='22023'; end if;
   insert into public.editorial_editions(edition_date,edition,source_refs,drive_file_id,image_context)
   values ((p_body->>'edition_date')::date,p_body->>'edition',p_body->'source_refs',p_body->>'drive_file_id',p_body->>'image_context')
   returning * into e;
   insert into public.editorial_revisions(edition_id,revision_no,caption)
   values(e.id,1,p_body->>'caption') returning * into r;
   return jsonb_build_object('edition_id',e.id,'revision_id',r.id,'revision_no',r.revision_no,'status','review');
 end if;
 if p_action='get' and not (p_body ? 'edition_id') then
   select * into e from public.editorial_editions
    where edition_date=(p_body->>'edition_date')::date and edition=p_body->>'edition';
   if not found then raise exception 'edition_not_found' using errcode='P0002'; end if;
   v_id:=e.id;
 else
   v_id:=(p_body->>'edition_id')::uuid;
 end if;
 if v_id is null then raise exception 'edition_id_required' using errcode='22023'; end if;
 -- Serialize revision/review/read actions for the same edition.
 perform pg_advisory_xact_lock(hashtextextended(v_id::text,0));
 select * into e from public.editorial_editions where id=v_id;
 if not found then raise exception 'edition_not_found' using errcode='P0002'; end if;
 select * into r from public.editorial_revisions where edition_id=e.id order by revision_no desc limit 1;
 if not found then raise exception 'revision_not_found' using errcode='P0002'; end if;
 if p_action='revise' then
   if (p_body->>'revision_id')::uuid is distinct from r.id then
     raise exception 'stale_revision' using errcode='40001';
   end if;
   v_kind:=coalesce(p_body->>'feedback_kind','none');
   v_feedback:=p_body->>'feedback';
   insert into public.editorial_review_events(edition_id,revision_id,decision,feedback_kind,feedback,reviewer)
   values(e.id,r.id,'revise',v_kind,v_feedback,p_actor);
   insert into public.editorial_revisions(edition_id,revision_no,caption)
   values(e.id,r.revision_no+1,p_body->>'caption') returning * into r;
   return jsonb_build_object('edition_id',e.id,'revision_id',r.id,'revision_no',r.revision_no,'status','review');
 elsif p_action='review' then
   if (p_body->>'revision_id')::uuid is distinct from r.id then
     raise exception 'stale_revision' using errcode='40001';
   end if;
   v_decision:=p_body->>'decision';
   if v_decision is null or v_decision not in ('approve','reject') then
     raise exception 'invalid_decision' using errcode='22023';
   end if;
   if v_decision='approve' and (
      p_body->'image_permission_confirmed' is distinct from 'true'::jsonb or
      p_body->'source_accuracy_confirmed' is distinct from 'true'::jsonb or
      p_body->>'drive_file_id' is distinct from e.drive_file_id
   ) then raise exception 'review_confirmation_required' using errcode='22023'; end if;
   insert into public.editorial_review_events(edition_id,revision_id,decision,feedback_kind,feedback,reviewer,source_accuracy_confirmed,image_permission_confirmed)
   values(e.id,r.id,v_decision,coalesce(p_body->>'feedback_kind','none'),p_body->>'feedback',p_actor,v_decision='approve',v_decision='approve')
   returning id into v_event_id;
   return jsonb_build_object('edition_id',e.id,'revision_id',r.id,'review_event_id',v_event_id,
      'status',case when v_decision='approve' then 'approved' else 'rejected' end);
 elsif p_action='get' then
   select decision into v_decision from public.editorial_review_events
     where edition_id=e.id and revision_id=r.id order by event_seq desc limit 1;
   return jsonb_build_object('edition_id',e.id,'edition_date',e.edition_date,'edition',e.edition,
     'revision_id',r.id,'revision_no',r.revision_no,'caption',r.caption,'source_refs',e.source_refs,
     'drive_file_id',e.drive_file_id,'image_context',e.image_context,
     'status',case v_decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'review' end,
     'image_bytes_verified',false,'ready_to_stage',false);
 else
   raise exception 'unsupported_action' using errcode='22023';
 end if;
end;
$$;
revoke all on function public.editorial_edition_action(text,jsonb,text) from public,anon,authenticated;
grant execute on function public.editorial_edition_action(text,jsonb,text) to service_role;
commit;
