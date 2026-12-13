import assert from 'node:assert/strict'
const env={SUPABASE_URL:'https://local.example',SUPABASE_PUBLISHABLE_KEYS:'{"default":"pk-demo"}',SUPABASE_SECRET_KEYS:'{"default":"sb_secret_dummy"}'}
let isAdmin=false,requestLog=[],messages=[],linked=false
globalThis.Deno={env:{get:k=>env[k]},serve:()=>{}}
globalThis.fetch=async (url,init)=>{
 requestLog.push([url,init])
 if(url.endsWith('/auth/v1/user'))return Response.json({id:'42',email:'admin@example.org',email_confirmed_at:'confirmed'})
 if(url.includes('planner_members?'))return Response.json([{is_admin:isAdmin}])
 if(url.endsWith('/auth/v1/admin/users')){
   assert.equal(init.headers.apikey,'sb_secret_dummy')
   const body=JSON.parse(init.body)
   assert.match(body.email,/@shift.planner.invalid$/)
   assert.ok(body.email_confirm)
   return Response.json({id:'51'})
 }
 if(url.endsWith('/rest/v1/planner_members')){
   const b=JSON.parse(init.body)
   assert.equal(b.is_admin,false)
   assert.ok(!b.password)
   linked=true;return Response.json({})
 }
 if(url.includes('/rest/v1/operation_log?')){
   assert.equal(init.headers.authorization,'Bearer valid')
   return Response.json([{id:9,occurred_at:'2026-12-13T04:30:20Z',old_data:null,new_data:{name:'4/1'},item:'Блок-секция',actor_name:'Администратор',action:'INSERT'}])
 }
 if(url==='https://api.resend.com/emails'){
   messages.push(JSON.parse(init.body))
   return Response.json({id:'test'})
 }
 throw Error('unhandled')
}
const {handle}=await import('../supabase/functions/planner-admin/index.ts')
const call=(b={},auth='Bearer valid',origin='https://alexmaxwellru.github.io')=>handle(new Request('https://local.example/functions/v1/planner-admin',{method:'POST',headers:{origin,authorization:auth},body:JSON.stringify(b)}))
assert.equal((await call({},'')).status,401)
assert.equal((await call({action:'mail'},'Bearer valid','https://foreign.example')).status,403)
assert.equal((await call({action:'create'})).status,403)
isAdmin=true
assert.equal((await call({action:'create',login:'Иван',name:'Иван',password:'ExampleTestOnly'})).status,201)
assert.ok(linked)
const body={action:'mail',from:'2026-12-12',to:'2026-12-13',toEmail:'foreign@example.org',text:'foreignText'}
assert.equal((await call(body)).status,503)
env.RESEND_API_KEY='mock'
assert.equal((await call(body)).status,200)
assert.deepEqual(messages[0].to,['admin@example.org'])
assert.match(messages[0].text,/09:30/)
assert.ok(!messages[0].text.includes('foreignText'))
console.log('Edge OK - origin, session, admin role, internal login, mail configuration, fixed recipient, report')
