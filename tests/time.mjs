import {site,iso,after72,byDay,day,alias,historyRows} from '../planner.js'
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
console.log(process.env.TZ||'default timezone','OK')
