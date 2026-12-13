import {ms,site,day,iso,plusDays,after72,dateText,fmt,textSort,live,openPour,byDay,
        labels,changes,report,historyRows,alias} from './planner.js'

const host='https://xklmotmtbdsfvgrazpho.supabase.co'
const key='sb_publishable_EJ7ruOA20py1kdVSCt_fOg_astIRq7_'
const $=id=>document.getElementById(id)
const e=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const tabs={overview:'Сводка',pours:'Заливки',equipment:'ТМО',tasks:'Задания',handover:'Смена',lists:'Справочники',history:'Журнал'}
const tables=['transformers','pours','allocations','shift_tasks','shift_log','brigades','sections']
const data={}
let session=null, member=null, refreshing=null, busy=false, tab='overview', toast, week=0, focusId=''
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
  if(err.code==='23P01'||/allocation_one_active/.test(msg)) return 'Этот ТМО уже занят. Проверьте сроки на других заливках. Изменения не сохранены.'
  if(/allocation_one_per_pour/.test(msg)) return 'Этот ТМО уже назначен на заливку.'
  if(err.code==='23505') return 'Такой номер или название уже есть в списке.'
  if(err.code==='23503') return 'Запись используется. Сначала измените связанные карточки.'
  if(err.code==='23514') return 'Проверьте введённые значения и порядок дат.'
  if(/Invalid login credentials/.test(msg)) return 'Проверьте логин или почту и пароль.'
  if(/invalid refresh|refresh token|JWT expired/i.test(msg)) return 'Сессия истекла. Войдите заново.'
  if(err instanceof TypeError && /fetch|network/i.test(msg)) return 'Нет связи с сервером. Перед повтором обновите данные.'
  return msg
}
function saveSession(value){
  session=value
  if(value) sessionStorage.setItem('ch_session',JSON.stringify(value))
  else sessionStorage.removeItem('ch_session')
}
async function request(path,method='GET',body,bearer){
  const headers={apikey:key,'Content-Type':'application/json'}
  if(bearer) headers.Authorization='Bearer '+bearer
  if(path.startsWith('/rest/')&&method!=='GET') headers.Prefer='return=representation'
  const response=await fetch(host+path,{method,headers,cache:'no-store',body:body===undefined?undefined:JSON.stringify(body)})
  const out=await response.json().catch(()=>null)
  if(!response.ok) throw Object.assign(new Error(out?.message||out?.msg||out?.error_description||('Ошибка сервера '+response.status)),{code:out?.code})
  return out
}
async function token(){
  if(!session) throw Error('Войдите в планировщик')
  if(session.expires_at*1000<Date.now()+60000){
    if(!refreshing) refreshing=request('/auth/v1/token?grant_type=refresh_token','POST',{refresh_token:session.refresh_token})
      .then(saveSession).finally(()=>{refreshing=null})
    await refreshing
  }
  return session.access_token
}
async function api(path,method,body){return request('/rest/v1/'+path,method,body,await token())}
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
  const profile=await api('planner_members?select=display_name,user_id,is_admin')
  if(!profile.length){leave();throw Error('Для этой учётной записи доступ не выдан. Обратитесь к администратору.')}
  const rows=await Promise.all(tables.map(all))
  if(tab==='history') await readHistory(history.from,history.to)
  member=profile[0]
  tables.forEach((name,i)=>data[name]=rows[i])
  $('login').hidden=true
  $('app').hidden=$('refresh').hidden=$('logout').hidden=false
  $('who').textContent=member.display_name+(member.is_admin?' · Администратор':'')
  $('updated').textContent='Обновлено в '+site().slice(11)+' · UTC+5'
  render()
}
function leave(){
  saveSession(null)
  member=null
  tab='overview'
  week=0
  history={from:plusDays(day(),-6),to:day(),rows:[],limit:40}
  tables.forEach(t=>data[t]=[])
  $('login').hidden=false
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
    const login=values.get('login').trim()
    const email=login.includes('@')?login:alias(login)
    saveSession(await request('/auth/v1/token?grant_type=password','POST',{email,password:values.get('password')}))
    form.reset()
    try{await load()}catch(err){leave();throw err}
  })
}
$('logout').onclick=()=>run(async()=>{
  const token=session?.access_token
  leave()
  try{await request('/auth/v1/logout?scope=local','POST',{},token)}catch{}
})
$('refresh').onclick=()=>run(async()=>{await load();tell('Данные обновлены')})

