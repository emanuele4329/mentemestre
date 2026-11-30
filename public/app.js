const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const MODES={infiltrado:'O Infiltrado',mente:'Leia Minha Mente',interrogatorio:'Interrogatório',desafio:'Desafio Mental',duelo:'Duelo de Mentes'};
let token=localStorage.getItem('mm_token'),user=JSON.parse(localStorage.getItem('mm_user')||'null'),socket=null,currentRoom=null,privateGame={},selectedAvatar='jade';
const THEMES=['neon','cosmos','floresta','sunset','candy'];
async function api(url,opts={}){const res=await fetch(url,{...opts,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(opts.headers||{})}});const data=await res.json().catch(()=>({}));if(!res.ok){const err=Error(data.error||'Algo deu errado.');err.status=res.status;throw err;}return data;}
function toast(msg){const el=$('#toast');el.textContent=msg;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2600)}
function setUser(u,t=token){user=u;token=t;localStorage.setItem('mm_user',JSON.stringify(u));if(t)localStorage.setItem('mm_token',t);renderAccount();resumeButton();}
function renderAccount(){const area=$('#account-area');if(!user){area.innerHTML='<button class="button ghost" id="login-open">Entrar</button><button class="button primary" id="register-open">Criar conta <span>↗</span></button>';$('#admin-nav').classList.add('hidden');$('#login-open').onclick=()=>authModal('login');$('#register-open').onclick=()=>authModal('register');resumeButton();return;}area.innerHTML=`<button class="button ghost" id="profile-open">${stone(user.avatar)} ${escapeHtml(user.nickname)}</button><button class="button ghost" id="logout">Sair</button>`;$('#admin-nav').classList.toggle('hidden',user.role!=='admin');$('#logout').onclick=()=>{localStorage.removeItem('mm_token');localStorage.removeItem('mm_user');socket?.disconnect();currentRoom=null;token=null;user=null;renderAccount();loadDaily();showView('home');toast('Você saiu da conta.');};$('#profile-open').onclick=profileModal;}
function escapeHtml(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function showView(name){for(const tab of $$('.navlink[data-view]'))tab.setAttribute('aria-current',tab.dataset.view===name?'page':'false');if(name!=='room')document.body.dataset.theme='neon';$$('.view').forEach(x=>x.classList.add('hidden'));$(`#${name}-view`).classList.remove('hidden');if(name==='ranking')loadRanking();if(name==='admin')loadAdmin();window.scrollTo({top:0,behavior:'smooth'});}
function modal(title,subtitle,body){$('#modal-root').innerHTML=`<div class="modal-backdrop"><div class="modal"><button class="modal-close" aria-label="Fechar">×</button><h2>${title}</h2><p>${subtitle}</p>${body}</div></div>`;$('.modal-close').onclick=()=>$('#modal-root').innerHTML='';$('.modal-backdrop').onclick=e=>{if(e.target.classList.contains('modal-backdrop'))$('#modal-root').innerHTML='';};}
function authModal(kind){const reg=kind==='register';if(reg)selectedAvatar='jade';modal(reg?'Sua próxima partida começa aqui':'Que bom ter você de volta',reg?'Crie seu perfil para jogar com a galera.':'Entre na sua conta e volte para a sala.',`<form id="auth-form">${reg?`<input class="field" name="nickname" placeholder="Seu apelido" minlength="2" maxlength="20" required><div class="avatar-picker">${stones.map((a,i)=>`<button type="button" class="avatar-choice ${i===0?'selected':''}" data-avatar="${a}" aria-label="${a}">${stone(a)}</button>`).join('')}</div>`:''}<input class="field" name="email" type="email" placeholder="Seu e-mail" required><input class="field" name="password" type="password" placeholder="Senha${reg?' (mínimo 8 caracteres)':''}" minlength="${reg?8:1}" required><div class="error-text" id="form-error"></div><button class="button primary">${reg?'Criar minha conta':'Entrar'}</button></form><p style="margin:14px 0 0;text-align:center">${reg?'Já tem conta? <a href="#" id="switch-auth">Entrar</a>':'Ainda não tem conta? <a href="#" id="switch-auth">Criar perfil</a>'}</p>`);$$('.avatar-choice').forEach(b=>b.onclick=()=>{$$('.avatar-choice').forEach(x=>x.classList.remove('selected'));b.classList.add('selected');selectedAvatar=b.dataset.avatar;});$('#switch-auth').onclick=e=>{e.preventDefault();authModal(reg?'login':'register');};$('#auth-form').onsubmit=async e=>{e.preventDefault();const form=new FormData(e.target),payload=Object.fromEntries(form);if(reg)payload.avatar=selectedAvatar;try{const d=await api(reg?'/api/auth/register':'/api/auth/login',{method:'POST',body:JSON.stringify(payload)});setUser(d.user,d.token);$('#modal-root').innerHTML='';connectSocket();loadDaily();if(initialCode)joinRoom(initialCode);toast(`Olá, ${d.user.nickname}!`);}catch(err){$('#form-error').textContent=err.message;}};}
function requireUser(){if(user)return true;authModal('register');return false;}
function connectSocket(){if(!token||!window.io)return;if(socket)socket.disconnect();socket=io({auth:{token}});socket.on('connect',()=>{if(currentRoom)socket.emit('room:join',currentRoom.code,ack=>{if(!ack.error&&ack.room){currentRoom=ack.room;renderRoom();}});});socket.on('connect_error',e=>toast(e.message));socket.on('room:update',r=>{if(currentRoom?.code===r.code){currentRoom=r;renderRoom();}});socket.on('game:private',d=>{privateGame=d;renderRoom();});}
function setupRoom(mode='infiltrado'){if(!requireUser())return;modal('Monte sua sala','Escolha o clima e as regras da próxima partida.',`<form id="setup-form"><label class="room-info">Tema da sala</label><select class="field" name="theme"><option value="neon">Neon</option><option value="cosmos">Cosmos</option><option value="floresta">Floresta</option><option value="sunset">Pôr do sol</option><option value="candy">Candy</option></select><label class="room-info">Rodadas</label><select class="field" name="rounds"><option value="1">1 rodada</option><option value="3" selected>3 rodadas</option><option value="5">5 rodadas</option></select><label class="toggle-line"><input type="checkbox" name="chaos" checked> Incluir Cartas de Caos</label><button class="button primary">Criar sala · ${escapeHtml(mode==='random'?'modo surpresa':MODES[mode])}</button></form>`);$('#setup-form').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);createRoom(mode==='random'?Object.keys(MODES)[Math.floor(Math.random()*Object.keys(MODES).length)]:mode,{theme:f.get('theme'),rounds:Number(f.get('rounds')),chaos:f.get('chaos')==='on'});};}
async function createRoom(mode='infiltrado',settings={}){if(!requireUser())return;try{const d=await api('/api/rooms',{method:'POST',body:JSON.stringify({mode,...settings})});currentRoom=d.room;$('#modal-root').innerHTML='';privateGame={};showView('room');renderRoom();connectSocket();}catch(e){toast(e.message);}}
async function joinRoom(code){
  if(!requireUser())return;
  try{
    const d=await api('/api/rooms/'+encodeURIComponent(code)+'/join',{method:'POST',body:'{}'});
    currentRoom=d.room;privateGame={};showView('room');renderRoom();connectSocket();
  }catch(err){
    if(err.status===404 && localStorage.getItem(savedRoomKey())===code){localStorage.removeItem(savedRoomKey());resumeButton();}
    toast(err.message);
  }
}
const stones=['jade','ambar','onix','rubi','perola','cobalto','cobre','ametista'];
const oldAvatars=['🦉','🦊','🐸','🐼','🐯','🐙','🦄','🐱'];
function stone(value){
  const index=stones.includes(value)?stones.indexOf(value):Math.max(0,oldAvatars.indexOf(value));
  return '<i aria-hidden="true" class="stone stone-'+index+'"></i>';
}
function savedRoomKey(){return 'mm_room_'+user?.id;}
function resumeButton(){
  const code=user && localStorage.getItem(savedRoomKey());
  const btn=$('#resume-room');
  btn.hidden=!code;
  if(code){btn.textContent='Voltar à sala '+code;btn.onclick=()=>{if(currentRoom?.code===code){showView('room');renderRoom();}else joinRoom(code);};}
}
function roundUI(r){
  const g=r.game, players=r.players, host=r.hostId===user.id;
  const name=id=>escapeHtml(players.find(p=>p.id===id)?.nickname || 'Jogador');
  const button=(event,label)=>'<button class="button primary" data-event="'+event+'">'+label+'</button>';
  const rules={duelo:'Cada pessoa envia um argumento. Leiam as ideias anônimas e votem. A mais votada vale 10 pontos. Em empate, cada líder recebe 5.',infiltrado:'Cada pessoa dá uma pista curta na sua vez. Depois, votem no suspeito. Um empate permite que o infiltrado escape.',mente:'Escrevam uma resposta e tentem adivinhar os autores. Cada acerto vale 5 pontos.',interrogatorio:'Respondam à pergunta e conversem. Quem criou a sala pode encerrar a rodada.',desafio:'A primeira resposta correta vale 10 pontos.'};
  if(r.status==='lobby')return '<details open><summary>Como jogar</summary><p>'+rules[r.mode]+'</p></details><h2>Mesa de '+escapeHtml(r.modeName)+'</h2><p>'+r.totalRounds+' rodada(s) · Até 12 pessoas</p>'+button('invite','Convite e QR')+' '+(host?button('game:start','Começar partida'):button('room:ready','Alternar pronto'));
  if(r.status==='finished'){
    const high=Math.max(...players.map(p=>p.score));
    return '<h2>'+players.filter(p=>p.score===high).map(p=>escapeHtml(p.nickname)).join(' e ')+' no topo</h2><p>'+high+' pontos · '+Object.keys(r.rematch).length+' de '+players.length+' querem revanche</p>'+button('same','Revanche neste modo')+' '+button('spin','Votar na roleta')+' '+button('card','Baixar cartão');
  }
  const parts=['<small>RODADA '+r.round+' / '+r.totalRounds+'</small><h2>'+escapeHtml(g.prompt)+'</h2>'];
  if(g.chaosCard)parts.push('<p class="chaos-card">Carta de Caos · '+escapeHtml(g.chaosCard)+'</p>');
  if(r.mode==='infiltrado'){
    parts.push('<p>'+(privateGame.role==='infiltrado'?'Você é o infiltrado. Disfarce com uma pista.':privateGame.secret?'Sua palavra · '+escapeHtml(privateGame.secret):'Recebendo seu papel…')+'</p>');
    parts.push(...g.messages.map(m=>'<blockquote><b>'+escapeHtml(m.nickname)+'</b> · '+escapeHtml(m.text)+'</blockquote>'));
    if(g.turn)parts.push('<p>Vez de '+name(g.turn)+' dar uma pista.</p>');
  }
  if(r.stage==='interview')parts.push(...g.messages.map(m=>'<blockquote>'+escapeHtml(m.nickname)+' · '+escapeHtml(m.text)+'</blockquote>'));
  if(['answers','duel','discussion','interview','question'].includes(r.stage)&&(!g.turn||g.turn===user.id)){
    parts.push('<form class="game-input" id="submit-form"><input name="text" class="field" required maxlength="'+(g.turn?80:280)+'" aria-label="Sua resposta" placeholder="'+(g.turn?'Sua pista curta…':'Sua resposta…')+'"><button class="button primary">Enviar</button></form>');
    if(host&&['question','interview'].includes(r.stage))parts.push(button('game:reveal','Encerrar rodada'));
  }
  if(r.stage==='voting'){
    parts.push('<small>'+g.voteCount+' de '+players.length+' votos registrados</small>');
    parts.push('<h3>'+ (r.mode==='duelo'?'Qual ideia convenceu você?':'Quem é o infiltrado?')+'</h3>');
    if(r.mode==='duelo')parts.push(...g.ideas.map((idea,i)=>'<article class="guess-card"><b>Ideia '+String.fromCharCode(65+i)+'</b><p>'+escapeHtml(idea.text)+'</p><button class="button ghost" data-idea="'+i+'">Votar nesta ideia</button></article>'));
    else parts.push(...players.filter(p=>p.id!==user.id).map(p=>'<button class="button ghost" data-vote="'+p.id+'">'+name(p.id)+'</button>'));
  }
  if(r.stage==='guessing')parts.push(...g.anonymousAnswers.map(a=>'<article class="guess-card"><p>Quem escreveu “'+escapeHtml(a.text)+'”?</p>'+(g.guesses?.[user.id]?.[a.key]?'Palpite registrado':players.map(p=>'<button class="button ghost" data-answer="'+a.key+'" data-player="'+p.id+'">'+name(p.id)+'</button>').join(' '))+'</article>'));
  if(r.stage==='reveal'){
    const a=g.answer;
    if(r.mode==='duelo')parts.push(...a.results.map((x,i)=>'<blockquote>Ideia '+String.fromCharCode(65+i)+' · '+name(x.author)+' · '+x.votes+' voto(s)<p>'+escapeHtml(x.text)+'</p></blockquote>'));
    else if(r.mode==='infiltrado')parts.push('<p>'+name(a.infiltratorId)+(a.caught?' foi descoberto!':' escapou!')+' Palavra · '+escapeHtml(a.secret)+'</p>');
    else if(r.mode==='mente')parts.push(...Object.entries(a.submissions).map(([id,answer])=>'<blockquote>'+name(Number(id))+' · '+escapeHtml(answer)+'</blockquote>'));
    else parts.push('<p>'+escapeHtml(a||'Rodada encerrada')+'</p>');
    if(host)parts.push(button('game:next',r.round===r.totalRounds?'Ver placar final':'Próxima rodada'));
  }
  return parts.join('');
}
function renderRoom(){
  const r=currentRoom;
  if(!r||!user)return;
  localStorage.setItem(savedRoomKey(),r.code);resumeButton();
  if(!$('#room-view').classList.contains('hidden')) document.body.dataset.theme=r.theme;
  const el=$('#room-content'), field=el.querySelector('[name=text]');
  const draft=field?.value, focused=field===document.activeElement;
  const key=[r.code,r.round,r.stage].join('-');
  const oldKey=el.dataset.key;el.dataset.key=key;
  el.innerHTML='<div class="room-heading"><h2>'+escapeHtml(r.modeName)+'</h2><span class="room-code">'+r.code+'</span></div><div class="room-layout"><div class="room-main">'+roundUI(r)+'</div><aside class="room-side"><h3>Pessoas na sala</h3>'+r.players.map(p=>'<div class="player-item">'+stone(p.avatar)+'<span class="player-name">'+escapeHtml(p.nickname)+(r.status==='lobby'&&p.ready?' · pronto':'')+'</span>'+p.score+' pts</div>').join('')+'<button class="button ghost" id="leave-room">Sair da sala</button></aside></div>';
  const send=(event,data)=>socket.emit(event,data,ack=>{if(ack?.error)toast(ack.error);else if(event==='game:vote')toast('Voto registrado');});
  el.onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    const d=b.dataset;
    if(d.idea!==undefined)return send('game:vote',{idea:Number(d.idea)});
    if(d.vote)return send('game:vote',{playerId:d.vote});
    if(d.answer)return send('game:guess_author',{answerKey:d.answer,playerId:d.player});
    if(d.event==='invite')return inviteModal(r.code);
    if(d.event==='card')return downloadRecap(r);
    if(['same','spin'].includes(d.event))return send('room:rematch',d.event);
    if(d.event)return send(d.event,{});
  };
  const form=$('#submit-form');
  if(form){
    if(oldKey===key&&draft){form.elements.text.value=draft;if(focused)form.elements.text.focus();}
    form.onsubmit=e=>{e.preventDefault();const input=form.elements.text;socket.emit('game:submit',{text:input.value},ack=>{if(ack.error)return toast(ack.error);const current=$('#submit-form');if(current)current.elements.text.value='';toast('Recebido');});};
  }
  $('#leave-room').onclick=async()=>{try{await api('/api/rooms/'+r.code+'/leave',{method:'POST',body:'{}'});localStorage.removeItem(savedRoomKey());currentRoom=null;privateGame={};socket.disconnect();resumeButton();showView('home');}catch(err){toast(err.message);}};
}
function showRoomOnly(){$$('.view').forEach(x=>x.classList.add('hidden'));$('#room-view').classList.remove('hidden');}
async function loadRanking(){const el=$('#leaderboard');el.innerHTML='<div class="loading">Carregando ranking…</div>';try{const d=await api('/api/leaderboard');el.innerHTML=d.users.length?d.users.map((u,i)=>`<div class="rank-row"><div class="rank-num">${String(i+1).padStart(2,'0')}</div><div class="rank-person"><span class="rank-avatar">${stone(u.avatar)}</span><div><b>${escapeHtml(u.nickname)}${u.id===user?.id?' · você':''}</b><small>${u.games} partidas · ${u.wins} vitórias</small></div></div><div class="rank-stat">${u.xp} XP<small>experiência</small></div><div class="rank-stat">Nível ${Math.floor(u.xp/100)+1}<small>em evolução</small></div></div>`).join(''):'<div class="empty">O ranking começa com a primeira partida. Chame seus amigos!</div>';}catch(e){el.innerHTML=`<div class="empty">${escapeHtml(e.message)}</div>`;}}
async function loadAdmin(){const el=$('#admin-content');if(!user||user.role!=='admin'){el.innerHTML='<div class="panel empty">Acesso restrito.</div>';return;}try{const [d,ud]=await Promise.all([api('/api/admin/overview'),api('/api/admin/users')]);el.innerHTML=`<div class="admin-stats"><div class="stat-card"><small>Contas criadas</small><b>${d.users}</b></div><div class="stat-card"><small>Partidas finalizadas</small><b>${d.games}</b></div><div class="stat-card"><small>Salas ativas</small><b>${d.rooms}</b></div></div><div class="panel"><h3>Atividade recente</h3>${d.recent.length?d.recent.map(x=>`<div class="player-item"><span class="player-name">${escapeHtml(x.nickname)} · ${escapeHtml(MODES[x.mode]||x.mode)}</span><span class="score-tag">${x.points} pts</span></div>`).join(''):'<div class="empty">Nenhuma partida registrada ainda.</div>'}</div><div class="panel" style="margin-top:14px"><h3>Contas da plataforma</h3>${ud.users.map(x=>`<div class="player-item"><span class="player-name">${stone(x.avatar)} ${escapeHtml(x.nickname)} <small style="color:var(--muted)">${escapeHtml(x.email)}</small></span><span class="host-tag">${escapeHtml(x.role)}</span>${x.id!==user.id?`<button class="button ghost role-btn" data-id="${x.id}" data-role="${x.role==='admin'?'player':'admin'}">${x.role==='admin'?'Remover admin':'Tornar admin'}</button>`:''}</div>`).join('')}</div>`;$$('.role-btn').forEach(b=>b.onclick=async()=>{try{await api(`/api/admin/users/${b.dataset.id}/role`,{method:'PATCH',body:JSON.stringify({role:b.dataset.role})});loadAdmin();}catch(err){toast(err.message);}});}catch(e){el.innerHTML=`<div class="panel empty">${escapeHtml(e.message)}</div>`;}}
async function profileModal(){if(!user)return;selectedAvatar=user.avatar;modal('Seu perfil','Personalize como você aparece nas partidas.',`<form id="profile-form"><input class="field" name="nickname" value="${escapeHtml(user.nickname)}" minlength="2" maxlength="20" required><div class="avatar-picker">${stones.map(a=>`<button type="button" class="avatar-choice ${a===selectedAvatar?'selected':''}" data-avatar="${a}" aria-label="${a}">${stone(a)}</button>`).join('')}</div><div class="room-info">${user.xp||0} XP · ${user.wins||0} vitórias · Nível ${Math.floor((user.xp||0)/100)+1}</div><div id="achievement-list" class="badge-list">Carregando conquistas…</div><div class="error-text" id="form-error"></div><button class="button primary">Salvar perfil</button></form>`);$$('.avatar-choice').forEach(b=>b.onclick=()=>{$$('.avatar-choice').forEach(x=>x.classList.remove('selected'));b.classList.add('selected');selectedAvatar=b.dataset.avatar;});api('/api/achievements').then(d=>{$('#achievement-list').innerHTML=d.achievements.map(a=>`<span class="badge-chip ${a.unlocked?'unlocked':''}">${a.unlocked?'◆':'◇'} ${a.unlocked?escapeHtml(a.title):'Conquista secreta'}</span>`).join('');}).catch(()=>{});$('#profile-form').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/me',{method:'PATCH',body:JSON.stringify({nickname:new FormData(e.target).get('nickname'),avatar:selectedAvatar})});setUser({...user,...d.user});$('#modal-root').innerHTML='';toast('Perfil atualizado.');}catch(err){$('#form-error').textContent=err.message;}};}
async function loadDaily(){try{if(!user){$('#daily-prompt').textContent='Entre na sua conta para responder e ganhar XP.';$('#daily-note').innerHTML='<button class="button ghost" id="daily-login">Entrar para participar</button>';$('#daily-login').onclick=()=>authModal('login');$('#daily-form').classList.add('hidden');return;}const d=await api('/api/daily');$('#daily-prompt').textContent=d.prompt;if(d.completed){$('#daily-form').classList.add('hidden');$('#daily-note').textContent='Missão concluída! Sua resposta: '+d.answer;return;}$('#daily-note').textContent='';$('#daily-form').classList.remove('hidden');$('#daily-form').onsubmit=async e=>{e.preventDefault();try{const result=await api('/api/daily',{method:'POST',body:JSON.stringify({answer:new FormData(e.target).get('answer')})});$('#daily-form').classList.add('hidden');$('#daily-note').textContent=`Missão concluída! Você ganhou ${result.reward} XP.`;user.xp=(user.xp||0)+result.reward;localStorage.setItem('mm_user',JSON.stringify(user));}catch(err){toast(err.message);}};}catch(e){$('#daily-prompt').textContent='Entre para ver a missão de hoje.';}}
async function inviteModal(code){const invite=`${location.origin}/?sala=${code}`;modal('Convide a galera',`Código da sala: ${code}`,`<div class="qr-wrap"><img id="room-qr" alt="QR code para entrar na sala"><div class="room-code">${code}</div><p class="room-info">Escaneie o código ou compartilhe o link.</p><button class="button primary" id="copy-invite">Copiar link</button><button class="button ghost" id="native-share">Compartilhar</button></div>`);try{const data=await api(`/api/rooms/${code}/qr`);$('#room-qr').src=data.dataUrl;}catch(e){toast(e.message);}$('#copy-invite').onclick=async()=>{await navigator.clipboard?.writeText(invite);toast('Link copiado!');};$('#native-share').onclick=async()=>{if(navigator.share)await navigator.share({title:'MENTE MESTRA',text:'Vem jogar comigo!',url:invite});else{await navigator.clipboard?.writeText(invite);toast('Link copiado!');}};}
function downloadRecap(r){const winner=[...r.players].sort((a,b)=>b.score-a.score)[0];const leaders=r.players.filter(p=>p.score===winner.score);const text=`MENTE MESTRA · ${r.modeName}\nVencedor(a): ${winner?.nickname||'—'} · ${winner?.score||0} pontos\nJogadores: ${r.players.map(p=>p.nickname).join(', ')}\nJogue com a gente!`;const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#171936"/><stop offset="1" stop-color="#553a8e"/></linearGradient></defs><rect width="1080" height="1350" rx="48" fill="url(#g)"/><text x="80" y="130" fill="#b9a5ff" font-size="32" font-family="Arial" letter-spacing="8">MENTE MESTRA</text><text x="80" y="390" fill="white" font-size="58" font-family="Arial">${escapeHtml(r.modeName)}</text><text x="80" y="590" fill="#9ce9df" font-size="38" font-family="Arial">${leaders.length>1?'EMPATE NA MESA':'VITÓRIA NA MESA'}</text><text x="80" y="700" fill="white" font-size="68" font-family="Arial">${escapeHtml(leaders.length>1?leaders.length+' pessoas no topo':winner.nickname)}</text><text x="80" y="790" fill="#d6caff" font-size="40" font-family="Arial">${winner?.score||0} pontos · ${r.players.length} jogadores</text><text x="80" y="1200" fill="#b9a5ff" font-size="30" font-family="Arial">Boas partidas viram boas histórias.</text></svg>`;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));a.download='mente-mestra-partida.svg';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);toast('Cartão salvo para compartilhar.');}
$$('.navlink').forEach(b=>b.onclick=()=>showView(b.dataset.view==='home'?'home':b.dataset.view));$('#login-open').onclick=()=>authModal('login');$('#register-open').onclick=()=>authModal('register');$('#create-room').onclick=()=>setupRoom();$('#roulette').onclick=()=>setupRoom('random');$('#join-room').onclick=()=>joinRoom($('#join-code').value.trim().toUpperCase());$('#join-code').oninput=e=>e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'');$$('.game-card').forEach(b=>b.onclick=()=>setupRoom(b.dataset.mode));$$('[data-view="ranking"]').forEach(b=>b.onclick=()=>showView('ranking'));if(user){renderAccount();connectSocket();}else renderAccount();loadDaily();const initialCode=new URLSearchParams(location.search).get('sala');if(initialCode&&user)joinRoom(initialCode);else if(initialCode&&!user){authModal('login');$('#join-code').value=initialCode;}

resumeButton();
