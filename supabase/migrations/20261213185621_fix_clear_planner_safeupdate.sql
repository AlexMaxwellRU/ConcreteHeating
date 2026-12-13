-- Preserve safeupdate protection while invalidating all outstanding clear confirmations.
CREATE OR REPLACE FUNCTION planner_private.clear_planner_step(p_token uuid, p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '4s'
AS $function$
declare
 actor_id uuid:=auth.uid();
 ticket planner_private.clear_requests%rowtype;
begin
 if actor_id is null or not exists(select from public.planner_members
       where user_id=actor_id and is_admin for share) then
  raise exception 'Очистка доступна только администратору' using errcode='42501';
 end if;
 if p_token is null and p_text is null then
  insert into planner_private.clear_requests(actor,token,expires_at,last_operation)
   values(actor_id,gen_random_uuid(),clock_timestamp()+interval '2 minutes',
     coalesce((select max(id) from public.operation_log),0))
   on conflict(actor) do update set token=excluded.token,expires_at=excluded.expires_at,last_operation=excluded.last_operation
   returning * into ticket;
  return jsonb_build_object('token',ticket.token,
    'pours',(select count(*) from public.pours),
    'running',(select count(*) from public.pours where stage in ('heating','paused')),
    'allocations',(select count(*) from public.allocations),
    'tasks',(select count(*) from public.shift_tasks),
    'handover',(select count(*) from public.shift_log),
    'history',(select count(*) from public.operation_log));
 end if;
 if p_text is distinct from 'ОЧИСТИТЬ' or p_token is null then
   raise exception 'Нет повторного подтверждения';
 end if;
 select * into ticket from planner_private.clear_requests where actor=actor_id and token=p_token for update;
 if not found or ticket.expires_at<=clock_timestamp() then raise exception 'Подтверждение истекло. Начните заново.'; end if;
 lock table public.pours,public.allocations,public.shift_tasks,public.shift_log,public.operation_log in access exclusive mode;
 if ticket.last_operation<>coalesce((select max(id) from public.operation_log),0) then
   raise exception 'Данные изменились во время подтверждения. Обновите сводку и начните заново.';
 end if;
 truncate table public.allocations,public.shift_tasks,public.pours,public.shift_log,public.operation_log;
 delete from planner_private.clear_requests where actor is not null;
 return jsonb_build_object('cleared',true);
end $function$;
