import {makeDb,asAdmin} from './fixture.mjs'
import assert from 'node:assert/strict'
const db=await makeDb()
const all=async(q,p=[]) => (await db.query(q,p)).rows
const get=async(q,p=[]) => Object.values((await all(q,p))[0])[0]
const exec=q=>db.exec(q)
const reject=async(q,re)=>assert.rejects(exec(q),re)
const admin=async()=>exec(asAdmin)
const result=async()=>{
 await admin()
 const first=await get("select id from pours where pour_no='1'")
 const f=" where id='"+first+"'"
 const count=async what=>get('select count(*) from '+what)
 await exec("update pours set volume=null"+f)
 assert.equal(await get("select volume from pours"+f),null)
 await reject("update pours set volume=0"+f,/pours_volume_check/)
 await exec("update pours set volume=12.5"+f)
 assert.equal(Number(await get("select volume from pours"+f)),12.5)
 const stage=()=>get("select stage from pours"+f)
 const ticket=()=>get("select public.request_planner_clear()")
 const confirm=(t,phrase='ОЧИСТИТЬ')=>get("select public.confirm_planner_clear($1,$2)",[t,phrase])
 const unit=code=>"(select id from transformers where code='"+code+"')"
 const assign=(code,num=1)=>"insert into allocations(pour_id,transformer_id) select id,"+unit(code)+" from pours where pour_no='"+num+"'"
 const active=code=>"(select id from allocations where state='active' and transformer_id="+unit(code)+")"
 const withdraw=(code,replacement=null,status='available')=>"select public.withdraw_transformer("+active(code)+",'Проверка','"+status+"',"+(replacement?unit(replacement):"null")+")"
 const start="update pours set stage='heating',heating_started_at=now()-interval '5 minutes',planned_release=now()+interval '72 hours'"+f
 const undo="update pours set stage='planned',heating_started_at=null"+f
 const expectJoined=async()=>assert.equal(await get("select count(*) from allocations a join pours p on p.id=a.pour_id where a.state in ('reserved','active') and (a.reserved_from<>coalesce(p.heating_started_at,p.planned_start) or a.reserved_to<>p.planned_release or not a.follow_plan)"),0)
 assert.equal(await count("shift_tasks where auto_cold_ends"),1)
 assert.equal(await count("allocations where state='active'"),0)
 await exec("update shift_tasks set done=true where auto_cold_ends;update pours set cold_ends=38, planned_pour=planned_pour-interval '2 hours'")
 assert.equal(await count("shift_tasks t join pours p on p.id=t.pour_id where t.auto_cold_ends and not done and t.due_at=p.planned_pour and title like '%38%'"),1)
 await exec("update pours set notes='N'; update pours set notes='NN'")
 assert.equal(await count("shift_tasks where auto_cold_ends"),1)
 await reject("update shift_tasks set title='x' where auto_cold_ends",/количество/)
 await exec("update allocations set reserved_from=now(),reserved_to=now()+interval '10 days',follow_plan=false")
 await expectJoined()
 await reject("update allocations set state='active'",/Состояние/)
 await exec("update allocations set state='cancelled' where transformer_id="+unit(1))
 await reject(start,/Недостаточно/)
 assert.equal(await stage(),'planned')
 await exec(assign(1))
 await exec(start)
 assert.equal(await stage(),'heating')
 assert.equal(await count("allocations where state='active'"),4)
 await expectJoined()
 await exec(withdraw(1))
 assert.equal(await stage(),'paused')
 await exec(assign(2))
 assert.equal(await stage(),'heating')
 await exec(withdraw(2,3,'repair'))
 assert.equal(await stage(),'heating')
 assert.equal(await get("select status from transformers where code='2'"),'repair')
 await reject(assign(2),/недоступны/)
 await reject(withdraw(3,4),/уже|exclusion|duplicate/)
 assert.equal(await count("allocations where state='active' and transformer_id="+unit(3)),1)
 await exec(withdraw(3))
 assert.equal(await stage(),'paused')
 await exec("update pours set required_tmo=3"+f)
 assert.equal(await stage(),'heating')
 await exec("update pours set required_tmo=5"+f)
 assert.equal(await stage(),'paused')
 await exec(undo)
 assert.equal(await stage(),'planned')
 assert.equal(await count("allocations where state='reserved' and started_at is null"),3)
 await expectJoined()
 await exec("update pours set required_tmo=3"+f)
 await exec(start)
 await exec("update pours set stage='finished',heating_ended_at=now()"+f)
 assert.equal(await stage(),'finished')
 await exec("insert into pours(pour_no,brigade,kind,volume,cold_ends,required_tmo,planned_pour,planned_start,planned_release) values ('2',1,'slab',5,33,1,now(),now(),now()+interval '3d'),('3',1,'slab',2,0,1,now()+interval '1d',now()+interval '1d',now()+interval '2d')")
 await reject("update pours set stage='heating',heating_started_at=now() where pour_no='2'",/Недостаточно/)
 await exec(assign(10,2))
 await reject(assign(10,3),/exclusion/)
 await exec("delete from pours where pour_no='2'")
 assert.equal(await count("shift_tasks where auto_cold_ends and pour_id is null"),0)
 await exec("insert into shift_log(message) values('Тест');insert into sections(name) values ('1А')")
 const user='00000000-0000-4000-8000-000000000002'
 await exec("reset role; insert into auth.users values ('"+user+"');insert into planner_members(user_id,display_name) values ('"+user+"','Мастер');set role authenticated;set request.jwt.claim.sub='"+user+"'")
 await assert.rejects(ticket(),/администратор/)
 await reject("truncate table public.operation_log",/permission denied/)
 await admin()
 const t=(await ticket()).token
 await assert.rejects(confirm(t,'НЕТ'),/повторного/)
 await exec("set request.jwt.claim.sub='"+user+"'")
 await assert.rejects(confirm(t),/администратор/)
 await admin()
 await exec("update pours set notes='changed'")
 await assert.rejects(confirm(t),/Данные изменились/)
 const t2=await ticket()
 console.log('before local clear:',t2.pours,t2.tasks,t2.history)
 assert.ok(t2.history>0&&t2.tasks>0&&t2.handover===1)
 assert.equal((await confirm(t2.token)).cleared,true)
 await assert.rejects(confirm(t2.token),/истекло/)
 for(let n of ['pours','shift_tasks','allocations','shift_log','operation_log'])assert.equal(await count(n),0)
 for(let n of ['transformers','brigades','sections','planner_members'])assert.ok(await count(n)>0)
 console.log('OK: assignments, heating period, launch guard, pause, recovery, failed and successful replacements, undo, auto tasks, protected reset')
}
try{await result()}catch(e){console.error(e.message,e.detail,e.where,e.stack?.slice(0,800));process.exitCode=1}finally{await db.close()}

