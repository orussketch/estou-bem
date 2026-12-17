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
  return { profile:{display_name:'',deadline:'11:00',reminder_minutes:60,grace_minutes:60,paused_until:''}, checkins:[], contacts:[] };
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
  $('contactsList').innerHTML=state.contacts.length?state.contacts.map(c=>`<div class="item"><div><strong>${c.priority}.ª — ${esc(c.name)}</strong><br><span class="muted">${esc(c.email)}</span></div><span class="pill">${consentLabel(c.consent_status)}</span>${['pending','declined'].includes(c.consent_status)?`<button class="secondary" data-new-invite="${esc(c.id)}" type="button">Gerar novo convite</button>`:''}<button class="danger" data-remove="${esc(c.id)}" type="button">Remover</button></div>`).join(''):'<p class="muted">Ainda não há pessoas de confiança.</p>';
  document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>removeContact(b.dataset.remove));
  document.querySelectorAll('[data-new-invite]').forEach(b=>b.onclick=()=>regenerateInvite(b.dataset.newInvite,b));
  $('historyList').innerHTML=state.checkins.length?state.checkins.slice(0,14).map(c=>`<div class="item"><span>${esc(c.local_date)}</span><span class="pill">confirmado</span></div>`).join(''):'<p class="muted">Ainda não há confirmações registadas.</p>';
  if(typeof refreshPushUI==='function')refreshPushUI();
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
    e.target.reset();render();
    await showInvite(inviteUrl);
  }catch(err){alert(err.message)}
};

async function showInvite(inviteUrl){
  let copied=false;
  try{await navigator.clipboard.writeText(inviteUrl);copied=true;}catch{}
  $('inviteOutput').innerHTML=`<strong>Convite para enviares tu:</strong><br><a href="${esc(inviteUrl)}">${esc(inviteUrl)}</a><br><span class="muted">${copied?'Link copiado. ':''}A pessoa só recebe alertas depois de abrir o link e aceitar.${realMode?'':' Na demonstração, o link é apenas ilustrativo.'}</span>`;
  $('inviteOutput').scrollIntoView({behavior:'smooth',block:'nearest'});
}
async function regenerateInvite(id,button){
  const contact=state.contacts.find(c=>String(c.id)===String(id));
  if(!contact)return;
  if(button)button.disabled=true;
  const token=randomToken();
  const inviteUrl=`${location.origin}${location.pathname}?invite=${token}`;
  try{
    if(realMode){
      if(!session)throw new Error('Entra primeiro com o teu email.');
      const updated=await api(`/rest/v1/contacts?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(session.user.id)}`,{
        method:'PATCH',
        headers:{Prefer:'return=representation'},
        body:JSON.stringify({consent_token_hash:await sha256(token),consent_status:'pending'})
      });
      if(!Array.isArray(updated)||updated.length!==1)throw new Error('Não foi possível gerar um novo convite para esta pessoa.');
      await loadReal();
    }else{
      contact.consent_status='pending';saveDemo();
    }
    render();
    await showInvite(inviteUrl);
  }catch(e){
    alert(/sessão expirou|Entra primeiro/.test(e.message)?e.message:'Não foi possível gerar um novo convite. Verifica a ligação e tenta outra vez.');
    render();
  }
}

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
async function enablePush(kind,pushToken=null){
  if(!realMode)throw new Error('Na demonstração não há notificações reais.');
  if(!pushSupported()){
    if(isIOS()&&!isStandalone())throw new Error('No iPhone, adiciona primeiro o «Estou bem» ao ecrã principal e abre-o por esse ícone.');
    throw new Error('Este browser não aceita notificações. Tenta no Chrome (Android) ou adiciona ao ecrã principal (iPhone).');
  }
  if(kind==='user'&&!session)throw new Error('Entra primeiro com o teu email.');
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
  if(kind==='contact')await pushApi({action:'subscribe-contact',pushToken,subscription:subscription.toJSON()});
  else await pushApi({action:'subscribe-user',subscription:subscription.toJSON()},true);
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
  try{await enablePush('user');$('pushStatus').textContent='Notificações ativas neste telemóvel. Envia um teste para confirmares.';}
  catch(e){$('pushStatus').textContent=e.message}
  pushUiBusy=false;refreshPushUI();
};
$('testPushButton').onclick=async()=>{
  $('testPushButton').disabled=true;
  try{await pushApi({action:'test'},true);$('pushStatus').textContent='Teste enviado. Deve aparecer já neste telemóvel.';}
  catch(e){$('pushStatus').textContent=e.message}
  $('testPushButton').disabled=false;
};

async function handleInvite(){
  const token=new URLSearchParams(location.search).get('invite'); if(!token)return;
  const panel=$('invitePanel');panel.classList.remove('hidden');
  panel.innerHTML=`<strong>Convite de pessoa de confiança</strong><p>Alguém quer que recebas um aviso discreto se não confirmar que está bem. Só recebes avisos se aceitares. Podes pedir para seres removido/a a qualquer momento.</p>${isIOS()&&!isStandalone()?'<p><strong>iPhone:</strong> antes de aceitares, adiciona o «Estou bem» ao ecrã principal (Partilhar → “Adicionar ao ecrã principal”), abre-o por esse ícone e volta a abrir este convite. Só assim consegues ativar as notificações.</p>':''}<button id="acceptInvite" type="button">Aceito receber avisos</button> <button id="declineInvite" class="secondary" type="button">Não aceito</button>`;
  const answer=async accepted=>{
    if(!realMode){panel.innerHTML='<strong>Demonstração:</strong> nenhum consentimento foi registado e nenhum alerta real será enviado.';return;}
    try{
      const result=await api('/rest/v1/rpc/respond_contact_invite',{method:'POST',body:JSON.stringify({invite_token:token,accepted})});
      history.replaceState(null,'',location.pathname);
      if(result?.ok===false){panel.innerHTML='<strong>Este convite já foi usado ou já não é válido.</strong> Pede um novo convite a quem te convidou.';return;}
      if(!accepted){panel.innerHTML='<strong>Convite recusado.</strong> Não receberás avisos.';return;}
      const pushToken=result?.push_token;
      panel.innerHTML=`<strong>Obrigado.</strong> Aceitaste receber avisos.
        <p>Para receberes os avisos neste telemóvel, ativa as notificações agora${pushToken?' (o botão funciona durante 30 minutos)':''}. No iPhone, adiciona primeiro o «Estou bem» ao ecrã principal e abre-o por esse ícone.</p>
        <div class="button-row"><button id="enableContactPush" type="button">Ativar notificações neste telemóvel</button></div>
        <p id="contactPushStatus" class="muted" role="status" aria-live="polite"></p>`;
      $('enableContactPush').onclick=async()=>{
        $('enableContactPush').disabled=true;
        $('contactPushStatus').textContent='A ativar… aceita o pedido de permissão do telemóvel.';
        try{
          await enablePush('contact',pushToken);
          panel.innerHTML='<strong>Obrigado.</strong> Aceitaste receber avisos e as notificações estão ativas neste telemóvel.';
        }catch(e){
          $('contactPushStatus').textContent=e.message;
          $('enableContactPush').disabled=false;
        }
      };
    }
    catch(e){panel.textContent=e.message}
  };
  $('acceptInvite').onclick=()=>answer(true);$('declineInvite').onclick=()=>answer(false);
}

(async()=>{try{await handleAuthCallback();await ensureFreshSession();await loadReal();}catch(e){console.error(e)}render();handleInvite();setInterval(async()=>{await ensureFreshSession();render();},60000);})();
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
