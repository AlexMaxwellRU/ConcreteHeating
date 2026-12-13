
create extension if not exists btree_gist with schema extensions;
create table public.planner_members (
 user_id uuid primary key references auth.users(id) on delete cascade,
 display_name text not null check(length(display_name) between 1 and 100)
);
alter table public.planner_members enable row level security;
revoke all on public.planner_members from anon, authenticated;
grant select on public.planner_members to authenticated;
create policy member_read_self on public.planner_members for select to authenticated using (user_id=(select auth.uid()));
create table public.transformers (
 id uuid primary key default gen_random_uuid(),
 code text not null unique check(length(trim(code)) between 1 and 50),
 ownership text not null default 'owned' check(ownership in ('owned','rented')),
 status text not null default 'available' check(status in ('available','repair','offsite','retired')),
 notes text not null default '',
 created_at timestamptz not null default now()
);
create table public.pours (
 id uuid primary key default gen_random_uuid(),
 brigade smallint not null check(brigade between 1 and 5),
 zone text not null check(length(trim(zone)) between 1 and 200),
 kind text not null check(kind in ('pylon','column','slab','wall','other')),
 volume numeric(12,2) not null check(volume>0),
 cold_ends integer not null check(cold_ends>=0),
 required_tmo integer not null check(required_tmo>=0),
 planned_pour timestamptz not null,
 planned_release timestamptz not null check(planned_release>planned_pour),
 stage text not null default 'planned' check(stage in ('planned','preparing','ready','heating','finished','cancelled')),
 notes text not null default '',
 created_at timestamptz not null default now()
);
create table public.allocations (
 id uuid primary key default gen_random_uuid(),
 transformer_id uuid not null references public.transformers(id),
 pour_id uuid not null references public.pours(id),
 reserved_from timestamptz not null,
 reserved_to timestamptz not null check(reserved_to>reserved_from),
 state text not null default 'reserved' check(state in ('reserved','active','released','cancelled')),
 started_at timestamptz,
 released_at timestamptz,
 constraint allocation_no_overlap exclude using gist (transformer_id with =, tstzrange(reserved_from,reserved_to,'[)') with &&) where (state in ('reserved','active'))
);
create unique index allocation_one_active on public.allocations(transformer_id) where state='active';
create unique index allocation_one_per_pour on public.allocations(transformer_id,pour_id) where state in ('reserved','active');
create index allocations_pour_idx on public.allocations(pour_id);
create table public.shift_tasks (
 id uuid primary key default gen_random_uuid(),
 pour_id uuid references public.pours(id),
 due_at timestamptz not null,
 title text not null check(length(trim(title)) between 1 and 300),
 done boolean not null default false,
 notes text not null default '',
 created_at timestamptz not null default now()
);
create index shift_tasks_pour_idx on public.shift_tasks(pour_id);
create table public.shift_log (
 id uuid primary key default gen_random_uuid(),
 author_id uuid not null default auth.uid() references auth.users(id),
 author_name text not null,
 message text not null check(length(trim(message)) between 1 and 4000),
 created_at timestamptz not null default now()
);
create index shift_log_author_idx on public.shift_log(author_id);
do $$
declare t text;
begin
 foreach t in array array['transformers','pours','allocations','shift_tasks','shift_log'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon, authenticated',t);
 execute format('grant select,insert,update on public.%I to authenticated',t);
 execute format('create policy planner_access on public.%I for all to authenticated using (exists(select 1 from public.planner_members where user_id=(select auth.uid()))) with check (exists(select 1 from public.planner_members where user_id=(select auth.uid())))',t);
 end loop;
end $$;
revoke update on public.shift_log from authenticated;
create function public.check_allocation() returns trigger language plpgsql security invoker set search_path = '' as $$
declare equipment_status text; pour_stage text;
begin
 if tg_op='UPDATE' then
   if old.state in ('released','cancelled') then raise exception 'Closed reservation cannot be edited'; end if;
   if new.transformer_id<>old.transformer_id or new.pour_id<>old.pour_id then raise exception 'Reservation identity cannot change'; end if;
   if old.state='active' and new.state not in ('active','released') then raise exception 'Active equipment must be released'; end if;
   if old.state='reserved' and new.state not in ('reserved','active','cancelled') then raise exception 'Invalid transition'; end if;
 else
   if new.state<>'reserved' then raise exception 'Create a reservation first'; end if;
 end if;
 select status into equipment_status from public.transformers where id=new.transformer_id for update;
 select stage into pour_stage from public.pours where id=new.pour_id for update;
 if new.state in ('reserved','active') and (equipment_status<>'available' or pour_stage in ('finished','cancelled')) then raise exception 'Equipment or pour is unavailable'; end if;
 if new.state='active' and old.state='reserved' then new.started_at=now(); end if;
 if new.state='released' then new.released_at=now(); end if;
 return new;
end $$;
create trigger allocation_guard before insert or update on public.allocations for each row execute function public.check_allocation();
create function public.check_transformer() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
 if new.status<>'available' and exists(select 1 from public.allocations where transformer_id=old.id and state in ('reserved','active')) then raise exception 'Release or cancel reservations first'; end if;
 return new;
end $$;
create trigger transformer_guard before update of status on public.transformers for each row execute function public.check_transformer();
create function public.check_pour() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
 if new.stage in ('finished','cancelled') and exists(select 1 from public.allocations where pour_id=old.id and state in ('reserved','active')) then raise exception 'Release or cancel reservations first'; end if;
 if (new.planned_pour<>old.planned_pour or new.planned_release<>old.planned_release) and exists(select 1 from public.allocations where pour_id=old.id and state in ('reserved','active')) then raise exception 'Change reservations before changing dates'; end if;
 return new;
end $$;
create trigger pour_guard before update on public.pours for each row execute function public.check_pour();
revoke execute on function public.check_allocation(), public.check_transformer(), public.check_pour() from public, anon, authenticated;
insert into public.transformers(code) select n::text from generate_series(0,9) n;

