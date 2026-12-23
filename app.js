import {ms,site,day,iso,plusDays,after72,dateText,fmt,textSort,live,openPour,unitSlice,
        labels,changes,report,historyRows,alias,isCurrent,running,startOf,fleetStatus,freeUnits,displayPours,pourSlice,loginEmail,recoveryEmail,checkNewPassword,recoveryCode,roleNames,canAct} from './planner.js?v=0.7.0'

const host='https://xklmotmtbdsfvgrazpho.supabase.co'
const key='sb_publishable_EJ7ruOA20py1kdVSCt_fOg_astIRq7_'
const $=id=>document.getElementById(id)
const e=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const tabs={overview:'Сводка',pours:'Заливки',equipment:'ТМО',tasks:'Задания',handover:'Смена',lists:'Справочники',history:'Журнал',profile:'Личный кабинет'}
const tables=['transformers','pours','allocations','shift_tasks','shift_log','brigades','sections']
const data={}
let session=null, member=null, refreshing=null, busy=false, tab='overview', toast, week=0, focusId=''
const defaultFilters=()=>({order:'current',status:'',section:'',brigade:'',kind:''})
let filters=defaultFilters(), taskPour='', clearTicket=null, extraFilters=false
let recovery=null, userList=[]
let fleetTimer
let history={from:plusDays(day(),-6),to:day(),rows:[],limit:40}
const get=(table,id)=>data[table]?.find(r=>String(r.id)===String(id))
const current=p=>data.allocations.filter(a=>a.pour_id===p.id && live(a))
const ref=(table,id)=>get(table,id)?.name||'—'
const code=a=>get('transformers',a.transformer_id)?.code??a.previous_code??'—'
const locationText=p=>`Блок-секция ${ref('sections',p.section_id)} · этаж ${p.floor_label||'—'}`
const title=p=>`№ ${p.pour_no} · ${labels[p.kind]} · ${locationText(p)}`
const sorted=a=>[...a].sort((x,y)=>textSort(x.name??x.code,y.name??y.code))
const pourList=()=>data.pours.slice().sort((x,y)=>Number(openPour(y))-Number(openPour(x))||ms(x.planned_pour)-ms(y.planned_pour))
function assigned(p){
  const list=openPour(p)?current(p):data.allocations.filter(a=>a.pour_id===p.id && a.state==='released')
  return [...new Set(list.map(code))].sort(textSort).join('-') || '—'
}
function tell(msg,bad=false){
  clearTimeout(toast)
  $('notice').hidden=!msg
  $('notice').className=bad?'bad':''
  $('notice').textContent=msg
  toast=setTimeout(()=>$('notice').hidden=true,bad?9500:3400)
}
function failure(err){
  const msg=err.message
  if(err.code==='23P01')return 'Время прогрева пересекается с другим назначением ТМО. Проверьте начало и окончание прогрева. Изменения не сохранены.'
  if(/allocation_one_active/.test(msg))return 'ТМО ещё в работе на другой заливке. Сначала отметьте его освобождение.'
  if(/allocation_one_per_pour/.test(msg)) return 'Этот ТМО уже назначен на заливку.'
  if(err.code==='23505') return 'Такой номер или название уже есть в списке.'
  if(err.code==='23503') return 'Запись используется. Сначала измените связанные карточки.'
  if(err.code==='23514') return 'Проверьте введённые значения и порядок дат.'
  if(err.code==='invalid_credentials'||/Invalid login credentials/i.test(msg)) return 'Проверьте логин или почту и пароль.'
  if(err.code==='otp_expired'||/token has expired|invalid.*otp|expired.*token/i.test(msg))return 'Код неверный или истёк. Запросите новый.'
  if(err.code==='over_email_send_rate_limit'||err.code==='over_request_rate_limit')return 'Слишком много запросов. Повторите позднее.'
  if(err.code==='same_password')return 'Новый пароль должен отличаться от прежнего.'
  if(/invalid refresh|refresh token|JWT expired/i.test(msg)) return 'Сессия истекла. Войдите заново.'
  if(err instanceof TypeError && /fetch|network/i.test(msg)) return 'Нет связи с сервером. Перед повтором обновите данные.'
  return msg
}
const SESSION_KEY='concrete_heating_session_v1'
const OLD_SESSION_KEY='ch_session'
function storedValue(kind,key){
  try{return window[kind].getItem(key)}catch{return null}
}
function writeStored(kind,key,value){
  try{
    if(value===null)window[kind].removeItem(key)
    else window[kind].setItem(key,value)
    return true
  }catch{return false}
}
function parseSession(raw){
  try{
    const value=JSON.parse(raw)
    if(typeof value?.access_token==='string'&&typeof value.refresh_token==='string'&&
       Number.isFinite(value.expires_at)&&typeof value.user?.id==='string')return value
  }catch{}
  return null
}
function persistentSession(){
  return parseSession(storedValue('localStorage',SESSION_KEY))
}
function saveSession(value){
  session=value
  if(!value){
    writeStored('localStorage',SESSION_KEY,null)
    writeStored('sessionStorage',OLD_SESSION_KEY,null)
    return
  }
  // Store only the auth session, never the entered password or OTP.
  const safe={access_token:value.access_token,refresh_token:value.refresh_token,
    expires_at:value.expires_at,user:{id:value.user?.id,email:value.user?.email}}
  const raw=JSON.stringify(safe)
  if(writeStored('localStorage',SESSION_KEY,raw))writeStored('sessionStorage',OLD_SESSION_KEY,null)
  else writeStored('sessionStorage',OLD_SESSION_KEY,raw)
}
function restoreSession(){
  const value=persistentSession()||parseSession(storedValue('sessionStorage',OLD_SESSION_KEY))
  if(value)saveSession(value)
  else saveSession(null)
  return value
}
function authExpired(err){
  return [401,403].includes(err.status)||['refresh_token_not_found','refresh_token_already_used','session_not_found','session_expired','bad_jwt','user_not_found','user_banned'].includes(err.code)||
    /invalid refresh token|refresh token not found|JWT expired/i.test(err.message)
}
async function refreshSession(){
  const refresh=async()=>{
    if(!session)throw Error('Войдите в планировщик')
    const latest=persistentSession()
    // Another tab may already have rotated the refresh token.
    if(latest?.user.id===session.user?.id&&latest.refresh_token!==session.refresh_token)session=latest
    if(session.expires_at*1000>=Date.now()+60000)return
    const before=session
    const fresh=await request('/auth/v1/token?grant_type=refresh_token','POST',{refresh_token:before.refresh_token})
    if(session!==before)throw Error('Сессия изменена. Войдите заново.')
    saveSession(fresh)
  }
  if(navigator.locks?.request)await navigator.locks.request(SESSION_KEY,refresh)
  else await refresh()
}
async function resume(){
  if(!session)return
  try{
    await load()
    $('resume').hidden=true
  }catch(err){
    if(!session||authExpired(err)){leave();throw err}
    $('resume').hidden=false
    throw Error('Не удалось восстановить сессию. Проверьте сеть и нажмите «Повторить вход». Сессия сохранена.')
  }
}
async function request(path,method='GET',body,bearer){
  const headers={apikey:key,'Content-Type':'application/json'}
  if(bearer) headers.Authorization='Bearer '+bearer
  if(path.startsWith('/rest/')&&method!=='GET') headers.Prefer='return=representation'
  const response=await fetch(host+path,{method,headers,cache:'no-store',body:body===undefined?undefined:JSON.stringify(body)})
  const out=await response.json().catch(()=>null)
  if(!response.ok) throw Object.assign(new Error(out?.message||out?.msg||out?.error_description||('Ошибка сервера '+response.status)),{code:out?.code||out?.error_code,status:response.status})
  return out
}
async function token(){
  if(!session) throw Error('Войдите в планировщик')
  if(session.expires_at*1000<Date.now()+60000){
    if(!refreshing) refreshing=refreshSession().catch(err=>{
      if(authExpired(err))leave()
      throw err
    }).finally(()=>{refreshing=null})
    await refreshing
  }
  return session.access_token
}
async function api(path,method,body){return request('/rest/v1/'+path,method,body,await token())}
async function rpc(name,args={}){return api('rpc/'+name,'POST',args)}
async function admin(body){return request('/functions/v1/planner-admin','POST',body,await token())}
async function write(table,id,payload,filter=''){
  const method=payload===null?'DELETE':id?'PATCH':'POST'
  const query=id?'?id=eq.'+encodeURIComponent(id)+filter:''
  const rows=await api(table+query,method,payload??undefined)
  if(!rows?.length) throw Error('Запись уже изменена или удалена. Обновите данные.')
  return rows[0]
}
async function all(table){
  const result=[]
  for(let offset=0;;offset+=500){
    const rows=await api(table+'?select=*&order=id.asc&limit=500&offset='+offset)
    result.push(...rows)
    if(rows.length<500) return result
  }
}
async function readHistory(from,to){
  const rows=await historyRows(q=>api('operation_log'+q),from,to)
  history={from,to,rows,limit:40}
}
async function load(){
  const profile=await api('planner_members?select=display_name,user_id,is_admin,access_role&user_id=eq.'+encodeURIComponent(session.user.id))
  if(!profile.length){leave();throw Error('Для этой учётной записи доступ не выдан. Обратитесь к администратору.')}
  const rows=await Promise.all(tables.map(all))
  if(tab==='history') await readHistory(history.from,history.to)
  member=profile[0]
  tables.forEach((name,i)=>data[name]=rows[i])
  if(filters.brigade&&!get('brigades',filters.brigade))filters.brigade=''
  if(filters.section&&filters.section!=='none'&&!get('sections',filters.section))filters.section=''
  $('login').hidden=true
  $('resume').hidden=true
  $('app').hidden=$('refresh').hidden=$('logout').hidden=false
  $('who').textContent=member.display_name+' · '+roleNames[member.access_role]
  $('updated').textContent='Обновлено в '+site().slice(11)+' · UTC+5'
  render()
}
function leave(){
  clearTimeout(fleetTimer)
  saveSession(null)
  member=null
  userList=[]
  tab='overview'
  week=0
  filters=defaultFilters();taskPour='';clearTicket=null;extraFilters=false
  history={from:plusDays(day(),-6),to:day(),rows:[],limit:40}
  tables.forEach(t=>data[t]=[])
  $('login').hidden=false
  $('resume').hidden=true
  $('app').hidden=$('refresh').hidden=$('logout').hidden=true
  $('view').replaceChildren()
  $('who').textContent=''
  close()
}
async function run(work){
  if(busy) return
  busy=true
  document.body.classList.add('wait')
  $('error').hidden=true
  tell('')
  try { await work() }
  catch(err){
    if($('modal').open){
      $('error').hidden=false
      $('error').textContent=failure(err)
      $('error').scrollIntoView({block:'nearest'})
    }else tell(failure(err),true)
  }finally{busy=false;document.body.classList.remove('wait')}
}
async function changed(note='Изменения сохранены'){
  close()
  try{await load();tell(note)}
  catch{tell('Запись сохранена, но список обновить не удалось. Нажмите ↻.',true)}
}
$('loginForm').onsubmit=event=>{
  event.preventDefault()
  const form=event.currentTarget, values=new FormData(form)
  run(async()=>{
    const email=loginEmail(values.get('login'))
    saveSession(await request('/auth/v1/token?grant_type=password','POST',{email,password:values.get('password')}))
    form.reset()
    hidePasswords(form)
    await resume()
  })
}
$('resume').onclick=()=>run(resume)
$('logout').onclick=()=>run(async()=>{
  let access=session?.access_token
  try{access=await token()}catch{}
  leave()
  await localLogout(access)
})
$('refresh').onclick=()=>run(async()=>{await load();tell('Данные обновлены')})
$('forgot').onclick=()=>{if(!busy)recoveryForm($('loginForm').elements.login.value)}
function hidePasswords(root){
  for(const b of root.querySelectorAll('[data-password-toggle]')){
    const input=b.parentElement.querySelector('input')
    input.type='password';b.setAttribute('aria-pressed','false')
    b.setAttribute('aria-label','Показать пароль');b.title='Показать пароль'
  }
}
function togglePassword(b){
  const input=b.parentElement.querySelector('input')
  if(!input)return
  const visible=input.type==='password'
  input.type=visible?'text':'password'
  b.setAttribute('aria-pressed',String(visible))
  b.setAttribute('aria-label',visible?'Скрыть пароль':'Показать пароль')
  b.title=visible?'Скрыть пароль':'Показать пароль'
}
async function localLogout(access){
  if(access)try{await request('/auth/v1/logout?scope=local','POST',{},access)}catch{}
}
function dropRecovery(){
  const access=recovery?.access
  recovery=null
  if(access)void localLogout(access)
}
function recoveryForm(prefill=''){
  dropRecovery()
  const email=String(prefill).includes('@')&&!String(prefill).toLowerCase().endsWith('.invalid')?prefill.trim():''
  show('Восстановление пароля',form('recovery-send','',
    note('Для аккаунта с настоящей почтой. Если вам выдали только логин, обратитесь к администратору.')+
    field('Электронная почта','email',email,'required autocomplete="email" autocapitalize="off" spellcheck="false"','email'),
    'Получить код'))
}
function codeForm(){
  show('Введите код из письма',form('recovery-verify','',
    note('Если адрес зарегистрирован, на него отправлен одноразовый код. Проверьте также папку «Спам».')+
    field('Код (6 цифр)','code','','required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"')+
    btn('recovery-again','Запросить новый код','','quiet'),'Подтвердить'))
}
function newPasswordFields(){
  return field('Новый пароль','password','','required minlength="8" maxlength="72" autocomplete="new-password"','password')+
    field('Повторите пароль','repeat','','required minlength="8" maxlength="72" autocomplete="new-password"','password')
}
function profile(){
  const email=session?.user?.email||''
  const internal=email.endsWith('@shift.planner.invalid')
  return heading('Личный кабинет')+'<section class="panel stack"><h3>'+e(member.display_name)+'</h3>'+
    note((roleNames[member.access_role]||'Участник')+(internal?' · Вход по служебному логину':email?' · '+email:''))+
    btn('password-change','Сменить пароль','','primary')+'</section>'
}
function changePasswordForm(){
  show('Смена пароля',form('password-change','',
    field('Текущий пароль','current','','required autocomplete="current-password"','password')+
    newPasswordFields()+note('После смены пароля войдите заново с новым паролем.'),
    'Сменить пароль'))
}