const btn=(a,label,id='',cls='')=>`<button type="button" class="${cls}" data-act="${a}" data-id="${e(id)}">${e(label)}</button>`
const del=(table,id)=>btn('delete-'+table,'Удалить',id,'danger')
const pill=(state)=>`<span class="pill ${['heating','active'].includes(state)?'hot':['finished','available','released'].includes(state)?'ok':['retired','cancelled','offsite'].includes(state)?'gray':''}">${e(labels[state])}</span>`
const note=s=>s?`<p class="muted spaced pre">${e(s)}</p>`:''
const empty=t=>`<p class="empty">${e(t)}</p>`
const heading=(name,action,label)=>`<div class="sectionHead bar"><h2>${name}</h2>${action?btn(action,'＋ '+label,'','primary'):''}</div>`
const options=(pairs,v)=>pairs.map(([value,text])=>`<option value="${e(value)}" ${String(value)===String(v)?'selected':''}>${e(text)}</option>`).join('')
const pick=(label,name,items,v,attr='')=>`<label>${label}<select name="${name}" ${attr}>${options(items.map(x=>typeof x==='string'?[x,labels[x]]:x),v)}</select></label>`
const field=(label,name,v='',attrs='',type='text')=>`<label>${label}<input type="${type}" name="${name}" value="${e(v)}" ${attrs}></label>`
const memo=(v='',name='notes',title='Примечание')=>`<label>${title}<textarea name="${name}" ${name==='message'?'required maxlength="4000"':''}>${e(v)}</textarea></label>`
const pair=(title,key,local='',optional=false)=>{
  const [date='',time='']=local.split('T')
  return `<div class="datefield" data-time="${key}"><div class="datelabel">${title}</div><div class="datepair">
   ${field('Дата',key+'_date',date,`aria-label="${title}, дата" ${optional?'':'required'}`,'date')}
   ${field('Время',key+'_time',time,`aria-label="${title}, время" ${optional?'':'required'}`,'time')}</div></div>`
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
  $('modal').close()
  $('contents').replaceChildren()
}
$('close').onclick=()=>{if(!busy)close()}
$('modal').oncancel=ev=>{if(busy)ev.preventDefault()}
$('modal').onclose=()=>$('contents').replaceChildren()
function form(type,id,body,save='Сохранить',remove='',style='primary'){
  return `<form data-form="${type}" data-id="${e(id)}">${body}
   <div class="submit block">${remove}${btn('close','Отмена')}<button class="${style}">${save}</button></div></form>`
}
function render(){
  if(!member) return
  $('nav').innerHTML=Object.entries(tabs).map(([v,t])=>`<button data-tab="${v}" ${tab===v?'aria-current="page"':''}>${t}</button>`).join('')
  $('view').innerHTML=({overview,pours,equipment,tasks,handover,lists,history:audit}[tab])()
  if(focusId){$(focusId)?.scrollIntoView({block:'center'});focusId=''}
}
function stageButton(p){
  if(!openPour(p)) return ''
  return p.stage==='heating'?btn('finish','Завершить прогрев',p.id):btn('start','Начать прогрев',p.id,'heat')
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
  ${p.heating_started_at?'Прогрев с ':'План прогрева '}${fmt(p.heating_started_at||p.planned_start)} — ${fmt(p.heating_ended_at||p.planned_release)}</div>`
}
function overview(){
  const units=data.transformers.filter(t=>t.status!=='retired')
  const now=Date.now(), active=data.allocations.filter(a=>a.state==='active')
  const hot=new Set(active.map(a=>a.transformer_id))
  const reserved=new Set(data.allocations.filter(a=>a.state==='reserved'&&ms(a.reserved_from)<=now&&ms(a.reserved_to)>now&&!hot.has(a.transformer_id)).map(a=>a.transformer_id))
  const unavailable=units.filter(t=>t.status!=='available').length
  const free=units.length-unavailable-hot.size-reserved.size
  const plans=pourList().filter(openPour)
  const alerts=plans.filter(p=>current(p).length<p.required_tmo)
    .map(p=>`Заливка № ${p.pour_no} · не назначено ТМО — ${p.required_tmo-current(p).length}`)
  for(const a of active) if(ms(a.reserved_to)<=now) alerts.push(`ТМО № ${code(a)} · плановый срок истёк, не освобождён`)
  const metrics=[['Свободно сейчас',free,'green'],['В работе',hot.size,'red'],['В резерве сейчас',reserved.size,'blue'],['Недоступно',unavailable,'']]
  return `<div class="bar sectionHead"><h2>Парк ТМО · ${units.length}</h2>${btn('pour','＋ Заливка','','primary')}</div>
    <div class="stats panel">${metrics.map(([k,n,c])=>`<div><div class="muted">${k}</div><div class="value ${c}">${n}</div></div>`).join('')}</div>
    ${alerts.length?`<div class="panel alert">${alerts.map(e).join('<br>')}</div>`:''}
    <section class="panel"><div class="bar"><h2>План заливок</h2><span class="muted">${plans.length} в списке</span></div>
    <div class="list">${plans.map(summary).join('')||empty('Нет открытых заливок')}</div></section>${timeline(units,now)}`
}
function timeline(units,now){
  const today=day(now), days=Array.from({length:7},(_,i)=>plusDays(today,week*7+i))
  return `<section class="panel">
    <div class="bar wrap-small"><h2>Занятость ТМО</h2>
      <div class="actions">${btn('prev','← 7 дн.')}${btn('today','Сегодня')}${btn('next','7 дн. →')}</div></div>
    <div class="legend"><span class="booked">Резерв</span><span class="hot">В работе</span><span class="past">Освобождён</span><span class="out">Недоступен</span></div>
    <div class="scroll"><table><thead><tr><th>ТМО</th>${days.map(d=>`<th class="${d===today?'today':''}">${dateText(d).slice(0,5)}</th>`).join('')}</tr></thead>
    <tbody>${sorted(units).map(t=>{
      const list=data.allocations.filter(a=>a.transformer_id===t.id)
      return `<tr><th scope="row">${e(t.code)}</th>${days.map(d=>{
        const matches=list.filter(a=>byDay(a,d,now))
        const type=matches.some(a=>a.state==='active')?'hot':matches.some(a=>a.state==='reserved')?'booked':matches.length?'past':t.status!=='available'?'out':''
        const pours=matches.map(a=>get('pours',a.pour_id)).filter(Boolean)
        const caption=pours.map(p=>'№ '+p.pour_no).join(', ')
        return `<td class="${type}" title="${e(pours.map(title).join(' · '))}">${e(caption)||(type==='out'?'—':'·')}</td>`
      }).join('')}</tr>`
    }).join('')}</tbody></table></div>
    <p class="muted spaced">В ячейках указаны номера заливок. Учитывается любая часть суток по UTC+5. Окончание ровно в 00:00 не занимает следующий день.</p></section>`
}

function allocation(a){
  const button=a.state==='reserved'?btn('activate','Задействовать',a.id)+btn('cancel','Отменить резерв',a.id):
    a.state==='active'?btn('release','Освободить',a.id):del('allocations',a.id)
  return `<div class="line"><div class="bar wrap-small">
    <div><b>ТМО ${e(code(a))}</b> ${pill(a.state)}
    <p class="muted">Резерв ${fmt(a.reserved_from)} — ${fmt(a.reserved_to)}</p>
    ${a.started_at?`<p class="muted">Факт с ${fmt(a.started_at)}${a.released_at?' до '+fmt(a.released_at):''}</p>`:''}</div>
    <div class="actions">${button}</div></div></div>`
}
function pours(){
  return heading('Заливки','pour','Заливка')+(pourList().map(p=>{
    const list=data.allocations.filter(a=>a.pour_id===p.id).sort((a,b)=>textSort(code(a),code(b)))
    const past=list.filter(a=>!live(a))
    return `<article class="panel" id="pour-${p.id}">
      <div class="bar wrap-small"><h2>Заливка № ${e(p.pour_no)} · ${labels[p.kind]}</h2>${pill(p.stage)}</div>
      <p class="spaced">${e(ref('brigades',p.brigade))} · ${e(locationText(p))}${p.zone?' · оси '+e(p.zone):''}</p>
      <p class="muted">${p.volume} м³ · ХК ${p.cold_ends} шт. · Нужно ТМО ${p.required_tmo}</p>
      <div class="grid times spaced"><div><b>Бетонирование</b><p>${fmt(p.planned_pour)} — ${fmt(p.concrete_end)}</p></div>
        <div><b>${p.heating_started_at?'Прогрев':'План прогрева'}</b>
         <p>${fmt(p.heating_started_at||p.planned_start)} — ${fmt(p.heating_ended_at||p.planned_release)}</p>
         ${p.heating_started_at?`<p class="muted">Начало по плану ${fmt(p.planned_start)}${!p.heating_ended_at?' · окончание плановое':''}</p>`:''}
        </div></div>
      ${note(p.notes)}
      <div class="actions spaced grow">${stageButton(p)}${btn('pour','Изменить',p.id)}${del('pours',p.id)}</div>
      <div class="block bar spaced"><h3>ТМО ${e(assigned(p))}</h3>${openPour(p)?btn('allocate','＋ Назначить ТМО',p.id,'primary'):''}</div>
      <div class="spaced">${list.filter(live).map(allocation).join('')}</div>
      ${past.length?`<details><summary>История назначений · ${past.length}</summary>${past.map(allocation).join('')}</details>`:''}
    </article>`
  }).join('')||empty('Добавьте первую заливку'))
}
function proposeNumber(){
  const numbers=data.pours.map(x=>x.pour_no).filter(v=>/^\d{1,9}$/.test(v)).map(Number)
  return String(Math.max(0,...numbers)+1)
}
function pourForm(p){
  const id=p?.id, start=p?site(p.planned_pour):defaultStart()
  const plan=p?site(p.planned_start):start, end=p?site(p.planned_release):after72(plan)
  const frozen=p&&['heating','finished'].includes(p.stage)
  if(!data.brigades.length){show('Бригады',`<p>Сначала добавьте бригаду.</p>${btn('brigades','Добавить бригаду','','primary')}`);return}
  show(id?'Изменить заливку № '+p.pour_no:'Новая заливка',form('pour',id,`
    <div class="grid">
      ${field('Номер заливки','pour_no',p?.pour_no||proposeNumber(),'required maxlength="40"')}
      ${pick('Конструкция','kind',['pylon','column','slab','wall','other'],p?.kind)}
      ${pick('Бригада','brigade',listOptions('brigades'),p?.brigade,'required')}
      ${pick('Блок-секция','section_id',[['','Не указана'],...listOptions('sections'),['add','＋ Добавить…']],p?.section_id)}
      ${field('Этаж','floor_label',p?.floor_label,'maxlength="40"')}
      ${field('Оси (необязательно)','zone',p?.zone,'maxlength="200"')}
    </div>
    <div hidden id="newSection">${field('Новая блок-секция','new_section','','maxlength="100"')}</div>
    <div class="grid triple">
      ${field('Объём, м³','volume',p?.volume,'required min="0.01" step="0.01" inputmode="decimal"','number')}
      ${field('ХК, шт.','cold_ends',p?.cold_ends,'required min="0" inputmode="numeric"','number')}
      ${field('Нужно ТМО','required_tmo',p?.required_tmo,'required min="0" inputmode="numeric"','number')}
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
      ${id&&current(p).length?note('Резервы по плану сдвинутся вместе с датами заливки.'):''}
    </fieldset>
    ${id&&!frozen?pick('Этап','stage',['planned','preparing','ready','cancelled'],p.stage):''}
    ${memo(p?.notes)}
  `,id?'Сохранить':'Создать заливку'))
  const f=$('contents').querySelector('form')
  f.dataset.sync=String(!frozen && (plan===start||plan===(p?.concrete_end&&site(p.concrete_end))))
  f.dataset.auto=String(!p || end===after72(plan))
}
function timeValue(f,key){
  const d=f.elements[key+'_date'].value, t=f.elements[key+'_time'].value
  return d&&t?d+'T'+t:''
}
function setTime(f,key,local){
  const [d,t]=local.split('T')
  f.elements[key+'_date'].value=d
  f.elements[key+'_time'].value=t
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
  if(name==='section_id'){
    const add=ev.target.value==='add'
    $('newSection').hidden=!add
    f.elements.new_section.required=add
  }
  const key=ev.target.closest('[data-time]')?.dataset.time
  if(!key) return
  const d=f.elements[key+'_date'], t=f.elements[key+'_time']
  if(ev.target===d&&d.value&&!t.value) t.value='09:00'
  if(key==='concrete_end'){
    if(ev.target===d&&!d.value) t.value=''
    if(ev.target===t&&t.value&&!d.value) d.value=f.elements.planned_pour_date.value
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
  const warning=current(p).length<p.required_tmo?`<p class="alert">Назначено ТМО ${current(p).length} из ${p.required_tmo}. Проверьте фактический состав.</p>`:''
  const footer=finish?'Активные ТМО будут освобождены, оставшиеся резервы отменены.':'Резервы этой заливки перейдут в работу. Отметьте фактическое время. Это запись в журнале, без управления оборудованием.'
  show((finish?'Завершить':'Начать')+' прогрев',form(finish?'finish':'start',p.id,`
    <div><h3>${e(title(p))}</h3><p>ТМО ${e(assigned(p))} · ${e(ref('brigades',p.brigade))}</p></div>
    ${finish?pair('Фактическое окончание','heating_ended_at',now):warning+pair('Фактическое начало','heating_started_at',now)+
       pair('Плановое окончание','planned_release',after72(now))+btn('plus72','Окончание через 72 ч','','quiet')}
    <p class="muted">${footer}</p>`,finish?'Завершить прогрев':'Подтвердить начало','','heat'))
}
function allocationForm(p){
  const choices=sorted(data.transformers.filter(t=>t.status==='available'&&!current(p).some(a=>a.transformer_id===t.id)))
  if(!choices.length){show('Назначить ТМО',empty('Нет доступных ТМО для назначения.'));return}
  show('Назначить ТМО · № '+p.pour_no,form('allocate',p.id,`
    ${pick('Трансформатор','transformer_id',[['','Выберите ТМО'],...choices.map(t=>[t.id,'ТМО № '+t.code])],'','required')}
    ${pair('Начало резервирования (монтаж)','reserved_from',site(p.planned_pour))}
    ${pair('Плановое освобождение','reserved_to',site(p.planned_release))}
    <p class="muted">По умолчанию сроки совпадают с планом заливки. Если указать свои даты, резерв станет отдельным.</p>
    `,'Зарезервировать'))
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
  show(t?'Изменить ТМО № '+t.code:'Добавить ТМО',form('transformer',t?.id,
    field('Номер ТМО','code',t?.code,'required maxlength="50"')+
    pick('Принадлежность','ownership',['owned','rented'],t?.ownership)+
    pick('Состояние','status',['available','repair','offsite','retired'],t?.status)+memo(t?.notes)))
}
function tasks(){
  const items=data.shift_tasks.slice().sort((a,b)=>Number(a.done)-Number(b.done)||ms(a.due_at)-ms(b.due_at))
  return heading('Задания','task','Задание')+(items.map(t=>`<article class="panel">
    <div class="bar wrap-small"><h3>${e(t.title)}</h3><span class="${t.done?'green':ms(t.due_at)<Date.now()?'red':'muted'}">${t.done?'Выполнено · ':''}${fmt(t.due_at,true)}</span></div>
    <p class="muted spaced">${t.pour_id?e(title(get('pours',t.pour_id))):'Общее задание'}</p>${note(t.notes)}
    <div class="actions spaced">${btn(t.done?'undo':'done',t.done?'Вернуть в работу':'Выполнено',t.id,t.done?'':'primary')}
    ${btn('task','Изменить',t.id)}${del('shift_tasks',t.id)}</div></article>`).join('')||empty('Заданий пока нет'))
}
function taskForm(t){
  const plans=pourList().filter(p=>openPour(p)||p.id===t?.pour_id)
  show(t?'Изменить задание':'Новое задание',form('task',t?.id,
    pick('Заливка','pour_id',[['','Общее задание'],...plans.map(p=>[p.id,title(p)])],t?.pour_id)+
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
   ${member.is_admin?`<section class="panel"><div class="bar wrap-small"><div><h2>Доступ электриков</h2><p class="muted">Создайте каждому специалисту свой логин для журнала операций.</p></div>
    ${btn('account','＋ Создать логин','','primary')}</div></section>`:''}`
}
function catalogForm(table,item){
  const brigade=table==='brigades'
  show(brigade?'Бригада':'Блок-секция',form(table,item?.id,
    field(brigade?'Имя бригадира или название':'Номер или название','name',item?.name,'required maxlength="100"')+
    (item?note('Новое название появится во всех связанных заливках.'):'')))
}
function accountForm(){
  show('Доступ электрика',form('account','',
    field('Имя в журнале','name','','required maxlength="100" autocomplete="off"')+
    field('Логин','login','','required minlength="3" maxlength="15" autocomplete="off" autocapitalize="off" spellcheck="false"')+
    note('От 3 до 15 букв или цифр. Можно использовать кириллицу, дефис и подчёркивание.')+
    field('Пароль','password','','required autocomplete="new-password" minlength="8" maxlength="72"','password')+
    field('Повторите пароль','repeat','','required autocomplete="new-password"','password')+
    note('Сотрудник сможет редактировать данные, удалять записи и читать журнал. Создание логинов и отправка журнала доступны администратору.'),'Создать логин'))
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
      if(row.stage==='heating'||current(row).some(a=>a.state==='active')) reason='Сначала завершите прогрев и освободите активные ТМО.'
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
async function click(a,id){
  if(a.startsWith('delete-')) return removeForm(a.slice(7),id)
  const p=get('pours',id)
  switch(a){
    case 'close':return close()
    case 'prev':week--;return render()
    case 'next':week++;return render()
    case 'today':week=0;return render()
    case 'open':tab='pours';focusId='pour-'+p.id;return render()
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
    case 'download':return download()
    case 'more':history.limit+=40;return render()
    case 'mail':return show('Отправка журнала',form('mail','',
      `<p>Текстовый отчёт за ${dateText(history.from)} — ${dateText(history.to)} будет отправлен на подтверждённую почту администратора.</p>
       <p class="muted">Отправка через Resend на ${e(session.user?.email)}.</p>`,'Отправить'))
    case 'done':case 'undo':
      await write('shift_tasks',id,{done:a==='done'},'&done=eq.'+(a==='undo'))
      return changed()
    case 'activate':case 'cancel':case 'release':{
      const item=get('allocations',id)
      const captions={activate:'Отметить начало использования',release:'Подтвердить освобождение',cancel:'Отменить резерв'}
      const state={activate:'active',release:'released',cancel:'cancelled'}[a]
      if(!confirm(`${captions[a]} ТМО № ${code(item)}?`))return
      await write('allocations',id,{state},'&state=eq.'+item.state)
      focusId='pour-'+item.pour_id
      return changed()
    }
  }
}
document.addEventListener('click',ev=>{
  const b=ev.target.closest('button')
  if(!b||busy)return
  const {tab:selected,act,id}=b.dataset
  if(selected)run(async()=>{
    if(selected==='history')await readHistory(history.from,history.to)
    tab=selected;render();window.scrollTo(0,0)
  })
  if(act)run(()=>click(act,id))
})
function timestamp(f,key,optional=false){
  const local=timeValue(f,key)
  if(local)return iso(local)
  if(optional&&!f.elements[key+'_date'].value&&!f.elements[key+'_time'].value)return null
  throw Error('Укажите и дату, и время.')
}
function required(s){
  if(!s?.trim())throw Error('Заполните обязательные поля.')
  return s.trim()
}
async function submit(f){
  const d=Object.fromEntries(new FormData(f)),{id,form:type}=f.dataset
  const p=get('pours',id)
  const when=key=>timestamp(f,key)
  switch(type){
    case 'history':
      await readHistory(d.from,d.to)
      return render()
    case 'mail':{
      const result=await admin({action:'mail',from:history.from,to:history.to})
      close();tell(result.message);return
    }
    case 'account':{
      if(d.password!==d.repeat)throw Error('Пароли не совпадают.')
      alias(d.login)
      const result=await admin({action:'create',login:d.login,name:required(d.name),password:d.password})
      close();tell(result.message);return
    }
    case 'delete':
      if(!tables.includes(d.table))throw Error('Неверный тип записи')
      await write(d.table,id,null)
      return changed('Запись удалена')
    case 'brigades':case 'sections':
      await write(type,id,{name:required(d.name)})
      break
    case 'transformer':
      await write('transformers',id,{code:required(d.code),status:d.status,ownership:d.ownership,notes:d.notes.trim()})
      break
    case 'log':
      await write('shift_log',id,{message:required(d.message)})
      break
    case 'task':
      await write('shift_tasks',id,{title:required(d.title),notes:d.notes.trim(),due_at:when('due_at'),pour_id:d.pour_id||null})
      break
    case 'allocate':{
      const reserved_from=when('reserved_from'),reserved_to=when('reserved_to')
      if(reserved_to<=reserved_from)throw Error('Освобождение должно быть позже начала резерва.')
      const follow_plan=ms(reserved_from)===ms(p.planned_pour)&&ms(reserved_to)===ms(p.planned_release)
      await write('allocations','',{pour_id:id,transformer_id:d.transformer_id,reserved_from,reserved_to,follow_plan})
      focusId='pour-'+id
      break
    }
    case 'start':{
      const heating_started_at=when('heating_started_at'),planned_release=when('planned_release')
      if(ms(heating_started_at)>Date.now()+60000)throw Error('Для фактического запуска выберите текущее или прошедшее время.')
      if(heating_started_at>=planned_release)throw Error('Окончание должно быть позже начала прогрева.')
      await write('pours',id,{stage:'heating',heating_started_at,planned_release},'&stage=eq.'+p.stage)
      return changed('Начало прогрева записано')
    }
    case 'finish':{
      const heating_ended_at=when('heating_ended_at')
      if(ms(heating_ended_at)<ms(p.heating_started_at))throw Error('Окончание раньше начала прогрева.')
      await write('pours',id,{stage:'finished',heating_ended_at},'&stage=eq.heating')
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
        kind:d.kind,section_id,floor_label:d.floor_label.trim(),zone:d.zone.trim(),volume:Number(d.volume),
        cold_ends:Number(d.cold_ends),required_tmo:Number(d.required_tmo),notes:d.notes.trim()}
      if(d.stage)payload.stage=d.stage
      const row=await write('pours',id,payload,p?'&stage=eq.'+p.stage:'')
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
run(async()=>{
  const stored=sessionStorage.getItem('ch_session')
  if(stored){try{session=JSON.parse(stored);await load()}catch(err){leave();throw err}}
})
if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{})
