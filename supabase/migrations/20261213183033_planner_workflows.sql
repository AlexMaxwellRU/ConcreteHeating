-- Version 0.3. Dates belong to the pour. Actual use of each transformer
-- is recorded separately in started_at/released_at, including replacements.
alter table public.pours drop constraint pours_stage_check,
 add constraint pours_stage_check check(stage in (
   'planned','preparing','ready','heating','paused','finished','cancelled')),
 add column pre_start_stage text,
 add column pre_start_release timestamptz;
alter table public.allocations add column release_reason text
 check(length(btrim(release_reason)) between 1 and 300);
alter table public.shift_tasks add column auto_cold_ends boolean not null default false;
create unique index shift_tasks_one_installation on public.shift_tasks(pour_id)
 where auto_cold_ends and pour_id is not null;

-- For a start recorded in 0.2, recover the plan that was in force at that start.
with prior as (
 select distinct on (record_id) record_id,old_data,new_data
 from public.operation_log where entity='pours' and action='UPDATE'
 and new_data->>'stage'='heating' and old_data->>'stage' in ('planned','preparing','ready')
 order by record_id,id desc
)
update public.pours p set pre_start_stage=q.old_data->>'stage',
 pre_start_release=(q.old_data->>'planned_release')::timestamptz
 from prior q where p.id::text=q.record_id and p.stage='heating'
 and p.heating_started_at=(q.new_data->>'heating_started_at')::timestamptz;

create or replace function public.check_pour() returns trigger
 language plpgsql security invoker set search_path='' as $$
declare
 assigned integer;
 was_running boolean;
begin
 if tg_op='INSERT' then
  if new.stage not in ('planned','preparing','ready') or new.heating_started_at is not null or new.heating_ended_at is not null then
   raise exception 'Сначала создайте план и назначьте ТМО';
  end if;
  new.pre_start_stage:=null;
  new.pre_start_release:=null;
  return new;
 end if;
 was_running:=old.stage in ('heating','paused');
 new.pre_start_stage:=old.pre_start_stage;
 new.pre_start_release:=old.pre_start_release;
 select count(*) into assigned from public.allocations a
 join public.transformers t on t.id=a.transformer_id
 where a.pour_id=old.id and a.state in ('reserved','active') and t.status='available';

 if was_running and new.stage='planned' and new.heating_started_at is null then
  -- Explicit undo. Preserve intentional edits to the planning dates made since start.
  new.stage:=coalesce(old.pre_start_stage,'planned');
  if old.pre_start_release>greatest(new.planned_pour,new.planned_start) then
    new.planned_release:=old.pre_start_release;
  elsif new.planned_release<=new.planned_start then
    new.planned_release:=new.planned_start+interval '72 hours';
  end if;
  new.heating_ended_at:=null;
  new.pre_start_stage:=null;
  new.pre_start_release:=null;
 elsif was_running and new.stage='finished' then
  new.heating_started_at:=old.heating_started_at;
  if new.heating_ended_at is null or new.heating_ended_at>clock_timestamp()+interval '1 minute'
     or new.heating_ended_at<new.heating_started_at then
   raise exception 'Уточните фактическое окончание прогрева';
  end if;
 elsif was_running then
  if new.stage not in ('heating','paused') or new.heating_started_at is distinct from old.heating_started_at
     or new.heating_ended_at is not null then
   raise exception 'Используйте завершение или отмену старта';
  end if;
  if new.required_tmo<1 then raise exception 'Для прогрева нужен хотя бы один ТМО'; end if;
  if old.planned_release is distinct from new.planned_release then new.pre_start_release:=new.planned_release; end if;
  new.stage:=case when assigned<new.required_tmo then 'paused' else 'heating' end;
 elsif new.stage in ('heating','paused') then
  if old.stage not in ('planned','preparing','ready') or new.stage<>'heating'
     or new.heating_started_at is null or new.heating_ended_at is not null then
   raise exception 'Запуск доступен только для запланированной заливки';
  end if;
  if new.heating_started_at>clock_timestamp()+interval '1 minute' then
   raise exception 'Начало прогрева не может быть в будущем';
  end if;
  if new.required_tmo<1 or assigned<new.required_tmo then
   raise exception 'Недостаточно ТМО. Назначено % из %.',assigned,greatest(1,new.required_tmo);
  end if;
  new.pre_start_stage:=old.stage;
  new.pre_start_release:=old.planned_release;
 else
  if old.stage='finished' and new.stage<>'finished' then raise exception 'Прогрев уже завершён'; end if;
  if new.stage='finished' and old.stage<>'finished' then raise exception 'Прогрев ещё не начат'; end if;
  if new.heating_started_at is distinct from old.heating_started_at or
     new.heating_ended_at is distinct from old.heating_ended_at then
   raise exception 'Для изменения факта используйте кнопки прогрева';
  end if;
  if new.stage='cancelled' and assigned>0 then raise exception 'Сначала снимите резерв ТМО'; end if;
 end if;
 return new;