const role=()=>member?.access_role
const allowed=(a,id='')=>canAct(role(),a,id)
const btn=(a,label,id='',cls='')=>allowed(a,id)?`<button type="button" class="${cls}" data-act="${a}" data-id="${e(id)}">${e(label)}</button>`:''
const del=(table,id)=>btn('delete-'+table,'Удалить',id,'danger')
const pill=(state)=>`<span class="pill ${state==='paused'?'pause':['heating','active'].includes(state)?'hot':['finished','available','released'].includes(state)?'ok':['retired','cancelled','offsite'].includes(state)?'gray':''}">${e(labels[state])}</span>`
const note=s=>s?`<p class="muted spaced pre">${e(s)}</p>`:''
const empty=t=>`<p class="empty">${e(t)}</p>`
const heading=(name,action,label)=>`<div class="sectionHead bar"><h2>${name}</h2>${action?btn(action,'＋ '+label,'','primary'):''}</div>`
const options=(pairs,v)=>pairs.map(([value,text])=>`<option value="${e(value)}" ${String(value)===String(v)?'selected':''}>${e(text)}</option>`).join('')
const pick=(label,name,items,v,attr='')=>`<label>${label}<select name="${name}" ${attr}>${options(items.map(x=>typeof x==='string'?[x,labels[x]]:x),v)}</select></label>`
const field=(label,name,v='',attrs='',type='text')=>{
  const input=`<input type="${type}" name="${name}" value="${e(v)}" ${attrs}>`
  return `<label>${label}${type==='password'?'<span class="passwordField">'+input+'<button type="button" class="passwordToggle" data-password-toggle aria-label="Показать пароль" aria-pressed="false" title="Показать пароль">👁</button></span>':input}</label>`
}
const memo=(v='',name='notes',title='Примечание')=>`<label>${title}<textarea name="${name}" ${name==='message'?'required maxlength="4000"':''}>${e(v)}</textarea></label>`
const clockOptions=count=>Array.from({length:count},(_,i)=>{
  const value=String(i).padStart(2,'0')
  return [value,value]
})
const hours=clockOptions(24), minutes=clockOptions(60)
const pair=(title,key,local='',optional=false)=>{
  const [date='',hour='',minute='']=local.split(/[T:]/)
  const attrs=part=>`aria-label="${e(title)}, ${part}" ${optional?'':'required'}`
  const choices=(items,value)=>options(optional?[['','–'],...items]:items,value)
  return `<div class="datefield" data-time="${key}"><div class="datelabel">${e(title)}</div><div class="datepair">
   ${field('Дата',key+'_date',date,attrs('дата'),'date')}
   <div class="timefield">Время (24 ч)
     <div class="clock-pair">
       <select name="${key}_hour" ${attrs('часы')}>${choices(hours,hour)}</select>
       <span aria-hidden="true">:</span>
       <select name="${key}_minute" ${attrs('минуты')}>${choices(minutes,minute)}</select>
     </div>
   </div></div></div>`
}
const defaultStart=()=>day()+'T09:00'
const listOptions=(name)=>sorted(data[name]).map(o=>[o.id,o.name])
function show(title,content){
  $('contents').innerHTML=content
  $('modalName').textContent=title
  $('error').hidden=true
  if(!$('modal').open) $('modal').showModal()
  $('modal').scrollTop=0
}
function close(){
  dropRecovery()
  clearTicket=null
  $('modal').close()
  $('contents').replaceChildren()
}
$('close').onclick=()=>{if(!busy)close()}
$('modal').oncancel=ev=>{if(busy)ev.preventDefault();else{clearTicket=null;dropRecovery()}}
$('modal').onclose=()=>$('contents').replaceChildren()
function form(type,id,body,save='Сохранить',remove='',style='primary'){
  return `<form data-form="${type}" data-id="${e(id)}">${body}
   <div class="submit block">${remove}${btn('close','Отмена')}<button class="${style}">${save}</button></div></form>`
}
function render(){
  if(!member) return
  clearTimeout(fleetTimer)
  $('nav').innerHTML=Object.entries(tabs).map(([v,t])=>`<button data-tab="${v}" ${tab===v?'aria-current="page"':''}>${t}</button>`).join('')+'<a class="help-link" href="./help.html" target="_blank" rel="noopener noreferrer">Как работать?</a>'
  $('view').innerHTML=({overview,pours,equipment,tasks,handover,lists,history:audit,profile}[tab])()
  if(tab==='overview')refreshFleet()
  if(focusId){$(focusId)?.scrollIntoView({block:'center'});focusId=''}
}
function taskMark(p,compact=false){
  const list=data.shift_tasks.filter(t=>t.pour_id===p.id)
  const done=list.filter(t=>t.done).length
  const cls=!list.length?'neutral':done===list.length?'ok':'pending'
  const msg=!list.length?'Заданий нет':done===list.length?'Все задания выполнены':'Выполнены не все задания!'
  if(compact)return `<button type="button" class="task-dot ${cls}" data-act="pour-tasks" data-id="${p.id}" title="${msg}" aria-label="Задания заливки № ${e(p.pour_no)}. ${msg}">${!list.length?'–':done===list.length?'✓':'!'}</button>`
  return `<button type="button" class="task-mark ${cls}" data-act="pour-tasks" data-id="${p.id}">
    <span>${msg}</span><b>${list.length?done+'/'+list.length+' · ':''}Задания →</b></button>`
}
const shortage=p=>Math.max(0,Math.max(1,p.required_tmo)-current(p).length)
function stageButton(p,full=false){
  if(!openPour(p))return ''
  if(running(p))return btn('finish','Завершить прогрев',p.id)+(full?btn('undo-start','Отменить старт',p.id):'')
  if(shortage(p)||!p.required_tmo)return `<button type="button" disabled title="Сначала назначьте необходимое количество ТМО">Начать прогрев</button>`
  return btn('start','Начать прогрев',p.id,'heat')
}
function summary(p){
  return `<div class="summary line">
    <div><h3>№ ${e(p.pour_no)} · ${labels[p.kind]}</h3>${pill(p.stage)}</div>
    <div><b>${e(ref('brigades',p.brigade))}</b><p class="muted">${e(locationText(p))}</p>
    ${p.zone?`<p class="muted">Оси ${e(p.zone)}</p>`:''}</div>
    <div><div class="codes">ТМО ${e(assigned(p))}</div><div class="muted">${openPour(p)?`Назначено ${current(p).length} из ${p.required_tmo} · `:''}ХК ${p.cold_ends}</div></div>
    <div class="actions">${btn('open','Карточка',p.id)}${stageButton(p)}</div>
  </div>
  <div class="muted">Бетонирование ${fmt(p.planned_pour)}${p.concrete_end?' — '+fmt(p.concrete_end):''} ·
  ${p.heating_started_at?'Прогрев с ':'План прогрева '}${fmt(p.heating_started_at||p.planned_start)} — ${fmt(p.heating_ended_at||p.planned_release)}</div>${taskMark(p)}`
}
// Recompute on reservation boundaries without reloading the tables or losing scroll position.
function refreshFleet(){
  clearTimeout(fleetTimer)
  const panel=$('fleetStats')
  if(!panel||!member||tab!=='overview')return
  const s=fleetStatus(data.transformers,data.allocations)
  const metrics=[['Свободно сейчас',s.free,'green'],['В работе',s.working,'red'],['В резерве сейчас',s.reserved,'blue'],['Недоступно',s.unavailable,'']]
  panel.innerHTML=`<div class="stats">${metrics.map(([k,n,c])=>`<div><div class="muted">${k}</div><div class="value ${c}">${n}</div></div>`).join('')}</div>
    <div class="reserve-info">
      <div class="forecast"><b>Будущие резервы · ${s.future} ТМО</b>
        ${s.nextCount?`<span>Ближайший — ${fmt(s.nextStart).replace(' ',' в ')} · ${s.nextCount} ТМО</span>`:''}</div>
      ${s.future?`<p>Свободно без будущих резервов — <b>${s.free-s.freeWithFuture} ТМО</b></p>`:''}
      <p class="muted">Резерв действует с планового начала прогрева. При запуске ТМО переходит в работу.</p>
    </div>`
  if(Number.isFinite(s.nextChange))fleetTimer=setTimeout(refreshFleet,Math.min(86400000,Math.max(0,s.nextChange-Date.now())+50))
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshFleet()})
function overview(){
  const units=data.transformers.filter(t=>t.status!=='retired')
  const now=Date.now(), active=data.allocations.filter(a=>a.state==='active')
  const plans=pourList().filter(isCurrent)
  const paused=data.pours.filter(p=>p.stage==='paused')
  const alerts=plans.filter(p=>shortage(p)>0||p.required_tmo<1)
    .map(p=>`Заливка № ${p.pour_no} · ${p.required_tmo<1?'уточните потребность в ТМО':'не назначено ТМО — '+shortage(p)}`)
  for(const a of active) if(ms(a.reserved_to)<=now) alerts.push(`ТМО № ${code(a)} · плановый срок истёк, не освобождён`)
  return `<div class="bar sectionHead"><h2>Парк ТМО · ${units.length}</h2>${btn('pour','＋ Заливка','','primary')}</div>
    <div id="fleetStats" class="panel"></div>
    ${alerts.length?`<div class="panel alert">${alerts.map(e).join('<br>')}</div>`:''}
    ${paused.length?`<section class="panel paused"><h2>Приостановлены · ${paused.length}</h2><div class="list">
      ${paused.map(p=>summary(p)+`<div class="bar spaced"><b>Не хватает ТМО · ${shortage(p)}</b>${btn('allocate','Назначить замену',p.id,'primary')}</div>`).join('')}</div></section>`:''}
    <section class="panel"><div class="bar"><h2>План заливок</h2><span class="muted">${plans.length} в списке</span></div>
    <div class="list">${plans.map(summary).join('')||empty('Нет открытых заливок')}</div></section>${timeline(units,now)}`
}
const clockAt=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')
function slotTimes(span){
  if(span.overdue)return 'идёт'
  if(span.from===0&&span.to===1440)return ''
  if(span.from===0)return 'до '+clockAt(span.to)
  if(span.to===1440)return 'с '+clockAt(span.from)
  return clockAt(span.from)+'–'+clockAt(span.to)
}
function previewButton(p,span,tabStop=true,assignment=null){
  const times=span?slotTimes(span):''
  let info=title(p)+' · '+labels[p.stage]
  if(assignment)info+=' · ТМО № '+code(assignment)+' · '+labels[assignment.state]
  if(span)info+=' · '+clockAt(span.from)+(span.overdue?' — ещё в работе':'–'+clockAt(span.to))
  // Geometry uses minutes from midnight. The whole cell remains tappable even for a minute.
  const band=span?`<svg aria-hidden="true" class="slot-band" viewBox="0 0 1440 100" preserveAspectRatio="none">
    <rect x="${span.from}" width="${span.to-span.from}" height="100" class="slot-fill"/>
    <rect x="${span.from}" y="87" width="${span.to-span.from}" height="13" fill="currentColor"/>
    ${span.to-span.from<36?`<line x1="${span.from}" x2="${span.from}" y1="0" y2="100" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>`:''}
  </svg>`:''
  return `<button type="button" class="preview-link ${span?.state||''}" data-act="preview" data-id="${e(p.id)}"
    ${assignment?'data-assignment="'+e(assignment.id)+'"':''}
    title="${e(info)}" aria-label="Сведения о заливке ${e(info)}" aria-haspopup="dialog"${tabStop?'':' tabindex="-1"'}>
    ${band}<span class="slot-label">${assignment?`<b>№ ${e(p.pour_no)}</b>`:''}${times?`<span>${times}</span>`:''}${span?'':'·'}</span>
  </button>`
}
function pourDays(p,days,now){
  const spans=days.map(d=>pourSlice(p,d,now))
  // Every day opens the same preview. Keep just one tab stop per row.
  const focusDay=Math.max(0,spans.findIndex(Boolean))
  return spans.map((span,i)=>`<td class="preview-cell">${previewButton(p,span,i===focusDay)}</td>`).join('')
}
function equipmentDay(list,t,d,now){
  const segments=[]
  for(const a of list){
    const span=unitSlice(a,d,now)
    if(!span)continue
    const p=get('pours',a.pour_id)
    if(!p)continue
    const state=a.state==='active'?'hot':a.state==='reserved'?'booked':'past'
    segments.push(previewButton(p,{...span,state},true,a))
  }
  if(!segments.length)return t.status==='available'?'<td>·</td>':'<td class="out">—</td>'
  return `<td class="preview-cell">${segments.join('')}</td>`
}
function timeline(units,now){
  const today=day(now), days=Array.from({length:7},(_,i)=>plusDays(today,week*7+i))
  const head=days.map(d=>`<th class="${d===today?'today':''}">${dateText(d).slice(0,5)}</th>`).join('')
  const allPours=pourList()
  const dates=`<div class="actions">${btn('prev','← 7 дн.') }${btn('today','Сегодня')}${btn('next','7 дн. →')}</div>`
  return `<section class="panel" id="schedule">
    <div class="bar wrap-small"><h2>Все заливки · ${allPours.length}</h2>${dates}</div>
    <div class="legend"><span class="booked">План</span><span class="hot">Активна</span><span class="pause">Пауза</span><span class="past">Завершена</span><span class="out">Отменена</span></div>
    ${allPours.length?`<p class="muted spaced">Цвет показывает часы прогрева от 00:00 слева до 24:00 справа. Нажмите на ячейку для просмотра.</p>
      <div class="scroll"><table class="pour-days"><thead><tr><th>№</th>${head}</tr></thead>
      <tbody>${allPours.map(p=>`<tr><th scope="row">${btn('locate',p.pour_no,p.id,'date-link')}${taskMark(p,true)}</th>${pourDays(p,days,now)}</tr>`).join('')}</tbody></table></div>
      <p class="muted spaced">Номер слева открывает неделю начала прогрева, значок рядом — задания. Показаны и заливки без ТМО.</p>`:empty('Заливок пока нет')}
    </section>
    <section class="panel" id="equipment-schedule">
    <div class="bar wrap-small"><h2>Занятость ТМО</h2>${dates}</div>
    <div class="legend"><span class="booked">Резерв</span><span class="hot">В работе</span><span class="past">Освобождён</span><span class="out">Недоступен</span></div>
    <p class="muted spaced">Нажмите на номер заливки, чтобы посмотреть подробности.</p>
    <div class="scroll"><table><thead><tr><th>ТМО</th>${head}</tr></thead>
    <tbody>${sorted(units).map(t=>{
      const list=data.allocations.filter(a=>a.transformer_id===t.id)
        .sort((a,b)=>ms(a.started_at||a.reserved_from)-ms(b.started_at||b.reserved_from))
      return `<tr><th scope="row">${e(t.code)}</th>${days.map(d=>equipmentDay(list,t,d,now)).join('')}</tr>`
    }).join('')}</tbody></table></div>
    <p class="muted spaced">Каждая полоска показывает занятость за сутки по UTC+5. Если ТМО переходит на другую заливку в тот же день, её номер показан ниже.</p></section>`
}

