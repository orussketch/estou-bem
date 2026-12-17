const cfg = window.ESTOU_BEM_CONFIG || {};
const realMode = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
const $ = id => document.getElementById(id);
const todayLocal = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Lisbon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const nowMinutes = () => { const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Lisbon',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).split(':').map(Number); return p[0]*60+p[1]; };
const toMin = v => { const [h,m]=String(v||'11:00').split(':').map(Number); return h*60+m; };
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let state = loadDemo();
let session = loadSession();
let refreshPromise = null;

function loadSession(){
  try { return JSON.parse(localStorage.getItem('estou-bem-session') || 'null'); }
  catch { return null; }
}
function saveSession(){
  if(session) localStorage.setItem('estou-bem-session', JSON.stringify(session));
  else localStorage.removeItem('estou-bem-session');
}
function clearSession(){
  session=null;
  localStorage.removeItem('estou-bem-session');
}
function sessionExpiresAt(){
  if(!session) return null;
  if(session.expires_at) return Number(session.expires_at);
  try{
    const payload=JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    return payload.exp ? Number(payload.exp) : null;
  }catch{ return null; }
}
function friendlyError(data,status){
  const raw=String(data?.msg||data?.message||data?.error_description||data?.error||'');
  if(/email rate limit|over_email_send_rate_limit|rate limit.*email/i.test(raw))
    return 'Foram pedidos demasiados links de entrada. Espera cerca de uma hora e usa o último link recebido no teu email.';
  if(status===401)
    return 'A tua sessão expirou. Entra outra vez com um link enviado para o teu email.';
  return raw||`Erro ${status}`;
}
async function refreshSession(){
  if(!realMode||!session?.refresh_token) return false;
  if(refreshPromise) return refreshPromise;
  refreshPromise=(async()=>{
    try{
      const res=await fetch(`${cfg.supabaseUrl.replace(/\/$/,'')}/auth/v1/token?grant_type=refresh_token`,{
        method:'POST',
        headers:{apikey:cfg.supabaseAnonKey,'Content-Type':'application/json'},
        body:JSON.stringify({refresh_token:session.refresh_token})
      });
      const data=await res.json().catch(()=>null);
      if(!res.ok||!data?.access_token) throw new Error(friendlyError(data,res.status));
      session={
        ...session,
        access_token:data.access_token,
        refresh_token:data.refresh_token||session.refresh_token,
        expires_at:data.expires_at||(data.expires_in?Math.floor(Date.now()/1000)+Number(data.expires_in):null),
        user:data.user||session.user
      };
      saveSession();
      return true;
    }catch{
      clearSession();
      return false;
    }finally{
      refreshPromise=null;
    }
  })();
  return refreshPromise;
}
async function ensureFreshSession(){
  if(!session) return false;
  const expiresAt=sessionExpiresAt();
  if(expiresAt && expiresAt<=Math.floor(Date.now()/1000)+60){
    if(session.refresh_token) return refreshSession();
    clearSession();
    return false;
  }
  return true;
}

function loadDemo(){
  try { return JSON.parse(localStorage.getItem('estou-bem-demo')) || defaultState(); }
  catch { return defaultState(); }
}
function defaultState(){
  return { profile:{display_name:'',deadline:'11:00',reminder_minutes:60,grace_minutes:60,paused_until:''}, checkins:[], contacts:[], trustRequests:[] };
}
function saveDemo(){ if(!realMode) localStorage.setItem('estou-bem-demo', JSON.stringify(state)); }

async function api(path, options={}, retry=true){
  const useAuth=options.auth!==false && !options.headers?.Authorization;
  if(useAuth && session) await ensureFreshSession();
  const headers={apikey:cfg.supabaseAnonKey,'Content-Type':'application/json',...(options.headers||{})};
  if(useAuth && session?.access_token) headers.Authorization=`Bearer ${session.access_token}`;
  const {auth:_auth,...fetchOptions}=options;
  const res=await fetch(`${cfg.supabaseUrl.replace(/\/$/,'')}${path}`,{...fetchOptions,headers});
  const text=await res.text(); let data=null; try{data=text?JSON.parse(text):null}catch{data=text}
  if(res.status===401 && useAuth && retry && session?.refresh_token){
    if(await refreshSession()) return api(path,options,false);
  }
  if(!res.ok){
    if(res.status===401 && useAuth) clearSession();
    throw new Error(friendlyError(data,res.status));
  }
  return data;
}

async function loadReal(){
  if(!session?.user) return;
  const uid=session.user.id;
  let profiles=await api(`/rest/v1/profiles?id=eq.${uid}&select=*`);
  if(!profiles.length){
    profiles=await api('/rest/v1/profiles',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({id:uid,email:session.user.email||null})});
  }
  const p=profiles[0];
  state.profile={display_name:p.display_name||'',deadline:String(p.deadline_time||'11:00').slice(0,5),reminder_minutes:p.reminder_minutes,grace_minutes:p.grace_minutes,paused_until:p.paused_until||''};
  state.checkins=await api(`/rest/v1/checkins?user_id=eq.${uid}&select=local_date,checked_at&order=local_date.desc&limit=30`);
  try{
    state.contacts=await api(`/rest/v1/contacts?user_id=eq.${uid}&select=id,name,email,priority,consent_status,contact_user_id&order=priority.asc`);
  }catch{ // migration 004 ainda não executada
    state.contacts=await api(`/rest/v1/contacts?user_id=eq.${uid}&select=id,name,email,priority,consent_status&order=priority.asc`);
  }
  // Pedidos para eu ser pessoa de confiança (também reclama pedidos pelo meu email).
  try{ state.trustRequests=await api('/rest/v1/rpc/list_trust_requests',{method:'POST',body:'{}'})||[]; }
  catch{ state.trustRequests=[]; }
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
  $('contactsList').innerHTML=state.contacts.length?state.contacts.map(c=>`<div class="item"><div><strong>${c.priority}.ª — ${esc(c.name)}</strong><br><span class="muted">${esc(c.email)}</span></div><span class="pill">${consentLabel(c)}</span><button class="danger" data-remove="${esc(c.id)}" type="button">Remover</button></div>`).join(''):'<p class="muted">Ainda não há pessoas de confiança.</p>';
  document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>removeContact(b.dataset.remove));
  renderTrustRequests();
  $('historyList').innerHTML=state.checkins.length?state.checkins.slice(0,14).map(c=>`<div class="item"><span>${esc(c.local_date)}</span><span class="pill">confirmado</span></div>`).join(''):'<p class="muted">Ainda não há confirmações registadas.</p>';
  if(typeof refreshPushUI==='function')refreshPushUI();
}
const consentLabel=c=>{
  if(c.consent_status==='pending')return c.contact_user_id?'à espera que aceite':'à espera que crie conta';
  return {accepted:'aceitou',declined:'recusou',revoked:'deixou de aceitar'}[c.consent_status]||c.consent_status;
};
function renderTrustRequests(){
  const card=$('trustRequestsCard'),list=$('trustRequestsList');
  if(!card||!list)return;
  const requests=realMode&&session?(state.trustRequests||[]):[];
  card.classList.toggle('hidden',!requests.length);
  list.innerHTML=requests.map(r=>r.consent_status==='pending'
    ?`<div class="item"><div><strong>${esc(r.requester_name)}</strong> pediu-te para seres pessoa de confiança.<br><span class="muted">Se faltar a confirmação diária, recebes um aviso discreto. Só recebes avisos se aceitares.</span></div><div class="button-row"><button data-trust-accept="${esc(r.id)}" type="button">Aceitar</button><button class="secondary" data-trust-decline="${esc(r.id)}" type="button">Recusar</button></div></div>`
    :`<div class="item"><div>És pessoa de confiança de <strong>${esc(r.requester_name)}</strong>.<br><span class="muted">Ativa as notificações acima para receberes os avisos neste telemóvel.</span></div><button class="danger" data-trust-remove="${esc(r.id)}" type="button">Deixar de ser pessoa de confiança</button></div>`
  ).join('');
  document.querySelectorAll('[data-trust-accept]').forEach(b=>b.onclick=()=>respondTrustRequest(b.dataset.trustAccept,true));
  document.querySelectorAll('[data-trust-decline]').forEach(b=>b.onclick=()=>respondTrustRequest(b.dataset.trustDecline,false));
  document.querySelectorAll('[data-trust-remove]').forEach(b=>b.onclick=()=>removeTrustRequest(b.dataset.trustRemove));
}
async function respondTrustRequest(id,accepted){
  try{
    const result=await api('/rest/v1/rpc/respond_trust_request',{method:'POST',body:JSON.stringify({request_id:id,accepted})});
    if(result?.ok===false)throw new Error('Este pedido já não está pendente.');
    await loadReal();render();
    alert(accepted?'Obrigado. Aceitaste ser pessoa de confiança. Ativa as notificações neste telemóvel para receberes os avisos.':'Pedido recusado. Não receberás avisos.');
  }catch(e){alert(e.message);render();}
}
async function removeTrustRequest(id){
  if(!confirm('Deixar de ser pessoa de confiança? Deixas de receber estes avisos.'))return;
  try{
    const result=await api('/rest/v1/rpc/remove_trust_request',{method:'POST',body:JSON.stringify({request_id:id})});
    if(result?.ok===false)throw new Error('Não foi possível remover. Tenta outra vez.');
    await loadReal();render();
  }catch(e){alert(e.message);render();}
}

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

