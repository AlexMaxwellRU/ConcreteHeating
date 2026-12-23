-- Reserve by heating time. Concrete placement and the installation deadline
-- remain independent. Preserve the existing exclusion constraint and locks.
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
 -- Keep the common heating window of the pour. A replacement's actual
 -- connection and disconnection are recorded separately in started_at/released_at.
 new.reserved_from:=coalesce(p.heating_started_at,p.planned_start);
 -- A delayed release may have overtaken another reservation. Do not allow
 -- recording an actual start that would overlap the previous usage history.
 if running and (tg_op='INSERT' or old.state='reserved') and exists(
    select from public.allocations a where a.transformer_id=new.transformer_id
      and a.state='released' and a.started_at<a.released_at
      and a.started_at<greatest(new.reserved_to,clock_timestamp()) and new.started_at<a.released_at) then
  raise exception 'В это время ТМО ещё работал на другой заливке. Проверьте фактическое начало прогрева.';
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
 elsif new.planned_start is distinct from old.planned_start or new.planned_release is distinct from old.planned_release
    or new.heating_started_at is distinct from old.heating_started_at
    or (old.stage in ('heating','paused'))<>(new.stage in ('heating','paused')) then
  -- The BEFORE trigger derives the state, both boundaries and actual use.
  update public.allocations set follow_plan=true
    where pour_id=new.id and state in ('reserved','active');
 end if;
 return null;
end $$;

-- Narrow existing open intervals to the same boundaries as new assignments.
-- Do not edit any actual timestamps, closed history or transformer assignments.
update public.allocations a set follow_plan=true
 from public.pours p
 where p.id=a.pour_id and a.state in ('reserved','active')
   and a.reserved_from is distinct from coalesce(p.heating_started_at,p.planned_start);