function allocation(a){
  const button=a.state==='reserved'?btn('cancel','Отменить резерв',a.id):
    a.state==='active'?btn('withdraw','Вывести / заменить',a.id):del('allocations',a.id)
  return `<div class="line"><div class="bar wrap-small">
    <div><b>ТМО ${e(code(a))}</b> ${pill(a.state)}
    <p class="muted">Резерв ${fmt(a.reserved_from)} — ${fmt(a.reserved_to)}</p>
    ${a.started_at?`<p class="muted">Факт с ${fmt(a.started_at)}${a.released_at?' до '+fmt(a.released_at):''}</p>`:''}${note(a.release_reason)}</div>
    <div class="actions">${button}</div></div></div>`
}
function filterPanel(total){
  const count=[filters.section,filters.brigade,filters.kind].filter(Boolean).length
  const ordering=[['current','Сначала текущие'],['planned','Сначала планируемые'],['active','Сначала активные'],
    ['numUp','Номер ↑'],['numDown','Номер ↓'],['dateUp','Дата ↑'],['dateDown','Дата ↓']]
  const states=[['','Все заливки'],['current','Текущие'],['heating','Активные'],['planned','Планируемые'],
    ['paused','Приостановленные'],['finished','Завершённые'],['cancelled','Отменённые']]
  return `<div class="panel stack" id="pourFilters">
    <div class="grid">
      ${pick('Сортировка','order',ordering,filters.order)}
      ${pick('Статус','status',states,filters.status)}
    </div>
    <details id="moreFilters" ${extraFilters?'open':''}><summary>Фильтры${count?' · '+count:''} <span class="muted">Блок-секция, бригада, конструкция</span></summary>
      <div class="grid triple">
        ${pick('Блок-секция','section',[['','Все'],['none','Не указана'],...listOptions('sections')],filters.section)}
        ${pick('Бригада','brigade',[['','Все'],...listOptions('brigades')],filters.brigade)}
        ${pick('Конструкция','kind',[['','Все'],'pylon','column','slab','wall','other'],filters.kind)}
      </div>
    </details>
    <div class="bar"><span class="muted">Показано ${total} из ${data.pours.length}</span>${btn('reset-filters','Сбросить фильтры','','quiet')}</div>
  </div>`
}
function pourInfo(p){
  return `<p class="spaced">${e(ref('brigades',p.brigade))} · ${e(locationText(p))}${p.zone?' · оси '+e(p.zone):''}</p>
      <p class="muted">${p.volume==null?'Объём не указан':e(p.volume)+' м³'} · ХК ${p.cold_ends} шт. · Нужно ТМО ${p.required_tmo}</p>
      <div class="grid times spaced"><div><b>Бетонирование</b><p>${fmt(p.planned_pour)}${p.concrete_end?' — '+fmt(p.concrete_end):''}</p></div>
        <div><b>${p.heating_started_at?'Прогрев':'План прогрева'}</b>
         <p>${fmt(p.heating_started_at||p.planned_start)} — ${fmt(p.heating_ended_at||p.planned_release)}</p>
         ${p.heating_started_at?`<p class="muted">Начало по плану ${fmt(p.planned_start)}${!p.heating_ended_at?' · окончание плановое':''}</p>`:''}
        </div></div>
      ${note(p.notes)}`
}
function previewPour(p,a){
  const context=a?`<div class="slot-detail"><b>ТМО № ${e(code(a))} · ${labels[a.state]}</b>
    <p>${fmt(a.started_at||a.reserved_from)} — ${fmt(a.released_at||a.reserved_to)}${a.state==='active'?' (план)':''}</p></div>`:''

  show('Заливка № '+p.pour_no,`
    <div class="bar wrap-small"><h3>${e(labels[p.kind])}</h3>${pill(p.stage)}</div>
    ${context}
    ${pourInfo(p)}
    <p class="codes spaced">ТМО ${e(assigned(p))}</p>
    <div class="block actions end spaced">
      ${btn('close','Закрыть')}${btn('open','Открыть карточку',p.id,'primary')}
    </div>`)
}
function pours(){
  const items=displayPours(data.pours,filters)
  return heading('Заливки','pour','Заливка')+filterPanel(items.length)+(items.map(p=>{
    const list=data.allocations.filter(a=>a.pour_id===p.id).sort((a,b)=>textSort(code(a),code(b)))
    const past=list.filter(a=>!live(a))
    return `<article class="panel" id="pour-${p.id}">
      <div class="bar wrap-small"><h2>Заливка № ${e(p.pour_no)} · ${labels[p.kind]}</h2>${pill(p.stage)}</div>
      ${pourInfo(p)}
      ${taskMark(p)}
      ${openPour(p)&&(shortage(p)>0||p.required_tmo<1)?`<p class="alert spaced">${p.stage==='paused'?'Прогрев приостановлен. ':''}${!p.required_tmo?'Укажите потребность в ТМО.':`Назначено ТМО ${current(p).length} из ${p.required_tmo}. Не хватает ${shortage(p)}.`}</p>`:''}
      <div class="actions spaced grow">${stageButton(p,true)}${btn('pour','Изменить',p.id)}${del('pours',p.id)}</div>
      <div class="block bar spaced"><h3>ТМО ${e(assigned(p))}</h3>${openPour(p)?btn('allocate',p.stage==='paused'?'Назначить замену':'＋ Назначить ТМО',p.id,'primary'):''}</div>
      <div class="spaced">${list.filter(live).map(allocation).join('')}</div>
      ${past.length?`<details><summary>История назначений · ${past.length}</summary>${past.map(allocation).join('')}</details>`:''}
    </article>`
  }).join('')||empty(data.pours.length?'По выбранным условиям заливок нет.':'Добавьте первую заливку'))
}
function proposeNumber(){
  const numbers=data.pours.map(x=>x.pour_no).filter(v=>/^\d{1,9}$/.test(v)).map(Number)
  return String(Math.max(0,...numbers)+1)
}
function pourForm(p){
  const id=p?.id, start=p?site(p.planned_pour):defaultStart()
  const plan=p?site(p.planned_start):start, end=p?site(p.planned_release):after72(plan)
  const frozen=p&&(running(p)||p.stage==='finished')
  if(!data.brigades.length){show('Бригады',`<p>Сначала добавьте бригаду.</p>${btn('brigades','Добавить бригаду','','primary')}`);return}
  show(id?'Изменить заливку № '+p.pour_no:'Новая заливка',form('pour',id,`
    <div class="grid">
      ${field('Номер заливки','pour_no',p?.pour_no||proposeNumber(),'required maxlength="40"')}
      ${pick('Конструкция','kind',['pylon','column','slab','wall','other'],p?.kind)}
      ${pick('Бригада','brigade',listOptions('brigades'),p?.brigade,'required')}
      ${pick('Блок-секция','section_id',[['','Не указана'],...listOptions('sections'),...(allowed('sections')?[['add','＋ Добавить…']]:[])],p?.section_id)}
      ${field('Этаж','floor_label',p?.floor_label,'maxlength="40"')}
      ${field('Оси (необязательно)','zone',p?.zone,'maxlength="200"')}
    </div>
    <div hidden id="newSection">${field('Новая блок-секция','new_section','','maxlength="100"')}</div>
    <div class="grid triple">
      ${field('Объём, м³ (необязательно)','volume',p?.volume,'min="0.01" step="0.01" inputmode="decimal"','number')}
      ${field('ХК, шт.','cold_ends',p?.cold_ends,'required min="0" inputmode="numeric"','number')}
      ${field('Нужно ТМО','required_tmo',p?.required_tmo??1,'required min="1" inputmode="numeric"','number')}
    </div>
    <fieldset><legend>Бетонирование</legend><div class="grid times">
      ${pair('Начало бетонирования','planned_pour',start)}
      ${pair('Окончание (если известно)','concrete_end',p?.concrete_end?site(p.concrete_end):'',true)}
    </div></fieldset>
    <fieldset><legend>План прогрева</legend><div class="grid times">
      ${pair('Начало прогрева','planned_start',plan)}
      ${pair('Окончание прогрева','planned_release',end)}
    </div><div class="actions spaced">${btn('plus72','Окончание через 72 ч','','quiet')}
      ${!frozen?btn('after-concrete','Начало после бетонирования','','quiet'):''}</div>
      ${note('ТМО нужны с начала до окончания прогрева. Изменение времени прогрева сдвигает резервы.')}
    </fieldset>
    ${id&&!frozen?pick('Этап','stage',['planned','preparing','ready','cancelled'],p.stage):''}
    ${memo(p?.notes)}
  `,id?'Сохранить':'Создать заливку'))
  const f=$('contents').querySelector('form')
  f.dataset.sync=String(!frozen && (plan===start||plan===(p?.concrete_end&&site(p.concrete_end))))
  f.dataset.auto=String(!p || end===after72(plan))
}
function timeFields(f,key){
  return ['date','hour','minute'].map(part=>f.elements[key+'_'+part])
}
function timeValue(f,key){
  const [d,h,m]=timeFields(f,key).map(el=>el.value)
  return d&&h&&m?d+'T'+h+':'+m:''
}
function setTime(f,key,local){
  const parts=local.split(/[T:]/)
  timeFields(f,key).forEach((el,i)=>el.value=parts[i]??'')
}
function add72(f){
  const start=timeValue(f,f.dataset.form==='start'?'heating_started_at':'planned_start')
  if(start){setTime(f,'planned_release',after72(start));f.dataset.auto='true'}
}
function syncPlan(f){
  const start=timeValue(f,'concrete_end')||timeValue(f,'planned_pour')
  if(start){setTime(f,'planned_start',start);f.dataset.sync='true';if(f.dataset.auto==='true')add72(f)}
}
$('contents').addEventListener('input',ev=>{
  const f=ev.target.form
  if(!f) return
  const name=ev.target.name
  if(name==='phrase') f.querySelector('.submit button.danger').disabled=ev.target.value.trim()!=='ОЧИСТИТЬ'
  if(name==='section_id'){
    const add=ev.target.value==='add'
    $('newSection').hidden=!add
    f.elements.new_section.required=add
  }
  const key=ev.target.closest('[data-time]')?.dataset.time
  if(!key) return
  const [d,h,m]=timeFields(f,key)
  if(key==='concrete_end'){
    if(ev.target===d){
      if(!d.value)h.value=m.value=''
      else if(!h.value&&!m.value){h.value='09';m.value='00'}
    }else if(!ev.target.value)setTime(f,key,'')
    else{
      if(!d.value) d.value=f.elements.planned_pour_date.value
      if(ev.target===h&&!m.value) m.value='00'
    }
  }
  if(key==='planned_release') f.dataset.auto='false'
  if(key==='planned_start'||key==='heating_started_at'){
    f.dataset.sync='false'
    if(f.dataset.auto!=='false') add72(f)
  }
  if(['planned_pour','concrete_end'].includes(key)&&f.dataset.sync==='true') syncPlan(f)
})
function heatForm(p,finish){
  const now=site()
  if(!finish&&(shortage(p)||!p.required_tmo))throw Error('Для запуска необходимо назначить все требуемые ТМО.')
  // Keep the handoff time if a shift has explicitly set a non-standard duration.
  const release=site(p.planned_release)
  const keepEnd=release>now&&release!==after72(site(p.planned_start))
  const footer=finish?'Активные ТМО будут освобождены, оставшиеся резервы отменены.':'Резервы этой заливки перейдут в работу. Отметьте фактическое время. Это запись в журнале, без управления оборудованием.'
  show((finish?'Завершить':'Начать')+' прогрев',form(finish?'finish':'start',p.id,`
    <div><h3>${e(title(p))}</h3><p>ТМО ${e(assigned(p))} · ${e(ref('brigades',p.brigade))}</p></div>
    ${finish?pair('Фактическое окончание','heating_ended_at',now):pair('Фактическое начало','heating_started_at',now)+
       pair('Плановое окончание','planned_release',keepEnd?release:after72(now))+btn('plus72','Окончание через 72 ч','','quiet')}
    <p class="muted">${footer}</p>`,finish?'Завершить прогрев':'Подтвердить начало','','heat'))
  if(!finish)$('contents').querySelector('form').dataset.auto=String(!keepEnd)
}
async function allocationForm(p,old=null){
  // Re-read before offering a choice. The server verifies again when the operator confirms.
  const [pours,units,allocations]=await Promise.all(['pours','transformers','allocations'].map(all))
  const fresh=pours.find(x=>x.id===p.id)
  if(!fresh||!openPour(fresh)||fresh.stage!==p.stage||
     (old&&!allocations.some(a=>a.id===old.id&&a.state==='active'))){
    await load()
    throw Error('Назначения уже изменены. Проверьте обновлённую карточку.')
  }
  const now=Date.now(), start=startOf(fresh)
  const choices=freeUnits(fresh,units,allocations,now).map(t=>{
    const previous=allocations.filter(a=>a.transformer_id===t.id&&live(a)&&ms(a.reserved_to)>now&&ms(a.reserved_to)<=start)
      .sort((a,b)=>ms(b.reserved_to)-ms(a.reserved_to))[0]
    return [t.id,'ТМО № '+t.code+(previous?' · по плану свободен с '+fmt(previous.reserved_to):'')]
  })
  const interval=`<div><b>Заливка № ${e(fresh.pour_no)} · прогрев</b><p>${fmt(start,true)} — ${fmt(fresh.planned_release,true)}</p></div>`
  if(old){
    const removed=units.find(t=>t.id===old.transformer_id)
    show('Вывести ТМО № '+removed.code,form('withdraw',old.id,interval+
      pick('Причина вывода','reason',[['repair','Неисправность · в ремонт'],['offsite','Перевод на другой объект'],
        ['replace','Замена · оставить в эксплуатации'],['excess','Снижение потребности'],['other','Другая причина']],'replace')+
      field('Комментарий к причине','comment','','maxlength="230"')+
      pick('Свободный ТМО для замены','replacement',[['','Без замены сейчас'],...choices],'')+
      note('Без замены при нехватке ТМО заливка приостановится. После назначения недостающих ТМО или уменьшения потребности статус восстановится автоматически.'),
      'Подтвердить вывод','','heat'))
    return
  }
  if(!choices.length){
    show('Нет свободных ТМО',interval+note('На эти часы прогрева нет свободных ТМО. Проверьте занятость в сводке.'))
    return
  }
  show(fresh.stage==='paused'?'Назначить замену':'Назначить ТМО',form('allocate',fresh.id,
    interval+pick('Доступны на время прогрева','transformer_id',[['','Выберите ТМО'],...choices],'','required')+
    note(running(fresh)?'ТМО сразу перейдёт в работу. Время фактического подключения запишется отдельно.':'При начале прогрева все зарезервированные ТМО перейдут в работу.'),
    running(fresh)?'Назначить ТМО':'Зарезервировать'))
}
function undoStartForm(p){
  const end=p.pre_start_release&&ms(p.pre_start_release)>Math.max(ms(p.planned_start),ms(p.planned_pour))?p.pre_start_release:p.planned_release
  show('Отменить старт',form('undo-start',p.id,`<div><h3>${e(title(p))}</h3>
    <p class="spaced">Вернуть заливку в план и убрать отметку о фактическом старте?</p>
    <p class="spaced">ТМО ${e(assigned(p))} вернутся в резерв. Срок резерва — с ${fmt(p.planned_start,true)} до ${fmt(end,true)}.</p>
    <p class="muted spaced">Уже выведенные ТМО останутся в истории. Операция будет записана в журнал.</p></div>`,
    'Вернуть в план','','heat'))
}