$('contactForm').onsubmit=async e=>{
  e.preventDefault();
  const contact={id:crypto.randomUUID(),name:$('contactName').value.trim(),email:$('contactEmail').value.trim().toLowerCase(),priority:Number($('contactPriority').value),consent_status:'pending',contact_user_id:null};
  if(state.contacts.some(c=>c.priority===contact.priority)) return alert('Já existe uma pessoa nessa posição. Remove-a primeiro.');
  if(state.contacts.some(c=>String(c.email).trim().toLowerCase()===contact.email)) return alert('Essa pessoa já está na tua lista.');
  if(realMode&&session?.user?.email&&session.user.email.trim().toLowerCase()===contact.email) return alert('Não podes ser a tua própria pessoa de confiança com o mesmo email. Usa o email da outra pessoa.');
  try{
    if(realMode){
      if(!session) return alert('Entra primeiro com o teu email.');
      await api('/rest/v1/contacts',{method:'POST',body:JSON.stringify({user_id:session.user.id,name:contact.name,email:contact.email,priority:contact.priority})});
      await loadReal();
    }else{state.contacts.push(contact);state.contacts.sort((a,b)=>a.priority-b.priority);saveDemo();}
    e.target.reset();render();
    $('contactOutput').innerHTML=`<strong>Pedido guardado.</strong> Diz à pessoa para criar conta com este email; o pedido aparece na conta dela.${realMode?'':' Na demonstração, nada é enviado.'}`;
    $('contactOutput').scrollIntoView({behavior:'smooth',block:'nearest'});
  }catch(err){alert(err.message)}
};

