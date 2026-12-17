const cfg = window.ESTOU_BEM_CONFIG || {};
const realMode = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
const $ = id => document.getElementById(id);
const todayLocal = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Lisbon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const nowMinutes = () => { const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Lisbon',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).split(':').map(Number); return p[0]*60+p[1]; };
const toMin = v => { const [h,m]=String(v||'11:00').split(':').map(Number); return h*60+m; };
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let state = loadDemo();
let session = JSON.parse(localStorage.getItem('estou-bem-session') || 'null');

function loadDemo(){
  try { return JSON.parse(localStorage.getItem('estou-bem-demo')) || defaultState(); }
  catch { return defaultState(); }
}
function defaultState(){
  return { profile:{display_name:'',deadline:'11:00',reminder_minutes:60,grace_minutes:60,paused_until:''}, checkins:[], contacts:[] };
}
function saveDemo(){ if(!realMode) localStorage.setItem('estou-bem-demo', JSON.stringify(state)); }

async function api(path, options={}){
  const headers={apikey:cfg.supabaseAnonKey,'Content-Type':'application/json',...(options.headers||{})};
  if(session?.access_token) headers.Authorization=`Bearer ${session.access_token}`;
  const res=await fetch(`${cfg.supabaseUrl.replace(/\/$/,'')}${path}`,{...options,headers});
  const text=await res.text(); let data=null; try{data=text?JSON.parse(text):null}catch{data=text}
  if(!res.ok) throw new Error(data?.msg||data?.message||`Erro ${res.status}`);
  return data;
}

async function loadReal(){
  if(!session?.user) return;
  const uid=session.user.id;
  let profiles=await api(`/rest/v1/profiles?id=eq.${uid}&select=*`);
  if(!profiles.length){
    profiles=await api('/rest/v1/profiles',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({id:uid})});
  }
  const p=profiles[0];
  state.profile={display_name:p.display_name||'',deadline:String(p.deadline_time||'11:00').slice(0,5),reminder_minutes:p.reminder_minutes,grace_minutes:p.grace_minutes,paused_until:p.paused_until||''};
  state.checkins=await api(`/rest/v1/checkins?user_id=eq.${uid}&select=local_date,checked_at&order=local_date.desc&limit=30`);
  state.contacts=await api(`/rest/v1/contacts?user_id=eq.${uid}&select=id,name,email,priority,consent_status&order=priority.asc`);
}

function statusInfo(){
  const p=state.profile, today=todayLocal(), checked=state.checkins.some(c=>c.local_date===today);
  if(p.paused_until && p.paused_until>=today) return ['paused',`Em pausa até ${p.paused_until}. Não serão preparados avisos.`];
  if(checked) return ['confirmed','Confirmado hoje. Está tudo registado.'];
  const now=nowMinutes(), deadline=toMin(p.deadline), grace=deadline+Number(p.grace_minutes||0);
  if(now>=grace+60) return ['alert2','Ainda falta a confirmação. Na versão real, a 2.ª pessoa já teria sido avisada.'];
  if(now>=grace) return ['alert1','Ainda falta a confirmação. Na versão real, a 1.ª pessoa já teria sido avisada.'];
  if(now>=deadline) return ['grace',`Passou a hora limite (${p.deadline}). Estás no tempo de tolerância.`];
  if(now>=deadline-Number(p.reminder_minutes||0)) return ['reminder',`Lembrete: confirma até às ${p.deadline}.`];
  return ['waiting',`À espera da confirmação de hoje, até às ${p.deadline}.`];
}

function render(){
  $('modeBadge').textContent=realMode?(session?'Conta ligada':'Versão publicada'):'Demonstração local';
  $('demoNotice').classList.toggle('hidden',realMode);
  $('loginForm').classList.toggle('hidden',!realMode||Boolean(session));
  $('logoutButton').classList.toggle('hidden',!realMode||!session);
  $('accountText').textContent=realMode?(session?`Sessão iniciada como ${session.user.email}.`:'Entra com um link enviado para o teu email. Sem palavra-passe.'):'Na demonstração não precisas de conta. Na versão publicada, a entrada é por link enviado para o email, sem palavra-passe.';
  const [status,text]=statusInfo();
  $('statusText').textContent=text;
  $('checkinButton').disabled=status==='confirmed';
  $('checkinButton').textContent=status==='confirmed'?'✓ Confirmado':'Estou bem';
  $('checkinMeta').textContent=realMode?'A confirmação fica guardada na tua conta.':'A confirmação fica guardada só neste browser.';
  $('displayName').value=state.profile.display_name||'';$('deadline').value=state.profile.deadline;
  $('reminderMinutes').value=state.profile.reminder_minutes;$('graceMinutes').value=state.profile.grace_minutes;
  $('pausedUntil').value=state.profile.paused_until||'';
  $('contactsList').innerHTML=state.contacts.length?state.contacts.map(c=>`<div class="item"><div><strong>${c.priority}.ª — ${esc(c.name)}</strong><br><span class="muted">${esc(c.email)}</span></div><span class="pill">${consentLabel(c.consent_status)}</span><button class="danger" data-remove="${esc(c.id)}" type="button">Remover</button></div>`).join(''):'<p class="muted">Ainda não há pessoas de confiança.</p>';
  document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>removeContact(b.dataset.remove));
  $('historyList').innerHTML=state.checkins.length?state.checkins.slice(0,14).map(c=>`<div class="item"><span>${esc(c.local_date)}</span><span class="pill">confirmado</span></div>`).join(''):'<p class="muted">Ainda não há confirmações registadas.</p>';
}
const consentLabel=s=>({pending:'convite pendente',accepted:'aceitou',declined:'recusou',revoked:'revogado'}[s]||s);

