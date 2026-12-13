import { alias, historyRows, report, dateText } from '../../../planner.js'

const origin='https://alexmaxwellru.github.io'
const cors={
  'Access-Control-Allow-Origin':origin,
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
  'Cache-Control':'no-store'
}
const result=(status:number,message:string)=>Response.json({message},{status,headers:cors})
const env=(key:string)=>Deno.env.get(key) || ''
const keyOf=(name:string,legacy:string)=>{
  const keys=JSON.parse(env(name)||'{}')
  return keys.default || Object.values(keys)[0] || env(legacy)
}

export async function handle(req:Request):Promise<Response>{
  if(req.method==='OPTIONS') return new Response(null,{status:204,headers:cors})
  if(req.method!=='POST' || (req.headers.has('origin') && req.headers.get('origin')!==origin))
    return result(403,'Недопустимый запрос')
  const authorization=req.headers.get('authorization')||''
  if(!/^Bearer \S+$/i.test(authorization)) return result(401,'Войдите в планировщик')
  try {
    const url=env('SUPABASE_URL')
    const userHeaders={apikey:keyOf('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY'),authorization}
    // Auth validates the session, then the database checks the current membership under RLS.
    const auth=await fetch(url+'/auth/v1/user',{headers:userHeaders})
    if(!auth.ok) return result(401,'Сессия истекла. Войдите заново.')
    const user=await auth.json()
    const access=await fetch(url+'/rest/v1/planner_members?select=is_admin&user_id=eq.'+encodeURIComponent(user.id),{headers:userHeaders})
    if(!access.ok || (await access.json())[0]?.is_admin!==true)
      return result(403,'Доступно только администратору планировщика')
    const body=await req.json()
    const roles=['foreman','senior','observer','director']
    const memberRole=String(body.role??'senior')
    const validName=(v:unknown)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=100
    const validPassword=(v:unknown)=>typeof v==='string'&&v.length>=8&&new TextEncoder().encode(v).length<=72
    const adminHeaders={...userHeaders,'Content-Type':'application/json',Prefer:'return=representation'}
    const secret=keyOf('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY')
    const headers:Record<string,string>={apikey:secret,'Content-Type':'application/json'}
    if(!secret.startsWith('sb_secret_'))headers.Authorization='Bearer '+secret
    const userQuery=(uid:string)=>'/rest/v1/planner_members?user_id=eq.'+encodeURIComponent(uid)
    const accountPath=(uid:string)=>'/auth/v1/admin/users/'+encodeURIComponent(uid)
    if(['list','edit','credentials','revoke'].includes(body.action)){
      if(!secret)return result(503,'Серверный ключ Supabase не настроен')
      if(body.action==='list'){
        const rows=await fetch(url+'/rest/v1/planner_members?select=user_id,display_name,access_role,is_admin&order=display_name.asc',{headers:adminHeaders})
        if(!rows.ok)return result(502,'Не удалось получить пользователей')
        const members=await rows.json()
        const users=await Promise.all(members.map(async (m:{user_id:string,display_name:string,access_role:string,is_admin:boolean})=>{
          const response=await fetch(url+accountPath(m.user_id),{headers})
          if(!response.ok)throw Error('Не удалось получить логин')
          const a=await response.json()
          const email=String(a.email??'')
          let login=email
          const match=email.match(/^u([0-9a-f]+)@shift\.planner\.invalid$/)
          if(match&&match[1].length%2===0)login=new TextDecoder().decode(Uint8Array.from(match[1].match(/../g)!,x=>parseInt(x,16)))
          return {id:m.user_id,name:m.display_name,role:m.access_role,login,is_admin:m.is_admin,internal:!!match}
        }))
        return Response.json({users},{headers:cors})
      }
      const uid=String(body.id??'')
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid)||uid===user.id)
        return result(403,'Нельзя изменить или удалить администратора')
      const target=await fetch(url+userQuery(uid)+'&select=user_id,is_admin',{headers:adminHeaders})
      if(!target.ok)return result(502,'Не удалось проверить пользователя')
      const member=(await target.json())[0]
      if(!member||member.is_admin)return result(403,'Пользователь не найден или защищён')
      if(body.action==='edit'){
        if(!validName(body.name)||!roles.includes(memberRole))return result(400,'Проверьте имя и роль')
        const updated=await fetch(url+userQuery(uid),{method:'PATCH',headers:adminHeaders,body:JSON.stringify({display_name:body.name.trim(),access_role:memberRole})})
        if(!updated.ok||!(await updated.json()).length)return result(409,'Не удалось изменить права пользователя')
        return result(200,'Имя и права доступа изменены')
      }
      if(body.action==='revoke'){
        const removed=await fetch(url+userQuery(uid),{method:'DELETE',headers:adminHeaders})
        if(!removed.ok||!(await removed.json()).length)return result(409,'Не удалось отозвать доступ')
        return result(200,'Доступ отозван. История операций сохранена')
      }
      const payload:Record<string,unknown>={}
      if(body.login!==undefined&&body.login!==''){
        const old=await fetch(url+accountPath(uid),{headers})
        if(!old.ok||!String((await old.json()).email??'').endsWith('@shift.planner.invalid'))
          return result(400,'Можно менять только служебные логины')
        try{payload.email=alias(body.login);payload.email_confirm=true}catch{return result(400,'Проверьте логин')}
      }
      if(body.password!==undefined&&body.password!==''){
        if(!validPassword(body.password))return result(400,'Пароль: не менее 8 символов и не более 72 байт')
        payload.password=body.password
      }
      if(!Object.keys(payload).length)return result(400,'Укажите новый логин или пароль')
      const updated=await fetch(url+accountPath(uid),{method:'PUT',headers,body:JSON.stringify(payload)})
      if(!updated.ok)return result(400,'Не удалось изменить логин или пароль. Проверьте уникальность логина и требования к паролю.')
      return result(200,'Данные входа изменены')
    }
    if(body.action==='create'){
      const display_name=String(body.name??'').trim()
      if(!validName(display_name)||!validPassword(body.password)||!roles.includes(memberRole))
        return result(400,'Проверьте имя и пароль. Длина пароля от 8 до 72 символов.')
      let email
      try { email=alias(body.login??'') } catch { return result(400,'Проверьте логин') }
      if(!secret) return result(503,'Серверный ключ Supabase не настроен')
      const response=await fetch(url+'/auth/v1/admin/users',{
        method:'POST',headers,body:JSON.stringify({email,password:body.password,email_confirm:true})
      })
      if(!response.ok){
        const err=await response.json().catch(()=>({}))
        if(['email_exists','user_already_exists'].includes(err.error_code || err.code))
          return result(409,'Логин занят. Выберите другой.')
        return result(400,'Не удалось создать пользователя. Проверьте уникальность логина и сложность пароля.')
      }
      const account=await response.json()
      if(!account.id) return result(502,'Не получен идентификатор пользователя')
      const link=await fetch(url+'/rest/v1/planner_members',{method:'POST',headers,
        body:JSON.stringify({user_id:account.id,display_name,is_admin:false,access_role:memberRole,created_by:user.id})})
      if(!link.ok){
        // Only roll back the account that this request just created.
        const rollback=await fetch(url+'/auth/v1/admin/users/'+encodeURIComponent(account.id),{method:'DELETE',headers})
        return result(502,rollback.ok?'Не удалось выдать доступ. Изменения отменены.':'Проверьте новую учётную запись в Supabase Auth. Доступ не выдан.')
      }
      return result(201,'Доступ создан. Пользователь может войти по логину и паролю.')
    }
    if(body.action==='mail'){
      const key=env('RESEND_API_KEY')
      if(!key) return result(503,'Отправка не настроена. Добавьте RESEND_API_KEY в секреты Edge Functions в Supabase.')
      if(!user.email_confirmed_at || !user.email || user.email.endsWith('.invalid'))
        return result(400,'У администратора нет подтверждённой почты')
      const {from,to}=body
      if(typeof from!=='string' || typeof to!=='string') return result(400,'Проверьте даты отчёта')
      let rows
      try{
        rows=await historyRows(async (query:string)=>{
          const page=await fetch(url+'/rest/v1/operation_log'+query,{headers:userHeaders})
          if(!page.ok) throw Error()
          return page.json()
        },from,to)
      }catch{ return result(400,'Не удалось получить журнал. Проверьте или сократите период.') }
      if(!rows.length) return result(400,'В выбранном периоде нет записей')
      const text=report(rows,from,to)
      if(new TextEncoder().encode(text).length>3000000) return result(400,'Письмо слишком большое. Сократите период.')
      // Users cannot set recipients, subject, sender, content or URL.
      const sent=await fetch('https://api.resend.com/emails',{
        method:'POST',
        headers:{'Authorization':'Bearer '+key,'Content-Type':'application/json',
          'Idempotency-Key':['planner',user.id,from,to,rows[0].id,Math.floor(Date.now()/60000)].join('-')},
        body:JSON.stringify({from:env('PLANNER_MAIL_FROM')||'Прогрев бетона <onboarding@resend.dev>',
          to:[user.email],subject:'Журнал прогрева · '+dateText(from)+' — '+dateText(to),text})
      })
      if(!sent.ok) return result(502,'Почтовый сервис отклонил отправку. Проверьте ключ, адрес аккаунта и домен отправителя в Resend.')
      return result(200,'Почтовый сервис принял письмо для '+user.email+'. Записей — '+rows.length+'.')
    }
    return result(400,'Неизвестная операция')
  }catch{ return result(502,'Не удалось выполнить запрос на сервере. Проверьте связь и состояние операции.') }
}
// Diagnostic for project operators. Never record keys, addresses or request content.
console.info('Planner configuration: ' + JSON.stringify({
  mailConfigured: Boolean(env('RESEND_API_KEY')),
  adminConfigured: Boolean(keyOf('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY')),
  authConfigured: Boolean(keyOf('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY'))
}))
Deno.serve(handle)