function equipment(){
  const units=sorted(data.transformers)
  const archive=units.filter(t=>t.status==='retired')
  function card(t){
    const bookings=data.allocations.filter(a=>a.transformer_id===t.id&&live(a)).sort((a,b)=>ms(a.reserved_from)-ms(b.reserved_from))
    return `<article class="panel"><div class="bar"><h3>ТМО № ${e(t.code)}</h3>${pill(t.status)}</div>
      <p class="muted spaced">${labels[t.ownership]}</p>${note(t.notes)}
      ${bookings.map(a=>`<div class="line spaced">${pill(a.state)} ${e(title(get('pours',a.pour_id)))}
      <p class="muted">${fmt(a.reserved_from)} — ${fmt(a.reserved_to)}</p></div>`).join('')}
      <div class="actions spaced">${btn('transformer','Изменить',t.id)}${del('transformers',t.id)}</div></article>`
  }
  return heading('Трансформаторы','transformer','Добавить ТМО')+
    `<div class="grid cards">${units.filter(t=>t.status!=='retired').map(card).join('')||empty('Нет ТМО в парке')}</div>`+
    (archive.length?`<details class="panel spaced"><summary>Выведены из эксплуатации · ${archive.length}</summary><div class="grid cards">${archive.map(card).join('')}</div></details>`:'')
}
function transformerForm(t){
  if(role()==='senior'){
    if(!t)throw Error('Недостаточно прав')
    return show('Состояние ТМО № '+t.code,form('transformer',t.id,
      pick('Состояние','status',['available','repair','offsite','retired'],t.status)))
  }
  show(t?'Изменить ТМО № '+t.code:'Добавить ТМО',form('transformer',t?.id,
    field('Номер ТМО','code',t?.code,'required maxlength="50"')+
    pick('Принадлежность','ownership',['owned','rented'],t?.ownership)+
    pick('Состояние','status',['available','repair','offsite','retired'],t?.status)+memo(t?.notes)))
}
function tasks(){
  const target=get('pours',taskPour)
  if(taskPour!=='general'&&!target)taskPour=''
  const byNo=[...data.pours].sort((a,b)=>textSort(a.pour_no,b.pour_no))
  const visible=data.shift_tasks.filter(t=>!taskPour||(taskPour==='general'?!t.pour_id:t.pour_id===taskPour))
  const panel=`<section class="panel"><div class="filters">
    ${pick('Заливка','taskPour',[['','Все задания'],['general','Общие задания'],...byNo.map(p=>[p.id,'№ '+p.pour_no])],taskPour,'id="taskPour"')}
    ${target?btn('open','К заливке № '+target.pour_no,target.id):''}</div>
    <p class="muted spaced">Выполнено ${visible.filter(t=>t.done).length} из ${visible.length}</p></section>`
  const items=visible.slice().sort((a,b)=>Number(a.done)-Number(b.done)||ms(a.due_at)-ms(b.due_at))
  return heading('Задания','task','Задание')+panel+(items.map(t=>`<article class="panel">
    <div class="bar wrap-small"><h3>${e(t.title)}</h3><span class="${t.done?'green':ms(t.due_at)<Date.now()?'red':'muted'}">${t.done?'Выполнено · ':''}${fmt(t.due_at,true)}</span></div>
    <p class="muted spaced">${t.pour_id?e(title(get('pours',t.pour_id))):'Общее задание'}${t.auto_cold_ends?' · По карточке заливки':''}</p>${note(t.notes)}
    <div class="actions spaced">${btn(t.done?'undo':'done',t.done?'Вернуть в работу':'Выполнено',t.id,t.done?'':'primary')}
    ${btn('task','Изменить',t.id)}${del('shift_tasks',t.id)}</div></article>`).join('')||empty('Заданий пока нет'))
}
function taskForm(t){
  if(role()==='director'){
    if(t)throw Error('Доступно только создание общих заданий')
    return show('Новое общее задание',form('task','',
      note('Задание не привязано к заливке.')+
      field('Что сделать','title','','required maxlength="300"')+
      pair('Срок','due_at',defaultStart())+memo()))
  }
  if(t?.auto_cold_ends){
    show('Задание по заливке',form('task',t.id,`<div><h3>${e(t.title)}</h3><p>Срок — ${fmt(t.due_at,true)}</p>
      ${note('Количество и срок меняются в карточке заливки.')}</div>`+memo(t.notes)))
    return
  }
  const selected=t?t.pour_id:taskPour
  const plans=pourList().filter(p=>openPour(p)||p.id===selected)
  show(t?'Изменить задание':'Новое задание',form('task',t?.id,
    pick('Заливка','pour_id',[['','Общее задание'],...plans.map(p=>[p.id,title(p)])],selected)+
    field('Что сделать','title',t?.title,'required maxlength="300"')+
    pair('Срок','due_at',t?site(t.due_at):defaultStart())+memo(t?.notes)))
}
function handover(){
  const records=data.shift_log.slice().sort((a,b)=>ms(b.created_at)-ms(a.created_at))
  return heading('Передача смены','log','Запись')+(records.map(o=>`<article class="panel"><div class="bar">
    <h3>${e(o.author_name)}</h3><span class="muted">${fmt(o.created_at,true)}</span></div>
    <p class="pre spaced">${e(o.message)}</p>
    <div class="actions spaced">${btn('log','Изменить',o.id)}${del('shift_log',o.id)}</div></article>`).join('')||empty('Нет записей о передаче смены'))
}
function lists(){
  function catalog(table,heading,fieldName){
    return `<section class="panel"><div class="bar"><h2>${heading}</h2>${btn(table,'＋ Добавить','','primary')}</div>
      <div class="list">${sorted(data[table]).map(x=>{
        const count=data.pours.filter(p=>p[fieldName]===x.id).length
        return `<div class="line bar wrap-small"><div><b>${e(x.name)}</b><p class="muted">Заливок · ${count}</p></div>
          <div class="actions">${btn(table,'Изменить',x.id)}${del(table,x.id)}</div></div>`
      }).join('')||empty('Список пока пуст')}</div></section>`
  }
  return `<div class="grid cards">${catalog('brigades','Бригады','brigade')}${catalog('sections','Блок-секции','section_id')}</div>
   ${member.is_admin?`<section class="panel"><div class="bar wrap-small"><div><h2>Пользователи и права</h2><p class="muted">Управление логинами, ролями и доступом.</p></div>
    <div class="actions">${btn('users','Список пользователей')}${btn('account','＋ Создать логин','','primary')}</div></div></section>
    <section class="panel danger-zone"><div class="bar wrap-small">
      <div><h2>Очистка базы</h2><p class="muted">Заливки, назначения, задания и оба журнала. Справочники и доступы сохранятся.</p></div>
      ${btn('clear','Очистить базу','','danger')}</div></section>`:''}`
}
function clearForm(){
  if(!member.is_admin)throw Error('Только для администратора')
  clearTicket=null
  show('Очистка базы · шаг 1 из 2',form('clear-preview','',`
    <p class="alert">Будут удалены все заливки, назначения ТМО, задания, записи при передаче смены и журнал операций. Отменить очистку нельзя.</p>
    <p>Учётные записи и права, трансформаторы, бригады и блок-секции сохранятся.</p>
    <p>Перейти ко второму подтверждению?</p>`,'Да, продолжить','','danger'))
}
function confirmClear(ticket){
  clearTicket=ticket.token
  show('Очистка базы · шаг 2 из 2',form('clear-confirm','',`
    <p class="alert">Окончательное удаление данных для всех участников.</p>
    <div>Заливки — ${ticket.pours}, из них в работе или на паузе — ${ticket.running}<br>
    Назначения ТМО — ${ticket.allocations}<br>Задания — ${ticket.tasks}<br>
    Передача смены — ${ticket.handover}<br>Журнал операций — ${ticket.history}</div>
    ${field('Для подтверждения введите ОЧИСТИТЬ','phrase','','required autocomplete="off" spellcheck="false"')}
    <p class="muted">Подтверждение действует 2 минуты. Если за это время изменятся записи, очистка отменится.</p>`,
    'Удалить безвозвратно','','danger'))
  $('contents').querySelector('.submit button.danger').disabled=true
}
function catalogForm(table,item){
  const brigade=table==='brigades'
  show(brigade?'Бригада':'Блок-секция',form(table,item?.id,
    field(brigade?'Имя бригадира или название':'Номер или название','name',item?.name,'required maxlength="100"')+
    (item?note('Новое название появится во всех связанных заливках.'):'')))
}
const roleOptions=()=>Object.entries(roleNames).filter(([k])=>k!=='admin')
async function usersForm(){
  const response=await admin({action:'list'})
  userList=response.users||[]
  show('Пользователи и права',`<div class="stack">${btn('account','＋ Создать логин','','primary')}${userList.map(u=>`
    <div class="line"><div class="bar"><b>${e(u.name)}</b><span class="pill">${e(roleNames[u.role]||u.role)}</span></div>
    <p class="muted">${e(u.login)}</p>${u.is_admin?note('Защищённая учётная запись'):`<div class="actions spaced">${btn('user-edit','Имя и роль',u.id)}${btn('user-credentials','Логин и пароль',u.id)}${btn('user-revoke','Отозвать доступ',u.id,'danger')}</div>`}</div>`).join('')}</div>`)
}
function accountEdit(a,id){
  const u=userList.find(x=>x.id===id&&!x.is_admin)
  if(!u)throw Error('Пользователь не найден')
  if(a==='user-edit')return show('Имя и права',form(a,id,field('Имя','name',u.name,'required maxlength="100"')+pick('Группа','role',roleOptions(),u.role)))
  if(a==='user-credentials')return show('Изменение данных входа',form(a,id,
    (u.internal?field('Новый логин (необязательно)','login',u.login,'minlength="3" maxlength="15" autocomplete="off" autocapitalize="off"'):'')+
    field('Новый пароль (необязательно)','password','','minlength="8" maxlength="72" autocomplete="new-password"','password')+
    field('Повторите пароль','repeat','','autocomplete="new-password"','password')+
    note('Пароль не меняется, если оставить поле пустым. Старый логин после переименования не действует.')))
  return show('Отозвать доступ',form(a,id,note('Доступ пользователя '+u.name+' будет удалён. История его действий сохранится. Сам логин останется в Supabase Auth и не сможет войти в планировщик.'),'Отозвать','','danger'))
}
function accountForm(){
  show('Новый пользователь',form('account','',
    field('Имя в журнале','name','','required maxlength="100" autocomplete="off"')+
    pick('Группа прав','role',roleOptions(),'senior')+
    field('Логин','login','','required minlength="3" maxlength="15" autocomplete="off" autocapitalize="off" spellcheck="false"')+
    note('От 3 до 15 букв или цифр. Можно использовать кириллицу, дефис и подчёркивание.')+
    field('Пароль','password','','required autocomplete="new-password" minlength="8" maxlength="72"','password')+
    field('Повторите пароль','repeat','','required autocomplete="new-password"','password')+
    note('Доступ определяется выбранной группой. Администратор остаётся единственным.'),'Создать логин'))
}
function audit(){
  const {from,to,rows,limit}=history
  return `<section class="panel stack"><div class="bar"><h2>Журнал операций</h2><span class="muted">Записей · ${rows.length}</span></div>
    <form data-form="history" class="filters">
      ${field('С даты','from',from,'required','date')}${field('По дату включительно','to',to,'required','date')}
      <button class="primary">Показать</button></form>
    <div class="muted">${dateText(from)} — ${dateText(to)} · UTC+5</div>
    ${rows.length?`<div class="actions grow">${btn('download','Скачать TXT')}${member.is_admin?btn('mail','Отправить на почту','','primary'):''}</div>`:''}
    <div>${rows.slice(0,limit).map(o=>`<article class="line"><div class="bar wrap-small"><b>${e(o.item)}</b>${pill(o.action)}</div>
      <p class="muted spaced">${fmt(o.occurred_at,true)} · ${e(o.actor_name)}</p>
      <details class="spaced"><summary>Подробности</summary><p class="pre">${e(changes(o))}</p></details></article>`).join('')||empty('За выбранный период операций нет.')}</div>
    ${rows.length>limit?btn('more','Показать ещё'):''}</section>`
}
function download(){
  const {rows,from,to}=history
  const blob=new Blob(['\ufeff',report(rows,from,to).replace(/\n/g,'\r\n')],{type:'text/plain;charset=utf-8'})
  const url=URL.createObjectURL(blob)
  const link=document.createElement('a')
  link.download=`journal_${from}_${to}.txt`
  link.href=url
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),10000)
}

