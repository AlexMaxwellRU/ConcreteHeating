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
    if(body.action==='create'){
      const display_name=String(body.name??'').trim()
      if(!display_name || display_name.length>100 || typeof body.password!=='string' || body.password.length<8 || body.password.length>72)
        return result(400,'Проверьте имя и пароль. Длина пароля от 8 до 72 символов.')
      let email
      try { email=alias(body.login??'') } catch { return result(400,'Проверьте логин') }
      const secret=keyOf('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY')
      if(!secret) return result(503,'Серверный ключ Supabase не настроен')
      const headers:Record<string,string>={apikey:secret,'Content-Type':'application/json'}
      if(!secret.startsWith('sb_secret_')) headers.Authorization='Bearer '+secret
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
        body:JSON.stringify({user_id:account.id,display_name,is_admin:false,created_by:user.id})})
      if(!link.ok){
        // Only roll back the account that this request just created.
        const rollback=await fetch(url+'/auth/v1/admin/users/'+encodeURIComponent(account.id),{method:'DELETE',headers})
        return result(502,rollback.ok?'Не удалось выдать доступ. Изменения отменены.':'Проверьте новую учётную запись в Supabase Auth. Доступ не выдан.')
      }
      return result(201,'Доступ создан. Электрик может войти по логину и паролю.')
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
