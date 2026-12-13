import {site,iso,after72,byDay,day,alias,historyRows,freeUnits,displayPours,pourDay,startOf} from '../planner.js'
import assert from 'node:assert/strict'
assert.equal(day('2026-12-13T19:00:00Z'),'2026-12-14')
assert.equal(site('2026-12-15T18:47:00Z'),'2026-12-15T23:47')
assert.equal(iso('2026-12-15T23:47'),'2026-12-15T18:47:00.000Z')
assert.equal(after72('2026-12-30T09:00'),'2027-01-02T09:00')
assert.equal(after72('2028-02-27T23:35'),'2028-03-01T23:35')
const a={state:'reserved',reserved_from:iso('2026-12-15T23:47'),reserved_to:iso('2026-12-18T00:00')}
assert.deepEqual([14,15,16,17,18].map(x=>byDay(a,'2026-12-'+x)),[false,true,true,true,false])
a.state='active';a.started_at=iso('2026-12-14T20:01')
const now=Date.parse(iso('2026-12-19T13:30'))
assert.deepEqual([14,15,16,17,18,19,20].map(x=>byDay(a,'2026-12-'+x,now)),[true,true,true,true,true,true,false])
a.state='released';a.released_at=iso('2026-12-16T00:00')
assert.deepEqual([14,15,16,17].map(x=>byDay(a,'2026-12-'+x,now)),[true,true,false,false])
assert.equal(alias('ИвАн'),alias('иван'))
assert.throws(()=>alias('a@b.c'))
const rows=await historyRows(async q=>q.includes('id=lt.5')?[{id:4}]:Array.from({length:200},(_,i)=>({id:204-i})),'2026-12-13','2026-12-16')
assert.equal(rows.length,201)
const plan={id:'a',pour_no:'10',stage:'planned',brigade:2,kind:'slab',section_id:'A',
  planned_pour:iso('2026-12-15T09:00'),planned_release:iso('2026-12-18T00:00')}
const active={...plan,id:'b',pour_no:'2',stage:'heating',heating_started_at:iso('2026-12-14T20:01'),
  planned_pour:iso('2026-12-14T23:30'),brigade:1}
const paused={...plan,id:'c',pour_no:'4/1',stage:'paused',section_id:null}
const past={...plan,id:'d',pour_no:'1',stage:'finished',planned_pour:iso('2026-12-10T09:00'),
  heating_ended_at:iso('2026-12-12T00:00')}
const items=[plan,paused,active,past]
const ids=(filters)=>displayPours(items,filters).map(p=>p.id).join('')
assert.equal(ids({order:'current'}),'bacd')
assert.equal(ids({order:'planned'}),'abcd')
assert.equal(ids({order:'numUp'}),'dbca')
assert.equal(ids({order:'numDown'}),'acbd')
assert.equal(ids({order:'dateUp'}),'dbca')
assert.equal(ids({order:'dateDown'}),'acbd')
assert.equal(ids({status:'current'}),'ba')
assert.equal(ids({status:'planned',section:'A',kind:'slab',brigade:'2'}),'a')
assert.equal(ids({status:'heating'}),'b')
assert.equal(ids({section:'none'}),'c')
assert.equal(ids({kind:'wall'}),'')
assert.equal(startOf(active),Date.parse(active.heating_started_at))
assert.equal(pourDay(plan,'2026-12-18',now),'')
assert.equal(pourDay(past,'2026-12-11',now),'past')
assert.equal(pourDay(past,'2026-12-12',now),'')
assert.equal(pourDay(active,'2026-12-19',now),'hot')
assert.equal(pourDay(paused,'2026-12-16',now),'pause')
assert.equal(pourDay({...plan,stage:'cancelled'},'2026-12-16',now),'out')
const units=['10','3','2','8','4','7','9'].map(code=>({id:code,code,status:code==='3'?'repair':'available'}))
const bookings=[
 {transformer_id:'2',state:'reserved',reserved_from:plan.planned_release,reserved_to:iso('2026-12-20T09:00')},
 {transformer_id:'4',state:'reserved',reserved_from:iso('2026-12-14T09:00'),reserved_to:plan.planned_pour},
 {transformer_id:'7',state:'active',reserved_from:iso('2026-12-11T09:00'),reserved_to:iso('2026-12-12T09:00')},
 {transformer_id:'8',state:'reserved',reserved_from:iso('2026-12-17T23:59'),reserved_to:iso('2026-12-19T00:00')},
 {transformer_id:'9',state:'active',pour_id:'b',reserved_from:plan.planned_pour,reserved_to:plan.planned_release}
]
assert.deepEqual(freeUnits(plan,units,bookings,now).map(x=>x.code),['2','4','10'])
assert.deepEqual(freeUnits(active,units,bookings,now).map(x=>x.code),['2','10'])
console.log(process.env.TZ||'default timezone','OK')