$('checkinButton').onclick=async()=>{
  const today=todayLocal();
  try{
    if(realMode){
      if(!session) return alert('Entra primeiro com o teu email.');
      await api('/rest/v1/checkins',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify({user_id:session.user.id,local_date:today})});
      await loadReal();
    }else if(!state.checkins.some(c=>c.local_date===today)){
      state.checkins.unshift({local_date:today,checked_at:new Date().toISOString()});saveDemo();
    }
    render();
  }catch(e){alert(e.message)}
};

$('settingsForm').onsubmit=async e=>{
  e.preventDefault();
  state.profile={display_name:$('displayName').value.trim(),deadline:$('deadline').value,reminder_minutes:Number($('reminderMinutes').value),grace_minutes:Number($('graceMinutes').value),paused_until:$('pausedUntil').value};
  try{
    if(realMode){
      if(!session) return alert('Entra primeiro com o teu email.');
      await api(`/rest/v1/profiles?id=eq.${session.user.id}`,{method:'PATCH',body:JSON.stringify({display_name:state.profile.display_name,deadline_time:state.profile.deadline,reminder_minutes:state.profile.reminder_minutes,grace_minutes:state.profile.grace_minutes,paused_until:state.profile.paused_until||null})});
    }else saveDemo();
    render();alert('Definições guardadas.');
  }catch(err){alert(err.message)}
};

function randomToken(){const a=new Uint8Array(32);crypto.getRandomValues(a);return [...a].map(x=>x.toString(16).padStart(2,'0')).join('')}
async function sha256(text){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('')}

$('contactForm').onsubmit=async e=>{
  e.preventDefault();
  const contact={id:crypto.randomUUID(),name:$('contactName').value.trim(),email:$('contactEmail').value.trim(),priority:Number($('contactPriority').value),consent_status:'pending'};
  if(state.contacts.some(c=>c.priority===contact.priority)) return alert('Já existe uma pessoa nessa posição. Remove-a primeiro.');
  const token=randomToken(); const inviteUrl=`${location.origin}${location.pathname}?invite=${token}`;
  try{
    if(realMode){
      if(!session) return alert('Entra primeiro com o teu email.');
      await api('/rest/v1/contacts',{method:'POST',body:JSON.stringify({user_id:session.user.id,name:contact.name,email:contact.email,priority:contact.priority,consent_token_hash:await sha256(token)})});
      await loadReal();
    }else{state.contacts.push(contact);state.contacts.sort((a,b)=>a.priority-b.priority);saveDemo();}
    $('inviteOutput').innerHTML=`<strong>Convite para enviares tu:</strong><br><a href="${esc(inviteUrl)}">${esc(inviteUrl)}</a><br><span class="muted">A pessoa só recebe alertas depois de abrir o link e aceitar. Na demonstração, o link é apenas ilustrativo.</span>`;
    e.target.reset();render();
  }catch(err){alert(err.message)}
};

async function removeContact(id){
  try{
    if(realMode) await api(`/rest/v1/contacts?id=eq.${id}`,{method:'DELETE'});
    state.contacts=state.contacts.filter(c=>String(c.id)!==String(id));saveDemo();render();
  }catch(e){alert(e.message)}
}

$('loginForm').onsubmit=async e=>{
  e.preventDefault();
  try{
    await api('/auth/v1/otp',{method:'POST',body:JSON.stringify({email:$('loginEmail').value.trim(),create_user:true,options:{email_redirect_to:location.href.split('#')[0]}})});
    alert('Enviámos um link de entrada para o teu email.');
  }catch(err){alert(err.message)}
};
$('logoutButton').onclick=()=>{session=null;localStorage.removeItem('estou-bem-session');state=defaultState();render()};

async function handleAuthCallback(){
  if(!realMode||!location.hash.includes('access_token'))return;
  const p=new URLSearchParams(location.hash.slice(1));
  const access_token=p.get('access_token');
  const user=await api('/auth/v1/user',{headers:{Authorization:`Bearer ${access_token}`}});
  session={access_token,user};localStorage.setItem('estou-bem-session',JSON.stringify(session));
  history.replaceState(null,'',location.pathname+location.search);
}
async function handleInvite(){
  const token=new URLSearchParams(location.search).get('invite'); if(!token)return;
  const panel=$('invitePanel');panel.classList.remove('hidden');
  panel.innerHTML=`<strong>Convite de pessoa de confiança</strong><p>Alguém quer que recebas um aviso discreto se não confirmar que está bem. Só recebes avisos se aceitares. Podes pedir para seres removido/a a qualquer momento.</p><button id="acceptInvite" type="button">Aceito receber avisos</button> <button id="declineInvite" class="secondary" type="button">Não aceito</button>`;
  const answer=async accepted=>{
    if(!realMode){panel.innerHTML='<strong>Demonstração:</strong> nenhum consentimento foi registado e nenhum alerta real será enviado.';return;}
    try{await api('/rest/v1/rpc/respond_contact_invite',{method:'POST',body:JSON.stringify({invite_token:token,accepted})});panel.innerHTML=accepted?'<strong>Obrigado.</strong> Aceitaste receber avisos.':'<strong>Convite recusado.</strong> Não receberás avisos.';}
    catch(e){panel.textContent=e.message}
  };
  $('acceptInvite').onclick=()=>answer(true);$('declineInvite').onclick=()=>answer(false);
}

(async()=>{try{await handleAuthCallback();await loadReal();}catch(e){console.error(e)}render();handleInvite();setInterval(render,60000);})();
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
