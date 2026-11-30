-- Run only on disposable database after both proposal SQL files.
begin;
do $$
begin
 if has_function_privilege('anon','public.editorial_edition_action(text,jsonb,text)','execute')
 or has_function_privilege('authenticated','public.editorial_edition_action(text,jsonb,text)','execute')
 then raise exception 'public execution must be denied'; end if;
 if has_table_privilege('anon','public.editorial_editions','select')
 or has_table_privilege('authenticated','public.editorial_revisions','select')
 then raise exception 'public table read must be denied'; end if;
end $$;
set local role service_role;
do $$
declare
 a jsonb; b jsonb; c jsonb; eid text; rid text; newer text;
 payload jsonb:= '{"edition_date":"2099-01-01","edition":"morning","source_refs":["Library opening notice, test fixture"],"drive_file_id":"testfixture12345","image_context":"Library entrance, test fixture","caption":"The library opens at 9 a.m."}';
begin
 begin
   perform public.editorial_edition_action('create',payload||'{"source_refs":[]}'::jsonb,'test');
   raise exception 'empty sources accepted';
 exception when invalid_parameter_value then null; end;
 a:=public.editorial_edition_action('create',payload,'test');
 eid:=a->>'edition_id'; rid:=a->>'revision_id';
 if a->>'status' is distinct from 'review' then raise exception 'initial state'; end if;
 begin
   perform public.editorial_edition_action('create',payload,'test');
   raise exception 'duplicate slot accepted';
 exception when unique_violation then null; end;
 begin
   perform public.editorial_edition_action('review',jsonb_build_object('edition_id',eid,'revision_id',rid,'decision','approve'),'test');
   raise exception 'unconfirmed review accepted';
 exception when invalid_parameter_value then null; end;
 a:=public.editorial_edition_action('review',jsonb_build_object('edition_id',eid,'revision_id',rid,'decision','approve','image_permission_confirmed',true,'source_accuracy_confirmed',true,'drive_file_id','testfixture12345'),'test');
 if a->>'status' is distinct from 'approved' then raise exception 'approve failed'; end if;
 b:=public.editorial_edition_action('get',jsonb_build_object('edition_id',eid),'test');
 if b->>'status' is distinct from 'approved' or b->'ready_to_stage' is distinct from 'false'::jsonb then raise exception 'premature staging or approval failed'; end if;
 a:=public.editorial_edition_action('revise',jsonb_build_object('edition_id',eid,'revision_id',rid,'caption','The library opens at 10 a.m.','feedback_kind','factual_correction','feedback','Corrected opening time from notice'),'test');
 newer:=a->>'revision_id';
 if newer=rid then raise exception 'revision not created'; end if;
 b:=public.editorial_edition_action('get',jsonb_build_object('edition_date','2099-01-01','edition','morning'),'test');
 if b->>'status' is distinct from 'review' then raise exception 'old approval reused'; end if;
 begin
   perform public.editorial_edition_action('review',jsonb_build_object('edition_id',eid,'revision_id',rid,'decision','approve','image_permission_confirmed',true,'source_accuracy_confirmed',true,'drive_file_id','testfixture12345'),'test');
   raise exception 'stale approval accepted';
 exception when serialization_failure then null; end;
 a:=public.editorial_edition_action('review',jsonb_build_object('edition_id',eid,'revision_id',newer,'decision','reject'),'test');
 c:=public.editorial_edition_action('get',jsonb_build_object('edition_id',eid),'test');
 if c->>'status' is distinct from 'rejected' then raise exception 'rejection failed'; end if;
end $$;
rollback;
