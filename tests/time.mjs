import {site,iso,after72,byDay,day,alias,historyRows,freeUnits,fleetStatus,displayPours,pourDay,startOf,unitSlice,pourSlice} from '../planner.js'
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
// Current counts are disjoint. Future reservations count distinct units even if already busy.
const fleet=[...units,{id:'out',status:'retired'}]
const reserve=(transformer_id,from,to,state='reserved')=>({transformer_id,state,reserved_from:iso('2026-12-'+from),reserved_to:iso('2026-12-'+to)})
const reservations=[
  reserve('10','19T17:00','20T00:00'),reserve('10','21T10:00','23T10:00'),
  reserve('2','19T17:00','20T00:00'),reserve('4','18T12:00','19T17:00'),
  reserve('4','21T10:00','23T10:00'),reserve('7','19T01:00','19T12:00','active'),
  reserve('7','19T12:00','19T19:00'),reserve('8','18T13:00','19T13:30'),
  reserve('9','19T14:00','20T16:00','cancelled'),reserve('9','18T09:00','19T15:00','released')
]
const boundary=Date.parse(iso('2026-12-19T17:00'))
assert.deepEqual(fleetStatus(fleet,reservations,now),{
  free:4,working:1,reserved:1,unavailable:1,future:3,freeWithFuture:2,
  nextStart:boundary,nextCount:2,nextChange:boundary
})
const atStart=fleetStatus(fleet,reservations,boundary)
assert.equal(atStart.reserved,2)
assert.equal(atStart.future,2)
assert.equal(atStart.freeWithFuture,1)
assert.equal(atStart.nextChange,Date.parse(iso('2026-12-19T19:00')))
assert.equal(fleetStatus(fleet,reservations,Date.parse(iso('2026-12-20T00:00'))).reserved,0)
assert.equal(fleetStatus(fleet,[],now).nextStart,null)
assert.equal(fleetStatus(fleet,[],now).free,6)
const evening={...plan,planned_pour:iso('2026-12-26T10:00'),planned_start:iso('2026-12-26T18:00'),planned_release:iso('2026-12-29T14:00')}
assert.equal(startOf(evening),Date.parse(evening.planned_start))
assert.deepEqual(pourSlice(evening,'2026-12-26'),{from:1080,to:1440,state:'booked',overdue:false})
assert.deepEqual(pourSlice(evening,'2026-12-27'),{from:0,to:1440,state:'booked',overdue:false})
assert.deepEqual(pourSlice(evening,'2026-12-29'),{from:0,to:840,state:'booked',overdue:false})
assert.equal(pourSlice({...evening,planned_release:iso('2026-12-29T00:00')},'2026-12-29'),null)
assert.equal(pourSlice({...evening,planned_start:iso('2026-12-27T00:01')},'2026-12-26'),null)
const actual={...evening,stage:'finished',heating_started_at:iso('2026-12-26T18:17'),heating_ended_at:iso('2026-12-26T23:59')}
assert.deepEqual(pourSlice(actual,'2026-12-26'),{from:1097,to:1439,state:'past',overdue:false})
const earlier=reserve('2','23T18:00','26T14:00','active')
const replacement={...earlier,started_at:iso('2026-12-26T11:30')}
assert.deepEqual(unitSlice(replacement,'2026-12-26',now),{from:690,to:840,overdue:false})
assert.equal(unitSlice(replacement,'2026-12-25',now),null)
assert.deepEqual(unitSlice({...replacement,state:'released',released_at:iso('2026-12-26T12:00')},'2026-12-26'),{from:690,to:720,overdue:false})
assert.equal(unitSlice({...earlier,state:'cancelled'},'2026-12-26'),null)
const sameDay=[earlier,reserve('4','26T10:00','26T18:00'),reserve('7','26T13:00','26T18:01'),
 reserve('8','29T14:00','30T00:00'),reserve('9','29T13:59','30T00:00')]
assert.deepEqual(freeUnits(evening,units,sameDay,now).map(t=>t.code),['2','4','8','10'])
assert.equal(freeUnits(evening,units,sameDay,Date.parse(iso('2026-12-26T14:01'))).some(t=>t.code==='2'),false)
console.log(process.env.TZ||'default timezone','OK')