end $$;
create trigger pour_insert_guard before insert on public.pours for each row execute function public.check_pour();

create or replace function public.check_allocation() returns trigger
 language plpgsql security invoker set search_path='' as $$
declare
 p public.pours%rowtype;
 equipment_status text;
 running boolean;
begin
 if tg_op='UPDATE' then
  if old.state in ('released','cancelled') then
   if old.transformer_id is not null and new.transformer_id is null then
    new:=old;
    select code into new.previous_code from public.transformers where id=old.transformer_id;
    new.transformer_id:=null;
    return new;
   end if;
   raise exception 'Закрытое назначение нельзя редактировать';
  end if;
  if new.transformer_id is distinct from old.transformer_id or new.pour_id is distinct from old.pour_id then
   raise exception 'Используйте замену ТМО';
  end if;
  new.started_at:=old.started_at;
  new.released_at:=old.released_at;
 else
  if new.state<>'reserved' then raise exception 'Выберите свободный ТМО'; end if;
  new.started_at:=null;
  new.released_at:=null;
 end if;
 select * into p from public.pours where id=new.pour_id for update;
 if not found then raise exception 'Заливка не найдена'; end if;
 running:=p.stage in ('heating','paused');
 select status into equipment_status from public.transformers where id=new.transformer_id for update;
 if new.state='cancelled' then
  if old.state<>'reserved' then raise exception 'Для действующего ТМО используйте вывод'; end if;
  return new;
 end if;
 if new.state='released' then
  if old.state<>'active' then raise exception 'ТМО не в работе'; end if;
  if p.stage<>'finished' and nullif(btrim(new.release_reason),'') is null then
   raise exception 'Укажите причину вывода ТМО';
  end if;
  new.released_at:=coalesce(p.heating_ended_at,clock_timestamp());
  if date_trunc('minute',new.released_at)<date_trunc('minute',new.started_at) then
   raise exception 'Окончание прогрева раньше начала использования ТМО';
  end if;
  new.released_at:=greatest(new.started_at,new.released_at);
  return new;
 end if;
 if equipment_status is distinct from 'available' or p.stage in ('finished','cancelled') then
  raise exception 'ТМО или заливка недоступны';
 end if;
 if tg_op='UPDATE' and pg_trigger_depth()=1 and new.state<>old.state then
  raise exception 'Состояние ТМО определяется заливкой';
 end if;
 new.follow_plan:=true;
 new.reserved_from:=least(p.planned_pour,p.heating_started_at);
 new.reserved_to:=p.planned_release;
 new.release_reason:=null;
 if running then
  new.state:='active';
  new.started_at:=case when tg_op='INSERT' then clock_timestamp()
   else coalesce(old.started_at,p.heating_started_at,clock_timestamp()) end;
 else
  new.state:='reserved';
  new.started_at:=null;
 end if;
 -- The exclusion constraint also checks concurrent reservations. An unreturned
 -- overdue unit remains unavailable even past its planned release.
 if exists(select from public.allocations a where a.transformer_id=new.transformer_id
    and a.pour_id=new.pour_id and a.id<>new.id and a.state in ('reserved','active')) then
  raise exception 'Этот ТМО уже назначен на заливку';
 end if;
 if exists(select from public.allocations a where a.transformer_id=new.transformer_id
    and a.id<>new.id and a.state='active' and (running or a.reserved_to<=now())) then
  raise exception 'ТМО ещё не освобождён на другой заливке';
 end if;
 return new;