function removeForm(table,id){
  const row=get(table,id)
  let caption,reason='',warning=''
  switch(table){
    case 'pours':
      caption='заливку № '+row.pour_no
      if(running(row)||current(row).some(a=>a.state==='active')) reason='Сначала завершите прогрев или отмените старт.'
      warning='Назначения ТМО этой заливки удалятся. Связанные задания станут общими.'
      break
    case 'transformers':
      caption='ТМО № '+row.code
      if(data.allocations.some(a=>a.transformer_id===id&&live(a)))reason='Сначала освободите ТМО или отмените резерв.'
      break
    case 'shift_tasks':caption='задание «'+row.title+'»';break
    case 'shift_log':caption='запись смены от '+fmt(row.created_at,true);break
    case 'allocations':caption='запись о назначении ТМО № '+code(row);break
    case 'brigades': case 'sections':
      caption='«'+row.name+'»'
      if(data.pours.some(p=>p[table==='brigades'?'brigade':'section_id']===row.id))
        reason='Запись используется в заливках. Измените выбор в связанных карточках или переименуйте запись.'
      break
    default:return
  }
  if(reason){show('Удаление недоступно',`<p>${reason}</p>`);return}
  show('Подтвердите удаление',form('delete',id,
    `<input type="hidden" name="table" value="${table}"><p>Удалить ${e(caption)}?</p>${note(warning)}<p class="muted">Сведения останутся в журнале операций.</p>`,
    'Удалить','','danger'))
}
async function click(a,id,assignment){
  if(!allowed(a,id))throw Error('Недостаточно прав')
  if(a.startsWith('delete-')) return removeForm(a.slice(7),id)
  const p=get('pours',id)
  switch(a){
    case 'close':return close()
    case 'recovery-again':return recoveryForm(recovery?.email)
    case 'password-change':return changePasswordForm()
    case 'prev':week--;return render()
    case 'next':week++;return render()
    case 'today':week=0;return render()
    case 'locate':
      week=Math.floor((ms(iso(day(startOf(p))+'T00:00'))-ms(iso(day()+'T00:00')))/(7*86400000))
      focusId='schedule';return render()
    case 'reset-filters':filters=defaultFilters();extraFilters=false;return render()
    case 'preview':return previewPour(p,assignment?get('allocations',assignment):null)
    case 'open':
      if($('modal').open)close()
      if(!displayPours([p],filters).length)filters=defaultFilters()
      tab='pours';focusId='pour-'+p.id;return render()
    case 'pour-tasks':taskPour=p.id;tab='tasks';render();window.scrollTo(0,0);return
    case 'withdraw':{
      const item=get('allocations',id)
      return allocationForm(get('pours',item.pour_id),item)
    }
    case 'undo-start':return undoStartForm(p)
    case 'clear':return clearForm()
    case 'pour':return pourForm(p)
    case 'start':case 'finish':return heatForm(p,a==='finish')
    case 'allocate':return allocationForm(p)
    case 'plus72':return add72($('contents').querySelector('form'))
    case 'after-concrete':return syncPlan($('contents').querySelector('form'))
    case 'transformer':return transformerForm(get('transformers',id))
    case 'task':return taskForm(get('shift_tasks',id))
    case 'log':return show(id?'Изменить запись':'Передача смены',form('log',id,memo(get('shift_log',id)?.message,'message','Сообщение для следующей смены')))
    case 'brigades':case 'sections':return catalogForm(a,get(a,id))
    case 'account':return accountForm()
    case 'users':return usersForm()
    case 'user-edit':case 'user-credentials':case 'user-revoke':return accountEdit(a,id)
    case 'download':return download()
    case 'more':history.limit+=40;return render()
    case 'mail':return show('Отправка журнала',form('mail','',
      `<p>Текстовый отчёт за ${dateText(history.from)} — ${dateText(history.to)} будет отправлен на подтверждённую почту администратора.</p>
       <p class="muted">Отправка через Resend на ${e(session.user?.email)}.</p>`,'Отправить'))
    case 'done':case 'undo':
      await write('shift_tasks',id,{done:a==='done'},'&done=eq.'+(a==='undo'))
      return changed()
    case 'cancel':{
      const item=get('allocations',id)
      if(!confirm(`Отменить резерв ТМО № ${code(item)}?`))return
      await write('allocations',id,{state:'cancelled'},'&state=eq.reserved')
      focusId='pour-'+item.pour_id
      return changed()
    }
  }
}
$('view').addEventListener('change',ev=>{
  if(busy)return
  const el=ev.target
  if(el.id==='taskPour'){taskPour=el.value;render();return}
  if(el.closest('#pourFilters')){
    filters[el.name]=el.value
    extraFilters=$('moreFilters').open
    render()
    $('pourFilters').querySelector('[name="'+el.name+'"]')?.focus({preventScroll:true})
  }
})
document.addEventListener('click',ev=>{
  const b=ev.target.closest('button')
  if(!b||busy)return
  if(b.hasAttribute('data-password-toggle')){togglePassword(b);return}
  const {tab:selected,act,id}=b.dataset
  if(selected)run(async()=>{
    if(selected==='history')await readHistory(history.from,history.to)
    tab=selected;render();window.scrollTo(0,0)
  })
  if(act){
    if(['prev','today','next'].includes(act))focusId=b.closest('section')?.id||''
    run(()=>click(act,id,b.dataset.assignment))
  }
})
function timestamp(f,key,optional=false){
  const local=timeValue(f,key)
  if(local)return iso(local)
  if(optional&&timeFields(f,key).every(el=>!el.value))return null
  throw Error('Укажите дату, часы и минуты.')
}
function required(s){
  if(!s?.trim())throw Error('Заполните обязательные поля.')
  return s.trim()
}
async function submit(f){
  const d=Object.fromEntries(new FormData(f)),{id,form:type}=f.dataset
  const p=get('pours',id)
  const when=key=>timestamp(f,key)
  const action=({delete:'delete-'+d.table,'clear-preview':'clear','clear-confirm':'clear'})[type]||type
  if(!['recovery-send','recovery-verify','recovery-update','history'].includes(type)&&!allowed(action,id))
    throw Error('Недостаточно прав')
  switch(type){
    case 'recovery-send':{
      const email=recoveryEmail(d.email)
      await request('/auth/v1/recover','POST',{email})
      recovery={email}
      return codeForm()
    }
    case 'recovery-verify':{
      if(!recovery?.email)throw Error('Сначала запросите код.')
      const verified=await request('/auth/v1/verify','POST',{email:recovery.email,token:recoveryCode(d.code),type:'recovery'})
      if(!verified?.access_token||!verified?.user?.id)throw Error('Сервер не подтвердил код.')
      recovery.access=verified.access_token
      return show('Новый пароль',form('recovery-update','',newPasswordFields(),'Сохранить пароль'))
    }
    case 'recovery-update':{
      if(!recovery?.access)throw Error('Сначала подтвердите код.')
      const password=checkNewPassword(d.password,d.repeat)
      await request('/auth/v1/user','PUT',{password},recovery.access)
      close()
      $('loginForm').reset()
      hidePasswords($('loginForm'))
      return tell('Пароль изменён. Войдите с новым паролем.')
    }
    case 'password-change':{
      if(!member||!session?.user?.email)throw Error('Войдите заново.')
      const password=checkNewPassword(d.password,d.repeat)
      if(password===d.current)throw Error('Новый пароль должен отличаться от прежнего.')
      const fresh=await request('/auth/v1/token?grant_type=password','POST',{email:session.user.email,password:d.current})
      if(!fresh?.access_token||fresh.user?.id!==member.user_id){
        await localLogout(fresh?.access_token)
        throw Error('Не удалось подтвердить текущую учётную запись.')
      }
      try{await request('/auth/v1/user','PUT',{password},fresh.access_token)}
      finally{await localLogout(fresh.access_token)}
      const previous=session?.access_token
      leave()
      await localLogout(previous)
      $('loginForm').reset()
      hidePasswords($('loginForm'))
      return tell('Пароль изменён. Войдите с новым паролем.')
    }
    case 'clear-preview':
      if(!member.is_admin)throw Error('Недостаточно прав')
      return confirmClear(await rpc('request_planner_clear'))
    case 'clear-confirm':{
      if(!member.is_admin||!clearTicket||d.phrase.trim()!=='ОЧИСТИТЬ')throw Error('Введите слово ОЧИСТИТЬ')
      const result=await rpc('confirm_planner_clear',{p_token:clearTicket,p_text:d.phrase.trim()})
      if(!result?.cleared)throw Error('Очистка не подтверждена сервером.')
      taskPour='';filters=defaultFilters();extraFilters=false;week=0;tab='overview'
      history={from:plusDays(day(),-6),to:day(),rows:[],limit:40}
      for(const name of ['pours','shift_tasks','allocations','shift_log'])data[name]=[]
      render()
      return changed('База очищена. Справочники и доступы сохранены.')
    }
    case 'history':
      await readHistory(d.from,d.to)
      return render()
    case 'mail':{
      const result=await admin({action:'mail',from:history.from,to:history.to})
      close();tell(result.message);return
    }
    case 'account':{
      if(!allowed('account'))throw Error('Недостаточно прав')
      checkNewPassword(d.password,d.repeat)
      alias(d.login)
      const result=await admin({action:'create',login:d.login,name:required(d.name),password:d.password,role:d.role})
      await usersForm();tell(result.message);return
    }
    case 'user-edit':case 'user-credentials':case 'user-revoke':{
      if(!allowed(type,id))throw Error('Недостаточно прав')
      let payload={action:'revoke',id}
      if(type==='user-edit')payload={action:'edit',id,name:required(d.name),role:d.role}
      if(type==='user-credentials'){
        const u=userList.find(x=>x.id===id)
        const login=d.login?.trim()||''
        if(d.password||d.repeat)checkNewPassword(d.password,d.repeat)
        payload={action:'credentials',id,password:d.password||undefined,login:login&&login!==u?.login?login:undefined}
      }
      const result=await admin(payload)
      await usersForm();tell(result.message);return
    }
    case 'delete':
      if(!tables.includes(d.table))throw Error('Неверный тип записи')
      await write(d.table,id,null)
      return changed('Запись удалена')
    case 'brigades':case 'sections':
      await write(type,id,{name:required(d.name)})
      break
    case 'transformer':
      await write('transformers',id,role()==='senior'?{status:d.status}:{code:required(d.code),status:d.status,ownership:d.ownership,notes:d.notes.trim()})
      break
    case 'log':
      await write('shift_log',id,{message:required(d.message)})
      break
    case 'task':{
      if(role()==='director'&&(id||d.pour_id))throw Error('Доступно только создание общих заданий')
      const payload=get('shift_tasks',id)?.auto_cold_ends?{notes:d.notes.trim()}:
        {title:required(d.title),notes:d.notes.trim(),due_at:when('due_at'),pour_id:d.pour_id||null}
      await write('shift_tasks',id,payload)
      if(!get('shift_tasks',id)?.auto_cold_ends&&taskPour)taskPour=d.pour_id||'general'
      break
    }
    case 'allocate':{
      const assigned=await write('allocations','',{pour_id:id,transformer_id:d.transformer_id})
      focusId='pour-'+id
      return changed(assigned.state==='active'?'ТМО в работе':'ТМО зарезервирован на время прогрева')
    }
    case 'withdraw':{
      const item=get('allocations',id)
      const captions={repair:'Неисправность',offsite:'Другой объект',replace:'Замена',excess:'Снижение потребности',other:'Другое'}
      if(d.reason==='other'&&!d.comment.trim())throw Error('Укажите причину в комментарии.')
      const reason=[captions[d.reason],d.comment.trim()].filter(Boolean).join(' · ')
      const status=['repair','offsite'].includes(d.reason)?d.reason:'available'
      const stage=await rpc('withdraw_transformer',{p_assignment:id,p_reason:reason,p_status:status,p_replacement:d.replacement||null})
      focusId='pour-'+item.pour_id
      return changed(stage==='paused'?'Заливка приостановлена. Не хватает ТМО.':d.replacement?'ТМО заменён':'ТМО выведен из заливки')
    }
    case 'undo-start':{
      await write('pours',id,{stage:'planned',heating_started_at:null},'&stage=eq.'+p.stage)
      focusId='pour-'+id
      return changed('Старт отменён. Заливка возвращена в план.')
    }
    case 'start':{
      if(!p.required_tmo||shortage(p))throw Error('Нельзя начать прогрев. Недостаточно ТМО.')
      const heating_started_at=when('heating_started_at'),planned_release=when('planned_release')
      if(ms(heating_started_at)>Date.now()+60000)throw Error('Для фактического запуска выберите текущее или прошедшее время.')
      if(heating_started_at>=planned_release)throw Error('Окончание должно быть позже начала прогрева.')
      if(ms(planned_release)<=ms(p.planned_pour))throw Error('Плановое окончание раньше начала бетонирования. Сначала уточните даты заливки.')
      await write('pours',id,{stage:'heating',heating_started_at,planned_release},'&stage=eq.'+p.stage)
      focusId='pour-'+id
      return changed('Начало прогрева записано')
    }
    case 'finish':{
      const heating_ended_at=when('heating_ended_at')
      if(ms(heating_ended_at)<ms(p.heating_started_at))throw Error('Окончание раньше начала прогрева.')
      await write('pours',id,{stage:'finished',heating_ended_at},'&stage=eq.'+p.stage)
      return changed('Прогрев завершён, ТМО освобождены')
    }
    case 'pour':{
      const planned_pour=when('planned_pour'), concrete_end=timestamp(f,'concrete_end',true)
      const planned_start=when('planned_start'), planned_release=when('planned_release')
      if(concrete_end&&concrete_end<planned_pour)throw Error('Окончание бетонирования раньше его начала.')
      if(planned_start<planned_pour)throw Error('Проверьте начало прогрева. Оно раньше начала бетонирования.')
      if(planned_release<=planned_start||p?.heating_started_at&&ms(planned_release)<=ms(p.heating_started_at))
        throw Error('Окончание прогрева должно быть позже его начала.')
      const pour_no=required(d.pour_no)
      if(data.pours.some(x=>x.id!==id&&x.pour_no.toLowerCase()===pour_no.toLowerCase()))throw Error('Такой номер заливки уже есть.')
      let section_id=d.section_id||null
      if(section_id==='add'){
        const name=required(d.new_section)
        const found=data.sections.find(s=>s.name.toLowerCase()===name.toLowerCase())
        const section=found||await write('sections','',{name})
        if(!found)data.sections.push(section)
        section_id=section.id
        const picker=f.elements.section_id
        if(!found)picker.add(new Option(name,section_id))
        picker.value=section_id;$('newSection').hidden=true
      }
      const payload={pour_no,planned_pour,concrete_end,planned_start,planned_release,brigade:Number(d.brigade),
        kind:d.kind,section_id,floor_label:d.floor_label.trim(),zone:d.zone.trim(),volume:d.volume.trim()===''?null:Number(d.volume),
        cold_ends:Number(d.cold_ends),required_tmo:Number(d.required_tmo),notes:d.notes.trim()}
      if(d.stage)payload.stage=d.stage
      const row=await write('pours',id,payload,p?'&stage=eq.'+p.stage:'')
      if(!displayPours([row],filters).length)filters=defaultFilters()
      tab='pours';focusId='pour-'+row.id
      break
    }
    default:throw Error('Неизвестная операция')
  }
  return changed()
}
document.addEventListener('submit',ev=>{
  const f=ev.target
  if(f.dataset.form){ev.preventDefault();run(()=>submit(f))}
})
window.addEventListener('storage',event=>{
  if(event.key!==SESSION_KEY||!session)return
  const next=parseSession(event.newValue)
  if(!next||next.user.id!==session.user?.id){
    // Do not continue using a previous account after logout or account switch.
    session=null;member=null
    window.location.reload()
  }else if(!refreshing)session=next
})
window.addEventListener('online',()=>{if(session&&!member)run(resume)})
run(async()=>{if(restoreSession())await resume()})
if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{})