// A legacy pour started ahead of plan, with one unit replaced later.
let original,connection
const legacy=await makeDb(true,async local=>{
 await local.exec(asAdmin+`
  update allocations set state='cancelled' where state='reserved';
  update pours set required_tmo=1;
 `)
 original=(await local.query('select planned_release from pours')).rows[0].planned_release
 await local.exec(`
  update pours set stage='heating',heating_started_at=now()-interval '10 minutes',
    planned_release=now()+interval '72 hours';
  update allocations set state='released' where state='active';
  insert into allocations(transformer_id,pour_id,reserved_from,reserved_to)
   select t.id,p.id,p.planned_pour,p.planned_release from transformers t,pours p where t.code='5';
  update allocations set state='active' where state='reserved';
  reset role;
  set request.jwt.claim.sub='';
 `)
 connection=(await local.query("select started_at from allocations where state='active'")).rows[0].started_at
})
try {
 await legacy.exec(asAdmin)
 const row=(await legacy.query(`select stage,pre_start_stage,pre_start_release,started_at,
  reserved_from=heating_started_at and reserved_to=planned_release as full_period
  from pours p join allocations a on a.pour_id=p.id where a.state='active'`)).rows[0]
 assert.equal(row.stage,'heating')
 assert.equal(row.pre_start_stage,'planned')
 assert.deepEqual(row.pre_start_release,original)
 assert.deepEqual(row.started_at,connection)
 assert.equal(row.full_period,true)
 await legacy.exec("update pours set stage='planned',heating_started_at=null")
 const restored=(await legacy.query("select stage,planned_release,reserved_from=planned_start as full_period from pours p join allocations a on a.pour_id=p.id where state='reserved'")).rows[0]
 assert.deepEqual(restored,{stage:'planned',planned_release:original,full_period:true})
 assert.equal((await legacy.query("select count(*) from allocations where state='released'")).rows[0].count,1)
 console.log('OK: legacy early start, replacement history and plan recovery')
} finally {await legacy.close()}