end $$;

create or replace function planner_private.sync_plan() returns trigger
 language plpgsql security invoker set search_path='' as $$
begin
 if old.stage in ('heating','paused') and new.stage='finished' then
  update public.allocations set state=case when state='active' then 'released' else 'cancelled' end
   where pour_id=new.id and state in ('active','reserved');
 elsif new.planned_pour is distinct from old.planned_pour or new.planned_release is distinct from old.planned_release
    or new.heating_started_at is distinct from old.heating_started_at
    or (old.stage in ('heating','paused'))<>(new.stage in ('heating','paused')) then
  -- The BEFORE trigger derives the state, both boundaries and actual use.
  update public.allocations set follow_plan=true
    where pour_id=new.id and state in ('reserved','active');
 end if;
 return null;
end $$;

-- Normalize existing open reservations without modifying actual use or closed history.
update public.allocations a set follow_plan=true
 from public.pours p where p.id=a.pour_id and a.state in ('reserved','active')
 and (not a.follow_plan or a.reserved_from<>least(p.planned_pour,p.heating_started_at)
      or a.reserved_to<>p.planned_release
      or (a.state='active')<>(p.stage in ('heating','paused')));

create function planner_private.reconcile_equipment() returns trigger
 language plpgsql security invoker set search_path='' as $$
begin
 -- Allocation changes lock the parent first. The pour guard recalculates
 -- the stage from the actual count, also on a change of required_tmo.
 update public.pours set stage=stage where id=new.pour_id
  and stage in ('heating','paused') and
  (stage='heating')<>((select count(*) from public.allocations a
    where a.pour_id=new.pour_id and a.state in ('reserved','active'))>=required_tmo);
 return null;
end $$;
create trigger reconcile_equipment after insert or update of state on public.allocations
 for each row execute function planner_private.reconcile_equipment();
update public.pours set required_tmo=greatest(1,required_tmo) where stage='heating';

create function planner_private.prevent_paused_delete() returns trigger
 language plpgsql security invoker set search_path='' as $$
begin
 if old.stage='paused' then raise exception 'Сначала завершите прогрев или отмените старт'; end if;
 return old;
end $$;
create trigger paused_delete_guard before delete on public.pours for each row execute function planner_private.prevent_paused_delete();

-- An optional immediate replacement and the withdrawal succeed or fail together.
create function public.withdraw_transformer(p_assignment uuid,p_reason text,p_status text,p_replacement uuid)
 returns text language plpgsql security invoker set search_path='' as $$
declare
 a public.allocations%rowtype;
 target uuid;
 current_stage text;
begin
 if (select auth.uid()) is null or not exists(select from public.planner_members where user_id=auth.uid())
   then raise exception 'Нет доступа к планировщику'; end if;
 if nullif(btrim(p_reason),'') is null or length(p_reason)>300 or
    p_status is null or p_status not in ('available','repair','offsite') then
   raise exception 'Укажите причину и состояние ТМО';
 end if;
 select pour_id into target from public.allocations where id=p_assignment;
 select stage into current_stage from public.pours where id=target for update;
 if not found or current_stage not in ('heating','paused') then raise exception 'Заливка уже не в работе'; end if;
 select * into a from public.allocations where id=p_assignment and state='active' for update;
 if not found then raise exception 'Назначение уже изменено. Обновите список'; end if;
 if a.transformer_id=p_replacement then raise exception 'Выберите другой ТМО'; end if;
 update public.allocations set state='released',release_reason=btrim(p_reason) where id=a.id;
 if p_status<>'available' then
  if exists(select from public.allocations where transformer_id=a.transformer_id and state='reserved')
   then raise exception 'На этот ТМО есть другие резервы. Сначала переназначьте их или оставьте ТМО в эксплуатации.'; end if;
  update public.transformers set status=p_status where id=a.transformer_id;
 end if;
 if p_replacement is not null then
   insert into public.allocations(pour_id,transformer_id) values(target,p_replacement);
 end if;
 select stage into current_stage from public.pours where id=target;
 return current_stage;
