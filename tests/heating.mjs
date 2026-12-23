import {makeDb,asAdmin} from './fixture.mjs'
import {day,iso,plusDays} from '../planner.js'
import assert from 'node:assert/strict'

// Start from the previous release, with a plan whose concrete and heating times differ.
const db=await makeDb(true,null,async local=>{
 await local.exec(asAdmin+"update pours set planned_start=planned_pour+interval '8 hours'; reset role; set request.jwt.claim.sub='';")
})
const get=async sql=>Object.values((await db.query(sql)).rows[0])[0]
const run=sql=>db.exec(sql)
const when=(d,h)=>"'"+iso(plusDays(day(),d)+'T'+h)+"'"
const pour=(n,concrete,heat,end)=>`insert into pours(pour_no,brigade,kind,cold_ends,required_tmo,planned_pour,planned_start,planned_release)
  values ('${n}',1,'slab',5,1,${concrete},${heat},${end})`
const assign=(n,code)=>`insert into allocations(pour_id,transformer_id)
 select p.id,t.id from pours p,transformers t where p.pour_no='${n}' and t.code='${code}'`
const update=(n,fields)=>`update pours set ${fields} where pour_no='${n}'`
const starts=(n,time)=>get(`select reserved_from=${time} from allocations a join pours p on a.pour_id=p.id where pour_no='${n}'`)
const start=(n,time)=>update(n,"stage='heating',heating_started_at="+time)
try {
 await run(asAdmin)
 assert.equal(await get("select count(*) from allocations a join pours p on p.id=a.pour_id where reserved_from=planned_start and state='reserved'"),4)
 const lunch=when(4,'14:00'), evening=when(4,'18:00')
 await run(pour(2,when(1,'10:00'),when(1,'18:00'),lunch))
 await run(pour(3,when(4,'10:00'),evening,when(7,'18:00')))
 await run(assign(2,6))
 await run(assign(3,6))
 assert.ok(await starts(3,evening))
 // Moving the concrete time should only reschedule the installation task.
 await run(update(3,'planned_pour='+when(4,'08:00')))
 assert.ok(await starts(3,evening))
 assert.ok(await get("select due_at=planned_pour from pours p join shift_tasks t on t.pour_id=p.id where pour_no='3' and auto_cold_ends"))
 await run(update(3,'planned_start='+lunch))
 assert.ok(await starts(3,lunch))
 await assert.rejects(run(update(3,'planned_start='+when(4,'13:59'))),/exclusion/)
 await assert.rejects(run(update(2,'planned_release='+when(4,'14:01'))),/exclusion/)
 assert.ok(await starts(3,lunch))
 assert.ok(await get("select planned_start="+lunch+" from pours where pour_no='3'"))
 // An active assignment can be booked again for later, but not started twice.
 await run(pour(4,when(-2,'10:00'),when(-2,'11:00'),when(1,'12:00')))
 await run(pour(5,when(1,'09:00'),when(1,'18:00'),when(4,'18:00')))
 await run(assign(4,7))
 await run(start(4,when(-2,'12:15')))
 assert.ok(await starts(4,when(-2,'12:15')))
 await run(assign(5,7))
 await assert.rejects(run(start(5,when(-1,'13:59'))),/ещё не освобождён/)
 await run(update(4,"stage='finished',heating_ended_at="+when(-1,'14:00')))
 await assert.rejects(run(start(5,when(-1,'13:59'))),/ещё работал/)
 await run(start(5,when(-1,'14:00')))
 assert.ok(await starts(5,when(-1,'14:00')))
 await run(update(5,"stage='planned',heating_started_at=null"))
 assert.ok(await starts(5,when(1,'18:00')))
 console.log('OK: migrated reservations, handoff at the same minute, overlap rollback, actual start, release and undo')
}finally{await db.close()}