async function removeContact(id){
  const contact=state.contacts.find(c=>String(c.id)===String(id));
  if(!confirm(`Remover ${contact?.name||'esta pessoa'} das pessoas de confiança?`)) return;
  try{
    if(realMode){
      await api(`/rest/v1/contacts?id=eq.${id}`,{method:'DELETE'});
      await loadReal();
    }else{
      state.contacts=state.contacts.filter(c=>String(c.id)!==String(id));saveDemo();
    }
    render();
  }catch(e){alert(e.message);render();}
}

$('loginForm').onsubmit=async e=>{
  e.preventDefault();
  try{
    await api('/auth/v1/otp',{method:'POST',auth:false,body:JSON.stringify({email:$('loginEmail').value.trim(),create_user:true,options:{email_redirect_to:location.href.split('#')[0]}})});
    alert('Enviámos um link de entrada para o teu email.');
  }catch(err){alert(err.message)}
};
$('logoutButton').onclick=()=>{clearSession();state=defaultState();render()};

async function handleAuthCallback(){
  if(!realMode||!location.hash.includes('access_token'))return;
  const p=new URLSearchParams(location.hash.slice(1));
  const access_token=p.get('access_token');
  const refresh_token=p.get('refresh_token');
  const expires_in=Number(p.get('expires_in')||0);
  const expires_at=Number(p.get('expires_at')||0)||(expires_in?Math.floor(Date.now()/1000)+expires_in:null);
  const user=await api('/auth/v1/user',{headers:{Authorization:`Bearer ${access_token}`}});
  session={access_token,refresh_token,expires_at,user};saveSession();
  history.replaceState(null,'',location.pathname+location.search);
}
const pushSupported=()=>'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
const isIOS=()=>/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const isStandalone=()=>window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
const urlBase64ToUint8Array=s=>{const pad='='.repeat((4-s.length%4)%4);const raw=atob((s+pad).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(raw,c=>c.charCodeAt(0))};

async function pushApi(body,auth=false,retry=true){
  if(auth&&session)await ensureFreshSession();
  const headers={'Content-Type':'application/json'};
  if(auth&&session?.access_token)headers.Authorization=`Bearer ${session.access_token}`;
  const res=await fetch('/.netlify/functions/push',{method:'POST',headers,body:JSON.stringify(body)});
  const data=await res.json().catch(()=>null);
  if(res.status===401&&auth&&retry&&session?.refresh_token&&await refreshSession())
    return pushApi(body,auth,false);
  if(res.status===401&&auth)clearSession();
  if(!res.ok||!data?.ok)throw new Error(res.status===401&&auth?'A tua sessão expirou. Entra outra vez com um link enviado para o teu email.':(data?.error||'Não foi possível ligar as notificações. Tenta outra vez.'));
  return data;
}
async function currentSubscription(){
  if(!pushSupported())return null;
  const reg=await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function enablePush(){
  if(!realMode)throw new Error('Na demonstração não há notificações reais.');
  if(!pushSupported()){
    if(isIOS()&&!isStandalone())throw new Error('No iPhone, adiciona primeiro o «Estou bem» ao ecrã principal e abre-o por esse ícone.');
    throw new Error('Este browser não aceita notificações. Tenta no Chrome (Android) ou adiciona ao ecrã principal (iPhone).');
  }
  if(!session)throw new Error('Entra primeiro com o teu email.');
  const permission=await Notification.requestPermission();
  if(permission!=='granted')throw new Error('As notificações ficaram bloqueadas. Podes permiti-las nas definições do browser/telemóvel.');
  const keyRes=await fetch('/.netlify/functions/push?action=public-key');
  const keyData=await keyRes.json().catch(()=>null);
  if(!keyRes.ok||!keyData?.publicKey)throw new Error('O servidor de notificações ainda não está pronto. Tenta mais tarde.');
  const reg=await navigator.serviceWorker.ready;
  const options={userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(keyData.publicKey)};
  let subscription;
  try{subscription=await reg.pushManager.subscribe(options)}
  catch{
    const old=await reg.pushManager.getSubscription();
    if(old)await old.unsubscribe();
    subscription=await reg.pushManager.subscribe(options);
  }
  await pushApi({action:'subscribe-user',subscription:subscription.toJSON()},true);
  return subscription;
}
let pushUiBusy=false;
async function refreshPushUI(){
  const status=$('pushStatus'),enable=$('enablePushButton'),test=$('testPushButton');
  if(!status||pushUiBusy)return;
  if(!realMode){status.textContent='Na demonstração não há notificações reais.';enable.disabled=true;test.classList.add('hidden');return;}
  if(!pushSupported()){
    status.textContent=isIOS()&&!isStandalone()
      ?'No iPhone, adiciona primeiro o «Estou bem» ao ecrã principal e abre-o por esse ícone. Depois volta aqui para ativar.'
      :'Este browser não aceita notificações.';
    enable.disabled=true;test.classList.add('hidden');return;
  }
  if(Notification.permission==='denied'){
    status.textContent='As notificações estão bloqueadas para este site. Podes permiti-las nas definições do browser/telemóvel.';
    enable.disabled=true;test.classList.add('hidden');return;
  }
  if(!session){
    status.textContent='Entra primeiro com o teu email para ativar os lembretes neste telemóvel.';
    enable.disabled=true;test.classList.add('hidden');return;
  }
  const subscription=await currentSubscription().catch(()=>null);
  if(subscription){
    status.textContent='Notificações ativas neste telemóvel.';
    enable.textContent='Notificações ativas ✓';enable.disabled=true;
    test.classList.remove('hidden');
  }else{
    status.textContent='Ainda não ativaste notificações neste telemóvel.';
    enable.textContent='Ativar notificações neste telemóvel';enable.disabled=false;
    test.classList.add('hidden');
  }
}
$('enablePushButton').onclick=async()=>{
  pushUiBusy=true;$('enablePushButton').disabled=true;$('pushStatus').textContent='A ativar… aceita o pedido de permissão do telemóvel.';
  try{await enablePush();$('pushStatus').textContent='Notificações ativas neste telemóvel. Envia um teste para confirmares.';}
  catch(e){$('pushStatus').textContent=e.message}
  pushUiBusy=false;refreshPushUI();
};
$('testPushButton').onclick=async()=>{
  $('testPushButton').disabled=true;
  try{await pushApi({action:'test'},true);$('pushStatus').textContent='Teste enviado. Deve aparecer já neste telemóvel.';}
  catch(e){$('pushStatus').textContent=e.message}
  $('testPushButton').disabled=false;
};

(async()=>{try{await handleAuthCallback();await ensureFreshSession();await loadReal();}catch(e){console.error(e)}if(new URLSearchParams(location.search).has('invite'))history.replaceState(null,'',location.pathname);render();setInterval(async()=>{await ensureFreshSession();render();},60000);})();
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
