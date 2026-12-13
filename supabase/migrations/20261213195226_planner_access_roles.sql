alter table public.planner_members add column access_role text;
update public.planner_members set access_role=case when is_admin then 'admin' else 'senior' end where access_role is null;
alter table public.planner_members alter column access_role set default 'senior', alter column access_role set not null;
alter table public.planner_members add constraint planner_member_role_valid check (access_role in ('admin','foreman','senior','observer','director') and is_admin=(access_role='admin'));
create unique index planner_one_admin on public.planner_members(is_admin) where is_admin;

create function planner_private.member_role() returns text language sql stable security definer set search_path='' as $$
 select access_role from public.planner_members where user_id=(select auth.uid())
$$;
revoke all on function planner_private.member_role() from public, anon;
grant execute on function planner_private.member_role() to authenticated;
grant usage on schema planner_private to authenticated;

drop policy member_read_self on public.planner_members;
create policy member_read_self on public.planner_members for select to authenticated using (user_id=(select auth.uid()) or (select planner_private.member_role())='admin');
create policy member_admin_update on public.planner_members for update to authenticated using ((select planner_private.member_role())='admin' and not is_admin) with check ((select planner_private.member_role())='admin' and not is_admin);
create policy member_admin_delete on public.planner_members for delete to authenticated using ((select planner_private.member_role())='admin' and not is_admin);
grant update(display_name,access_role), delete on public.planner_members to authenticated;

do $$
declare t text; operational boolean; write_roles text;
begin
 foreach t in array array['allocations','brigades','pours','sections','shift_log','shift_tasks','transformers'] loop
  operational:=t in ('allocations','pours','shift_log','shift_tasks');
  write_roles:=case when operational then '(''admin'',''foreman'',''senior'')' else '(''admin'',''foreman'')' end;
  execute format('drop policy planner_access on public.%I',t);
  execute format('create policy planner_read on public.%I for select to authenticated using ((select planner_private.member_role()) is not null)',t);
  if t='shift_tasks' then
   execute format('create policy planner_insert on public.%I for insert to authenticated with check ((select planner_private.member_role()) in %s or ((select planner_private.member_role())=''director'' and pour_id is null and not auto_cold_ends and not done))',t,write_roles);
   execute format('create policy planner_delete on public.%I for delete to authenticated using ((select planner_private.member_role()) in (''admin'',''foreman'') or ((select planner_private.member_role())=''senior'' and auto_cold_ends and pg_trigger_depth()>0))',t);
  else
   execute format('create policy planner_insert on public.%I for insert to authenticated with check ((select planner_private.member_role()) in %s)',t,write_roles);
   execute format('create policy planner_delete on public.%I for delete to authenticated using ((select planner_private.member_role()) in (''admin'',''foreman''))',t);
  end if;
  if t='transformers' then write_roles:='(''admin'',''foreman'',''senior'')'; end if;
  execute format('create policy planner_update on public.%I for update to authenticated using ((select planner_private.member_role()) in %s) with check ((select planner_private.member_role()) in %s)',t,write_roles,write_roles);
 end loop;
end $$;

-- A senior can change the operational state but not identifiers, ownership or notes.
create function planner_private.senior_transformer_fields() returns trigger language plpgsql set search_path='' as $$
begin
 if (select planner_private.member_role())='senior' and
   (to_jsonb(new)-'status' is distinct from to_jsonb(old)-'status') then
   raise exception 'Старший смены может изменить только состояние ТМО' using errcode='42501';
 end if;
 return new;
end $$;
create trigger senior_transformer_fields before update on public.transformers for each row execute function planner_private.senior_transformer_fields();

-- Preserve immutable author and time on edits of handover notes.
grant update(message) on public.shift_log to authenticated;

-- The existing invoker RPC requires explicit operational permissions.
do $$ declare d text; begin
 select pg_get_functiondef('public.withdraw_transformer(uuid,text,text,uuid)'::regprocedure) into d;
 d:=replace(d,'not exists(select from public.planner_members where user_id=auth.uid())','coalesce((select planner_private.member_role()),'''') not in (''admin'',''foreman'',''senior'')');
 if position('planner_private.member_role()' in d)=0 then raise exception 'Unexpected withdrawal definition'; end if;
 execute d;
end $$;