end $$;
revoke all on function public.withdraw_transformer(uuid,text,text,uuid) from public,anon;
grant execute on function public.withdraw_transformer(uuid,text,text,uuid) to authenticated;

-- One generated task per planned pour with a positive cold-end quantity.
-- Editing a quantity reopens a completed installation, changing dates just moves the due time.
create function planner_private.sync_installation() returns trigger
 language plpgsql security invoker set search_path='' as $$
declare
 quantity_changed boolean:=tg_op='UPDATE' and old.cold_ends is distinct from new.cold_ends;
begin
 if new.stage in ('cancelled','finished') then return null; end if;
 if new.cold_ends=0 then
  if quantity_changed then
    delete from public.shift_tasks where pour_id=new.id and auto_cold_ends;
  end if;
  return null;
 end if;
 if tg_op='UPDATE' and not quantity_changed and old.planned_pour=new.planned_pour
    and not (old.stage in ('cancelled','heating','paused') and new.stage in ('planned','preparing','ready')) then
  return null;
 end if;
 insert into public.shift_tasks(pour_id,due_at,title,auto_cold_ends)
 values(new.id,new.planned_pour,'Монтаж холодных концов — '||new.cold_ends||' шт.',true)
 on conflict (pour_id) where auto_cold_ends and pour_id is not null
 do update set title=excluded.title,due_at=excluded.due_at,
   done=case when quantity_changed then false else public.shift_tasks.done end;
 return null;
end $$;
create trigger sync_installation after insert or update on public.pours for each row execute function planner_private.sync_installation();
insert into public.shift_tasks(pour_id,due_at,title,auto_cold_ends)
 select id,planned_pour,'Монтаж холодных концов — '||cold_ends||' шт.',true
 from public.pours where stage in ('planned','preparing','ready') and cold_ends>0;

-- Restrict editing of the generated title, date and linkage to the pour.
create function planner_private.task_fields() returns trigger
 language plpgsql security invoker set search_path='' as $$
begin
 if pg_trigger_depth()=1 and (new.auto_cold_ends or (tg_op='UPDATE' and old.auto_cold_ends)) then
  if tg_op='INSERT' or new.auto_cold_ends is distinct from old.auto_cold_ends
     or new.pour_id is distinct from old.pour_id or new.title is distinct from old.title
     or new.due_at is distinct from old.due_at then
   raise exception 'Измените количество холодных концов и срок в карточке заливки';
  end if;
 end if;
 if new.pour_id is null then new.auto_cold_ends:=false; end if;
 return new;
end $$;
create trigger task_fields before insert or update on public.shift_tasks for each row execute function planner_private.task_fields();

-- Only this narrowly scoped operation may remove the append-only journals.
-- The browser never receives an elevated key. Both calls re-check the live role.
create table planner_private.clear_requests (
 actor uuid primary key,
 token uuid not null,
 expires_at timestamptz not null,
 last_operation bigint not null
);
alter table planner_private.clear_requests enable row level security;
revoke all on planner_private.clear_requests from public,anon,authenticated;
create function planner_private.clear_planner_step(p_token uuid,p_text text)
 returns jsonb language plpgsql security definer set search_path='' set lock_timeout='4s' as $$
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
 delete from planner_private.clear_requests;
 return jsonb_build_object('cleared',true);
end $$;
revoke all on all functions in schema planner_private from public,anon,authenticated;
grant usage on schema planner_private to authenticated;
grant execute on function planner_private.clear_planner_step(uuid,text) to authenticated;
create function public.request_planner_clear() returns jsonb
 language sql security invoker set search_path='' as $$
 select planner_private.clear_planner_step(null,null)
$$;
create function public.confirm_planner_clear(p_token uuid,p_text text) returns jsonb
 language sql security invoker set search_path='' as $$
 select planner_private.clear_planner_step(p_token,coalesce(p_text,''))
$$;
revoke all on function public.request_planner_clear(),public.confirm_planner_clear(uuid,text) from public,anon;
grant execute on function public.request_planner_clear(),public.confirm_planner_clear(uuid,text) to authenticated;
notify pgrst,'reload schema';
