// Shared by the browser and the server. All civil dates are in the site's UTC+5.
export const HOUR = 3600000, DAY = 24 * HOUR, HEAT = 72 * HOUR
export const ms = value => new Date(value).valueOf()
export const site = (value = Date.now()) => new Date(ms(value) + 5 * HOUR).toISOString().slice(0, 16)
export const day = value => site(value).slice(0, 10)
export const iso = local => new Date(local + ':00+05:00').toISOString()
export const midnight = date => ms(iso(date + 'T00:00'))
export const plusDays = (date, n) => day(midnight(date) + n * DAY)
export const after72 = local => site(ms(iso(local)) + HEAT)
export const dateText = d => d.split('-').reverse().join('.')
export const fmt = (v, full=false) => {
  if (!v) return '—'
  const [date, time] = site(v).split('T')
  return (full ? dateText(date) : dateText(date).slice(0,5)) + ' ' + time
}
export const textSort = (a,b) => String(a).localeCompare(String(b),'ru',{numeric:true})
export const live = a => a.state==='reserved' || a.state==='active'
export const openPour = p => !['finished','cancelled'].includes(p.stage)
// Clip [start, end) at the site's midnight boundaries. Offsets are minutes from 00:00.
function daySlice(start,end,date,ongoing,now){
  const edge = midnight(date)
  const overdue=ongoing&&end<=now
  const left=Math.max(edge,start), right=Math.min(edge+DAY,overdue?now+1:end)
  if(!(left<right))return null
  return {from:Math.floor((left-edge)/60000),to:Math.ceil((right-edge)/60000),overdue:overdue&&right<edge+DAY}
}
export function unitSlice(a,date,now=Date.now()){
  if(a.state==='cancelled')return null
  if(a.state==='released'){
    if(!a.started_at||!a.released_at)return null
    return daySlice(ms(a.started_at),ms(a.released_at),date,false,now)
  }
  const active=a.state==='active'
  return daySlice(ms(active&&a.started_at||a.reserved_from),ms(a.reserved_to),date,active,now)
}
export const byDay=(a,date,now)=>!!unitSlice(a,date,now)
export const labels={
  available:'В эксплуатации',repair:'Ремонт',offsite:'Другой объект',retired:'Выведен',
  owned:'Собственный',rented:'Аренда',pylon:'Пилоны',column:'Колонны',slab:'Плита',wall:'Стена',
  other:'Другое',planned:'Запланировано',preparing:'Подготовка',ready:'Готово к заливке',
  heating:'Активна',paused:'Приостановлена',finished:'Завершено',cancelled:'Отменено',reserved:'Резерв',
  active:'В работе',released:'Освобождён',INSERT:'Создание',UPDATE:'Изменение',DELETE:'Удаление'
}
const keys = {
  code:'Номер ТМО', brigade:'Бригада', name:'Название', section_id:'Блок-секция', floor_label:'Этаж',
  zone:'Оси', kind:'Конструкция', volume:'Объём, м³', cold_ends:'Холодные концы', required_tmo:'Нужно ТМО',
  planned_pour:'Начало бетонирования', concrete_end:'Конец бетонирования', planned_start:'План начала прогрева',
  planned_release:'План окончания прогрева', heating_started_at:'Начало прогрева', heating_ended_at:'Конец прогрева',
  notes:'Примечание', stage:'Этап', pour_no:'Номер заливки', ownership:'Принадлежность', status:'Состояние',
  state:'Статус', message:'Сообщение', title:'Задание', due_at:'Срок', done:'Выполнено',
  reserved_from:'Резерв с',reserved_to:'Резерв до',started_at:'Задействован', released_at:'Освобождён',
  release_reason:'Причина вывода',auto_cold_ends:'Автозадание',follow_plan:'По плану заливки',display_name:'Имя', access_role:'Группа прав', is_admin:'Администратор', previous_code:'Старый номер',
  pour_id:'Заливка', transformer_id:'ТМО', author_name:'Автор'
}
const snapshots={brigade:'brigade_label',section_id:'section_label',pour_id:'pour_label',transformer_id:'transformer_label'}
function present(k,v,obj){
  if(obj?.[snapshots[k]])return obj[snapshots[k]]
  if(v===null || v===undefined || v==='') return '—'
  if(typeof v==='boolean') return v?'Да':'Нет'
  if(k==='access_role')return roleNames[v]??v
  if(['planned_pour','planned_start','planned_release','concrete_end','heating_started_at','heating_ended_at','reserved_from','reserved_to','due_at','started_at','released_at'].includes(k)) return fmt(v,true)
  if(['stage','status','state','ownership','kind'].includes(k)) return labels[v]??v
  return String(v)
}
export function changes(o){
  const before=o.old_data, after=o.new_data
  const lines=[]
  for(const [key,name] of Object.entries(keys)){
    const a=before?.[key], b=after?.[key]
    if(a===b) continue
    if ((!before||!after) && (a??b??'')==='') continue
    const text=before&&after ? present(key,a,before)+' → '+present(key,b,after) : present(key,a??b,before??after)
    lines.push(name+' — '+text)
  }
  return lines.join('\n')
}
export function report(rows,from,to){
  return ['Прогрев бетона · Журнал операций',dateText(from)+' — '+dateText(to)+' · UTC+5',
    'Записей — '+rows.length,'', ...rows.map(o=>[fmt(o.occurred_at,true)+' · '+o.actor_name,
      labels[o.action]+' · '+o.item,changes(o),''].join('\n'))].join('\n')
}
// Use keyset pagination so that new operations cannot move the next page.
export function historyQuery(from,to,cursor=null){
  const query=new URLSearchParams({select:'*',order:'id.desc',limit:'200'})
  query.append('occurred_at','gte.'+new Date(midnight(from)).toISOString())
  query.append('occurred_at','lt.'+new Date(midnight(to)+DAY).toISOString())
  if(cursor) query.set('id','lt.'+cursor)
  return '?'+query
}
export async function historyRows(fetchPage,from,to){
  if(!/^\d{4}-\d\d-\d\d$/.test(from)||!/^\d{4}-\d\d-\d\d$/.test(to)||from>to||
     day(midnight(from))!==from||day(midnight(to))!==to) throw Error('Проверьте даты отчёта')
  const rows=[]
  for(;;){
    const page=await fetchPage(historyQuery(from,to,rows.at(-1)?.id))
    rows.push(...page)
    if(page.length<200) return rows
    if(rows.length>=10000) throw Error('Более 9 999 операций. Выберите меньший период.')
  }
}
// An internal Auth identifier. No mailbox, lookup table or public sign-up required.
export function alias(name){
  const login=String(name).trim().toLowerCase()
  if(!/^[a-zа-яё0-9][a-zа-яё0-9_-]{2,14}$/u.test(login))
    throw Error('Логин — от 3 до 15 букв или цифр. Можно использовать дефис и подчёркивание.')
  const hex=Array.from(new TextEncoder().encode(login),x=>x.toString(16).padStart(2,'0')).join('')
  return 'u'+hex+'@shift.planner.invalid'
}

