// Isolated in-memory PostgreSQL. No API connection or persistent data.
import {PGlite} from '@electric-sql/pglite'
import {btree_gist} from '@electric-sql/pglite/contrib/btree_gist'
import {readFileSync as file,readdirSync} from 'node:fs'
const dir = new URL('.',import.meta.url)
export const adminID='00000000-0000-4000-8000-000000000001'
export const asAdmin=`set role authenticated; set request.jwt.claim.sub='${adminID}';`
const read = p => file(new URL(p,dir),'utf8')
export async function makeDb(migrated=true,before03=null,beforeHeating=null){
 const db=new PGlite({extensions:{btree_gist}})
 await db.exec(`
 create role anon;
 create role authenticated;
 create role service_role bypassrls;
 create schema auth; create schema extensions;
 grant usage on schema auth,public to anon,authenticated,service_role;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 set search_path=public,extensions;
 `+ read('../supabase/migrations/20261213145307_initial_concrete_heating_planner.sql')+`
 insert into auth.users values ('${adminID}');
 insert into public.planner_members values ('${adminID}','Старший смены');
 update transformers set status='retired' where code='0';
 insert into transformers(code,status,ownership) values ('11','retired','rented');
 insert into pours(brigade,zone,kind,volume,cold_ends,required_tmo,planned_pour,planned_release) values
 (1,'А–В','slab',112,240,4,now()+interval '24 hours',now()+interval '96 hours');
 insert into allocations(transformer_id,pour_id,reserved_from,reserved_to) select t.id,p.id,p.planned_pour+interval '3h',p.planned_release+interval '3h' from transformers t,pours p where t.code in ('1','4','5','8');
 update allocations set state='active' where transformer_id=(select id from transformers where code='1');
 insert into shift_tasks(pour_id,due_at,title) select id,planned_pour,'Уточнить объём бетона' from pours;
 `)
 if(migrated) await db.exec(read('../supabase/migrations/20261213162453_planner_operations.sql'))
 if(before03) await before03(db)
 if(migrated) await db.exec(read('../supabase/migrations/20261213183033_planner_workflows.sql'))
 if(migrated){
  const path='../supabase/migrations/'
  for(const name of readdirSync(new URL(path,dir)).filter(n=>n.endsWith('.sql')&&n>'20261213183033_planner_workflows.sql').sort()){
   if(beforeHeating&&name.endsWith('_reserve_tmo_for_heating.sql'))await beforeHeating(db)
   await db.exec(read(path+name))
  }
 }
 return db
}