export function loginEmail(value){
  const login=String(value??'').trim().toLowerCase()
  return login.includes('@')?login:alias(login)
}
export function recoveryEmail(value){
  const email=String(value??'').trim().toLowerCase()
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.endsWith('.invalid'))
    throw Error('Укажите настоящую электронную почту. Для служебного логина обратитесь к администратору.')
  return email
}
export function checkNewPassword(password,repeat){
  if(typeof password!=='string'||password.length<8||password.length>72||new TextEncoder().encode(password).length>72)
    throw Error('Пароль должен содержать не менее 8 символов и не более 72 байт.')
  if(password!==repeat)throw Error('Пароли не совпадают.')
  return password
}
export function recoveryCode(value){
  const code=String(value??'').trim()
  if(!/^\d{6}$/.test(code))throw Error('Введите 6 цифр из письма.')
  return code
}

// Planning groups are also used by the schedule, filters and equipment picker.
export const planned=p=>['planned','preparing','ready'].includes(p.stage)
export const running=p=>p.stage==='heating'||p.stage==='paused'
export const isCurrent=p=>planned(p)||p.stage==='heating'
export const startOf=p=>ms(p.heating_started_at||p.planned_start||p.planned_pour)
// Current states partition the fleet. A future reservation may also belong to a unit in use now.
export function fleetStatus(transformers,allocations,now=Date.now()){
  const units=transformers.filter(t=>t.status!=='retired')
  const available=new Set(units.filter(t=>t.status==='available').map(t=>t.id))
  const working=new Set(), reserved=new Set(), future=new Set(), next=new Set()
  let nextStart=Infinity, nextChange=Infinity
  for(const a of allocations){
    const id=a.transformer_id
    if(!available.has(id))continue
    if(a.state==='active') working.add(id)
    if(a.state!=='reserved')continue
    const start=ms(a.reserved_from), end=ms(a.reserved_to)
    if(end<=now||start>=end)continue
    if(start<=now){
      reserved.add(id)
      nextChange=Math.min(nextChange,end)
    }else{
      future.add(id)
      if(start<nextStart){nextStart=start;next.clear()}
      if(start===nextStart)next.add(id)
    }
  }
  // An overdue active assignment takes priority until it is explicitly released.
  for(const id of working)reserved.delete(id)
  return {
    free:available.size-working.size-reserved.size, working:working.size,
    reserved:reserved.size, unavailable:units.length-available.size,
    future:future.size, freeWithFuture:[...future].filter(id=>!working.has(id)&&!reserved.has(id)).length,
    nextStart:next.size?nextStart:null, nextCount:next.size,
    nextChange:Math.min(nextChange,nextStart)
  }
}
export function freeUnits(p,units,allocations,now=Date.now()){
  const begin=startOf(p), end=ms(p.planned_release)
  if(!(begin<end))return []
  const blocked=new Set(allocations.filter(a=>live(a)&&(
    a.pour_id===p.id ||
    (ms(a.reserved_from)<end && begin<ms(a.reserved_to)) ||
    (a.state==='active'&&(running(p)||ms(a.reserved_to)<=now))
  )).map(a=>a.transformer_id))
  return units.filter(t=>t.status==='available'&&!blocked.has(t.id)).sort((a,b)=>textSort(a.code,b.code))
}
export function displayPours(items,filters){
  const {status,section,brigade,kind,order}=filters
  const byNo=(a,b)=>textSort(a.pour_no,b.pour_no)
  const byDate=(a,b)=>ms(a.planned_pour)-ms(b.planned_pour)||byNo(a,b)
  const group=p=>!isCurrent(p)?(p.stage==='paused'?2:3)
    :order==='planned'?Number(!planned(p)):order==='active'?Number(planned(p)):0
  const accept=p=>!status || (status==='current'?isCurrent(p):
    status==='planned'?planned(p):p.stage===status)
  return items.filter(p=>accept(p)&&(!section||(p.section_id||'none')===section)&&
    (!brigade||String(p.brigade)===brigade)&&(!kind||p.kind===kind)).sort((a,b)=>{
    switch(order){
      case 'numUp':return byNo(a,b)
      case 'numDown':return byNo(b,a)
      case 'dateUp':return byDate(a,b)
      case 'dateDown':return byDate(b,a)
      default:return group(a)-group(b)||byDate(a,b)
    }
  })
}
export function pourSlice(p,date,now=Date.now()){
  const span=daySlice(startOf(p),ms(p.heating_ended_at||p.planned_release),date,running(p),now)
  if(!span)return null
  const state=({cancelled:'out',finished:'past',heating:'hot',paused:'pause'})[p.stage]||'booked'
  return {...span,state}
}
export const pourDay=(p,date,now)=>pourSlice(p,date,now)?.state||''

export const roleNames={admin:'Администратор',foreman:'Бригадир',senior:'Старший смены',observer:'Наблюдающий',director:'Директор'}
export function canAct(role,action,id=''){
  if(['close','recovery-again','password-change','prev','today','next','locate','reset-filters','open','preview','pour-tasks','download','more'].includes(action))return true
  const full=role==='admin'||role==='foreman',oper=full||role==='senior'
  if(action.startsWith('delete-'))return full
  if(['clear','mail','account','users','user-edit','user-credentials','user-revoke'].includes(action))return role==='admin'
  if(['brigades','sections'].includes(action))return full
  if(action==='transformer')return full||(role==='senior'&&!!id)
  if(action==='task')return oper||(role==='director'&&!id)
  if(['pour','start','finish','undo-start','allocate','withdraw','cancel','done','undo','log','plus72','after-concrete'].includes(action))return oper
  return false
}
