require('dotenv').config();
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const Database = require('better-sqlite3');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.ALLOWED_ORIGIN || '*', methods: ['GET','POST'] } });
const PORT = Number(process.env.PORT) || 3000;
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) { console.error('Defina JWT_SECRET com pelo menos 24 caracteres.'); process.exit(1); }
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'mente-mestra.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
 nickname TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '🦉', role TEXT NOT NULL DEFAULT 'player',
 xp INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS game_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, room_code TEXT NOT NULL, mode TEXT NOT NULL,
 user_id INTEGER NOT NULL REFERENCES users(id), points INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_history_user ON game_history(user_id);
CREATE TABLE IF NOT EXISTS daily_completions (user_id INTEGER NOT NULL REFERENCES users(id), day TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY(user_id,day));
CREATE TABLE IF NOT EXISTS achievements (user_id INTEGER NOT NULL REFERENCES users(id), key TEXT NOT NULL, unlocked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id,key));
`);
const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || '';
if (adminEmail && adminPassword && adminPassword.length >= 10 && !db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail)) {
  db.prepare('INSERT INTO users(email,password_hash,nickname,avatar,role) VALUES(?,?,?,?,?)').run(adminEmail, bcrypt.hashSync(adminPassword, 12), 'Admin Mente Mestra', '👑', 'admin');
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || true }));
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));
const rate = new Map();
function limiter(req,res,next) { const key=req.ip+req.path, now=Date.now(), item=rate.get(key)||{n:0,t:now}; if(now-item.t>60000){item.n=0;item.t=now;} item.n++;rate.set(key,item);if(item.n>35)return res.status(429).json({error:'Muitas tentativas. Aguarde um minuto.'});next(); }
function tokenFor(user){return jwt.sign({id:user.id},SECRET,{expiresIn:'14d'});}
function auth(req,res,next){try{const h=req.headers.authorization||'';const t=h.startsWith('Bearer ')?h.slice(7):'';const p=jwt.verify(t,SECRET);const user=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users WHERE id=?').get(p.id);if(!user)return res.status(401).json({error:'Sessão inválida.'});req.user=user;next();}catch{return res.status(401).json({error:'Entre novamente para continuar.'});}}
function publicUser(u){return {id:u.id,nickname:u.nickname,avatar:u.avatar,xp:u.xp,wins:u.wins,games:u.games,role:u.role};}
const modes=['infiltrado','mente','interrogatorio','desafio','duelo'];
const modeNames={infiltrado:'O Infiltrado',mente:'Leia Minha Mente',interrogatorio:'Interrogatório',desafio:'Desafio Mental',duelo:'Duelo de Mentes'};
const themes=['neon','cosmos','floresta','sunset','candy'];
const chaosCards=['Responda usando só cinco palavras.','Inclua um emoji em cada resposta.','Defenda sua ideia como se fosse um discurso épico.','Use uma comparação bem inesperada.','Faça sua resposta rimar.'];
const dailyPrompts=['Qual invenção deixaria sua rotina muito mais divertida?','Que personagem fictício seria seu melhor amigo?','Se pudesse dominar uma habilidade em um dia, qual seria?','Qual seria o nome de uma banda formada pelos seus amigos?','Que regra maluca você criaria para um dia perfeito?','Qual comida merecia ganhar um feriado?','Se seu grupo fosse uma equipe, qual seria o nome?'];
const achievementsList=[{key:'first_game',title:'Primeira jogada',icon:'🎮',test:u=>u.games>=1},{key:'first_win',title:'Vitória inaugural',icon:'🏆',test:u=>u.wins>=1},{key:'ten_games',title:'Viciado em diversão',icon:'🔥',test:u=>u.games>=10},{key:'xp_1000',title:'Mente lendária',icon:'🧠',test:u=>u.xp>=1000}];
function dailyInfo(){const day=new Date().toISOString().slice(0,10),days=Math.floor(Date.parse(day+'T00:00:00Z')/86400000);return {day,prompt:dailyPrompts[days%dailyPrompts.length]};}
app.get('/api/health',(req,res)=>res.json({ok:true,service:'Mente Mestra',time:new Date().toISOString()}));
app.post('/api/auth/register',limiter,async(req,res)=>{const email=String(req.body.email||'').trim().toLowerCase(), password=String(req.body.password||''), nickname=String(req.body.nickname||'').trim(), avatar=String(req.body.avatar||'🦉');if(!/^\S+@\S+\.\S+$/.test(email)||email.length>180)return res.status(400).json({error:'Informe um e-mail válido.'});if(password.length<8||password.length>100)return res.status(400).json({error:'A senha precisa ter entre 8 e 100 caracteres.'});if(nickname.length<2||nickname.length>20)return res.status(400).json({error:'O apelido precisa ter de 2 a 20 caracteres.'});try{const result=db.prepare('INSERT INTO users(email,password_hash,nickname,avatar) VALUES(?,?,?,?)').run(email,await bcrypt.hash(password,12),nickname,avatar.slice(0,8));const user=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users WHERE id=?').get(result.lastInsertRowid);res.status(201).json({token:tokenFor(user),user});}catch(e){if(String(e.code)==='SQLITE_CONSTRAINT_UNIQUE')return res.status(409).json({error:'Este e-mail já tem uma conta.'});res.status(500).json({error:'Não foi possível criar sua conta.'});}});
app.post('/api/auth/login',limiter,async(req,res)=>{const email=String(req.body.email||'').trim().toLowerCase(),password=String(req.body.password||'');const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);if(!user||!(await bcrypt.compare(password,user.password_hash)))return res.status(401).json({error:'E-mail ou senha incorretos.'});const safe=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users WHERE id=?').get(user.id);res.json({token:tokenFor(user),user:safe});});
app.get('/api/me',auth,(req,res)=>res.json({user:req.user}));
app.patch('/api/me',auth,(req,res)=>{const nickname=String(req.body.nickname||'').trim(),avatar=String(req.body.avatar||'🦉');if(nickname.length<2||nickname.length>20)return res.status(400).json({error:'Apelido precisa ter de 2 a 20 caracteres.'});db.prepare('UPDATE users SET nickname=?,avatar=? WHERE id=?').run(nickname,avatar.slice(0,8),req.user.id);
  for(const room of rooms.values()){
    const player=room.players.find(member=>member.id===req.user.id);
    if(player){
      player.nickname=nickname;
      player.avatar=avatar.slice(0,8);
      broadcast(room);
    }
  }
  res.json({user:db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games FROM users WHERE id=?').get(req.user.id)});});
app.get('/api/daily',auth,(req,res)=>{const d=dailyInfo(),done=db.prepare('SELECT answer FROM daily_completions WHERE user_id=? AND day=?').get(req.user.id,d.day);res.json({...d,completed:!!done,answer:done?.answer||null});});
app.post('/api/daily',auth,(req,res)=>{const d=dailyInfo(),answer=String(req.body.answer||'').trim().slice(0,280);if(answer.length<2)return res.status(400).json({error:'Escreva uma resposta um pouquinho maior.'});try{db.prepare('INSERT INTO daily_completions(user_id,day,answer) VALUES(?,?,?)').run(req.user.id,d.day,answer);db.prepare('UPDATE users SET xp=xp+20 WHERE id=?').run(req.user.id);res.json({ok:true,reward:20});}catch{res.status(409).json({error:'Você já concluiu a missão de hoje.'});}});
app.get('/api/achievements',auth,(req,res)=>{const u=db.prepare('SELECT games,wins,xp FROM users WHERE id=?').get(req.user.id);const unlocked=new Set(db.prepare('SELECT key FROM achievements WHERE user_id=?').all(req.user.id).map(x=>x.key));const badges=achievementsList.map(a=>{const isUnlocked=a.test(u);if(isUnlocked&&!unlocked.has(a.key)){db.prepare('INSERT OR IGNORE INTO achievements(user_id,key) VALUES(?,?)').run(req.user.id,a.key);unlocked.add(a.key);}return {key:a.key,title:a.title,icon:a.icon,unlocked:unlocked.has(a.key)};});res.json({achievements:badges});});
app.get('/api/leaderboard',(req,res)=>{const users=db.prepare('SELECT id,nickname,avatar,xp,wins,games FROM users ORDER BY xp DESC,wins DESC LIMIT 50').all();res.json({users});});
const rooms=new Map();
function code(){let c;do{c=Math.random().toString(36).slice(2,7).toUpperCase();}while(rooms.has(c));return c;}
function roomPublic(r) {
  const game = {...r.game, voteCount:Object.keys(r.game.votes || {}).length};
  for (const field of ['secret','infiltratorId','answerIds','authors','votes']) delete game[field];
  if (r.mode === 'duelo' || (r.mode === 'mente' && r.stage !== 'reveal')) delete game.submissions;
  return {
    code:r.code, hostId:r.hostId, mode:r.mode, modeName:modeNames[r.mode], settings:r.settings,
    status:r.status, stage:r.stage, round:r.round, totalRounds:r.settings.rounds, theme:r.settings.theme,
    rematch:r.rematch || {}, game,
    players:r.players.map(({id,nickname,avatar,score,ready})=>({id,nickname,avatar,score,ready}))
  };
}
function broadcast(r){io.to(r.code).emit('room:update',roomPublic(r));}
function getRoomForSocket(socket){const c=socket.data.room, r=rooms.get(c);if(!r||!r.players.some(p=>p.id===socket.user.id))throw new Error('Você não está nesta sala.');return r;}
app.post('/api/rooms',auth,(req,res)=>{const mode=String(req.body.mode||'infiltrado');if(!modes.includes(mode))return res.status(400).json({error:'Modo de jogo inválido.'});const settings={rounds:Math.max(1,Math.min(5,Number(req.body.rounds)||3)),theme:themes.includes(req.body.theme)?req.body.theme:'neon',chaos:req.body.chaos!==false};const r={code:code(),hostId:req.user.id,mode,settings,status:'lobby',stage:'lobby',round:1,players:[{...publicUser(req.user),score:0,ready:true,socketId:null}],game:{messages:[],submissions:{},votes:{},prompt:null,answer:null,endsAt:null}};rooms.set(r.code,r);res.status(201).json({room:roomPublic(r)});});
app.post('/api/rooms/:code/join',auth,(req,res)=>{const r=rooms.get(req.params.code.toUpperCase());if(!r)return res.status(404).json({error:'Sala não encontrada. Confira o código.'});let p=r.players.find(x=>x.id===req.user.id);if(!p){if(r.status!=='lobby')return res.status(409).json({error:'A partida já começou.'});if(r.players.length>=12)return res.status(409).json({error:'A sala está cheia (máximo 12).'});p={...publicUser(req.user),score:0,ready:false,socketId:null};r.players.push(p);}res.json({room:roomPublic(r)});});
app.get('/api/rooms/:code/qr',auth,async(req,res)=>{const r=rooms.get(req.params.code.toUpperCase());if(!r||!r.players.some(p=>p.id===req.user.id))return res.status(404).json({error:'Sala não encontrada.'});try{const url=`${req.protocol}://${req.get('host')}/?sala=${r.code}`;res.json({dataUrl:await QRCode.toDataURL(url,{width:256,margin:1,color:{dark:'#11172b',light:'#ffffff'}})});}catch{res.status(500).json({error:'Não foi possível gerar o QR code.'});}});
app.post('/api/rooms/:code/leave',auth,(req,res)=>{const r=rooms.get(req.params.code.toUpperCase());if(!r)return res.json({ok:true});if(!r.players.some(p=>p.id===req.user.id))return res.json({ok:true});r.players=r.players.filter(p=>p.id!==req.user.id);if(r.status==='playing'){r.status=r.stage='lobby';r.game={};r.round=1;r.players.forEach(p=>p.score=0);}if(r.rematch)delete r.rematch[req.user.id];if(!r.players.length){rooms.delete(r.code);}else{if(r.hostId===req.user.id)r.hostId=r.players[0].id;broadcast(r);}res.json({ok:true});});
app.get('/api/admin/overview',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});res.json({users:db.prepare('SELECT COUNT(*) n FROM users').get().n,games:db.prepare('SELECT COUNT(*) n FROM game_history').get().n,rooms:rooms.size,top:db.prepare('SELECT nickname,xp,wins,games FROM users ORDER BY xp DESC LIMIT 10').all(),recent:db.prepare('SELECT u.nickname,h.mode,h.points,h.created_at FROM game_history h JOIN users u ON u.id=h.user_id ORDER BY h.id DESC LIMIT 20').all()});});
app.get('/api/admin/users',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});res.json({users:db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users ORDER BY id DESC LIMIT 100').all()});});
app.patch('/api/admin/users/:id/role',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});const role=req.body.role;if(!['player','admin'].includes(role))return res.status(400).json({error:'Perfil inválido.'});if(Number(req.params.id)===req.user.id&&role!=='admin')return res.status(400).json({error:'Você não pode remover seu próprio acesso de administrador.'});db.prepare('UPDATE users SET role=? WHERE id=?').run(role,Number(req.params.id));res.json({ok:true});});

const prompts={infiltrado:['Qual lugar combina com férias perfeitas?','Que objeto você levaria para uma ilha deserta?','Qual comida representa uma festa?'],mente:['Qual seria o superpoder mais útil no dia a dia?','Que música todo mundo deveria conhecer?','Qual animal seria o melhor colega de trabalho?'],interrogatorio:['O que você faria se acordasse invisível por um dia?','Qual foi a desculpa mais criativa que você já deu?','Que talento secreto você gostaria de ter?'],desafio:['Quanto é 17 × 3?','Qual planeta é conhecido como planeta vermelho?','Quantos lados tem um hexágono?'],duelo:['Defenda: pizza com abacaxi é uma boa ideia.','Invente um slogan para uma máquina do tempo.','Convença a sala de que gatos seriam ótimos presidentes.']};
const words = [
  ['Lugares','Farol'], ['Lugares','Observatório'], ['Lugares','Feira'],
  ['Objetos','Bússola'], ['Objetos','Vitrola'], ['Objetos','Ampulheta'],
  ['Comidas','Pipoca'], ['Comidas','Brigadeiro'], ['Comidas','Tapioca'],
  ['Natureza','Cachoeira'], ['Natureza','Coral'], ['Natureza','Aurora']
];
function shuffled(items) {
  const copy = [...items];
  for (let i=copy.length-1; i>0; i--) {
    const j = Math.floor(Math.random()*(i+1));
    [copy[i],copy[j]]=[copy[j],copy[i]];
  }
  return copy;
}
function initRound(r) {
  r.stage = {infiltrado:'discussion',mente:'answers',interrogatorio:'interview',desafio:'question',duelo:'duel'}[r.mode];
  const questions=prompts[r.mode];
  const g=r.game={messages:[],submissions:{},votes:{},guesses:{},prompt:questions[(r.round-1)%questions.length],
    chaosCard:r.settings.chaos ? shuffled(chaosCards)[0] : null, answer:null};
  if(r.mode==='infiltrado'){
    if(!r.wordDeck?.length) r.wordDeck=shuffled(words);
    const [category,secret]=r.wordDeck.pop();
    g.secret=secret;
    g.infiltratorId=shuffled(r.players)[0].id;
    g.prompt='Categoria · '+category;
    g.turn=r.players[(r.round-1)%r.players.length].id;
  }
  for(const p of r.players){
    const spy=g.infiltratorId===p.id;
    io.sockets.sockets.get(p.socketId)?.emit('game:private',{role:spy?'infiltrado':'player',secret:spy?null:g.secret});
  }
}
function startGame(r) {
  if(r.players.length<2) throw Error('Convide mais uma pessoa.');
  r.status='playing'; r.round=1; r.rematch={};
  r.players.forEach(p=>{p.score=0;p.ready=false;});
  initRound(r); broadcast(r);
}
function finishBallot(r) {
  const g=r.game;
  const tally=Object.values(g.votes);
  const score=id=>tally.filter(v=>v===id).length;
  const max=Math.max(...r.players.map(p=>score(p.id)));
  const leaders=r.players.filter(p=>score(p.id)===max);
  if(r.mode==='infiltrado'){
    const caught=leaders.length===1 && leaders[0].id===g.infiltratorId;
    g.answer={caught,infiltratorId:g.infiltratorId,secret:g.secret};
    for(const p of r.players) if((p.id!==g.infiltratorId)===caught) p.score+=10;
  }else{
    g.answer={results:g.ideas.map((idea,i)=>({...idea,author:g.authors[i],votes:score(g.authors[i])}))};
    for(const p of leaders) p.score+=leaders.length===1?10:5;
  }
  r.stage='reveal';
}
function saveRound(r){const insert=db.prepare('INSERT INTO game_history(room_code,mode,user_id,points) VALUES(?,?,?,?)');const update=db.prepare('UPDATE users SET xp=xp+?,games=games+1,wins=wins+? WHERE id=?');const tx=db.transaction(()=>{for(const p of r.players){const pts=p.score;insert.run(r.code,r.mode,p.id,pts);update.run(Math.max(5,pts),pts>0?1:0,p.id);}for(const p of r.players){const u=db.prepare('SELECT games,wins,xp FROM users WHERE id=?').get(p.id);for(const a of achievementsList)if(a.test(u))db.prepare('INSERT OR IGNORE INTO achievements(user_id,key) VALUES(?,?)').run(p.id,a.key);}});tx();}
function maybeFinish(r){if(r.players.every(p=>r.game.submissions?.[p.id]!==undefined)){if(r.mode==='mente'){r.stage='guessing';r.game.answerIds=Object.keys(r.game.submissions).sort(()=>Math.random()-.5);r.game.anonymousAnswers=r.game.answerIds.map((id,i)=>({key:'a'+i,text:r.game.submissions[id]}));r.game.guesses={};}else{r.stage='reveal';r.game.answer=r.game.submissions;}}}
io.use((socket,next)=>{try{socket.user=jwt.verify(socket.handshake.auth?.token||'',SECRET);const u=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games FROM users WHERE id=?').get(socket.user.id);if(!u)return next(new Error('Sessão inválida.'));socket.user=u;next();}catch{next(new Error('Faça login para usar o modo multiplayer.'));}});
io.on('connection',socket=>{
 socket.on('room:join',(raw,ack=()=>{})=>{try{const c=String(raw||'').toUpperCase(),r=rooms.get(c);if(!r)throw new Error('Sala não encontrada.');const p=r.players.find(x=>x.id===socket.user.id);if(!p)throw new Error('Entre na sala primeiro.');if(p.socketId&&p.socketId!==socket.id){const old=io.sockets.sockets.get(p.socketId);if(old)old.leave(c);}p.socketId=socket.id;socket.data.room=c;socket.join(c);ack({ok:true,room:roomPublic(r)});socket.emit('game:private',{role:r.mode==='infiltrado'&&r.game.infiltratorId?(socket.user.id===r.game.infiltratorId?'infiltrado':'normal'):'player',secret:r.mode==='infiltrado'&&r.game.infiltratorId&&socket.user.id!==r.game.infiltratorId?r.game.secret:null});broadcast(r);}catch(e){ack({error:e.message});}});
 socket.on('room:ready',()=>{try{const r=getRoomForSocket(socket),p=r.players.find(x=>x.id===socket.user.id);p.ready=!p.ready;broadcast(r);}catch{}});
 socket.on('game:start',(_,ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode iniciar.');if(r.status!=='lobby')throw Error('A partida já começou.');startGame(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:submit',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.status!=='playing')throw new Error('A partida não está ativa.');const text=String(payload.text||'').trim().slice(0,280);if(!text)throw new Error('Escreva uma resposta antes de enviar.');if(['voting','guessing','reveal'].includes(r.stage))throw Error('O envio terminou.');
const g=r.game,id=socket.user.id;
if(r.mode==='infiltrado'){
  if(g.turn!==id || text.length>80) throw Error('Aguarde sua vez e use até 80 caracteres.');
  g.messages.push({from:id,nickname:socket.user.nickname,text});
  const order=r.players.map(p=>p.id);
  const next=order[(order.indexOf(id)+1)%order.length];
  if(g.messages.length===order.length){g.turn=null;r.stage='voting';}else g.turn=next;
  broadcast(r);return ack({ok:true});
}
if(r.mode==='duelo'){
  if(g.submissions[id])throw Error('Seu argumento já está na mesa.');
  g.submissions[id]=text;
  if(r.players.every(p=>g.submissions[p.id])){
    g.authors=shuffled(r.players.map(p=>p.id));
    g.ideas=g.authors.map(author=>({text:g.submissions[author]}));
    r.stage='voting';
  }
  broadcast(r);return ack({ok:true});
}
if(r.mode==='desafio'){const answers={'Quanto é 17 × 3?':'51','Qual planeta é conhecido como planeta vermelho?':'marte','Quantos lados tem um hexágono?':'6'};const correct=String(text).trim().toLowerCase()===answers[r.game.prompt];if(correct){r.players.find(p=>p.id===socket.user.id).score+=10;r.game.answer=text;r.stage='reveal';broadcast(r);ack({ok:true,correct:true});return;}}
if(r.mode==='mente'&&r.game.submissions[socket.user.id]!==undefined)throw new Error('Sua resposta já foi enviada.');r.game.submissions[socket.user.id]=text;if(r.mode==='interrogatorio'||r.mode==='infiltrado')r.game.messages.push({from:socket.user.id,nickname:socket.user.nickname,text,at:Date.now()});if(r.mode==='duelo'&&Object.keys(r.game.submissions).length>=2)r.stage='voting';if(r.mode==='mente')maybeFinish(r);broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:guess_author',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.mode!=='mente'||r.stage!=='guessing')throw new Error('A rodada não está na etapa de adivinhação.');const key=String(payload.answerKey||''),target=Number(payload.playerId);if(!r.game.anonymousAnswers.some(a=>a.key===key)||!r.players.some(p=>p.id===target))throw new Error('Palpite inválido.');r.game.guesses[socket.user.id]??={};if(r.game.guesses[socket.user.id][key])throw new Error('Você já chutou essa resposta.');r.game.guesses[socket.user.id][key]=target;if(target===Number(r.game.answerIds[Number(key.slice(1))]))r.players.find(p=>p.id===socket.user.id).score+=5;const allDone=r.players.every(p=>r.game.anonymousAnswers.every(a=>r.game.guesses[p.id]?.[a.key]));if(allDone){r.stage='reveal';r.game.answer={submissions:r.game.submissions,guesses:r.game.guesses};}broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:reveal',(_,ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode revelar.');if(r.status!=='playing'||r.stage==='reveal'||!['desafio','interrogatorio'].includes(r.mode))throw new Error('Ação inválida para este modo.');r.stage='reveal';r.game.answer='Tempo encerrado';broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:vote',(payload={},ack=()=>{})=>{
   try{
     const r=getRoomForSocket(socket), g=r.game, id=socket.user.id;
     if(r.status!=='playing'||r.stage!=='voting'||g.votes[id]) throw Error('Voto indisponível.');
     const target=r.mode==='duelo'?g.authors[Number(payload.idea)]:Number(payload.playerId);
     if(!r.players.some(p=>p.id===target) || (r.mode==='infiltrado'&&id===target)) throw Error('Escolha inválida.');
     g.votes[id]=target;
     if(r.players.every(p=>g.votes[p.id])) finishBallot(r);
     broadcast(r);ack({ok:true});
   }catch(e){ack({error:e.message});}
 });
 socket.on('room:rematch',(choice,ack=()=>{})=>{
   try{
     const r=getRoomForSocket(socket);
     if(r.status!=='finished'||!['same','spin'].includes(choice)) throw Error('Revanche indisponível.');
     r.rematch??={};r.rematch[socket.user.id]=choice;
     if(r.players.length>=2 && r.players.every(p=>r.rematch[p.id])){
       if(r.players.filter(p=>r.rematch[p.id]==='spin').length>r.players.length/2)
         r.mode=shuffled(modes.filter(m=>m!==r.mode))[0];
       startGame(r);
     }else broadcast(r);
     ack({ok:true});
   }catch(e){ack({error:e.message});}
 });
 socket.on('game:next',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode avançar.');if(r.status!=='playing'||r.stage!=='reveal')throw Error('Aguarde a revelação.');if(r.round>=r.settings.rounds){r.status='finished';r.stage='finished';saveRound(r);}else{r.round++;initRound(r);}broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('disconnect',()=>{const r=rooms.get(socket.data.room);if(!r)return;const p=r.players.find(x=>x.id===socket.user.id);if(p&&p.socketId===socket.id)p.socketId=null;broadcast(r);});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
server.listen(PORT,'0.0.0.0',()=>console.log(`Mente Mestra disponível na porta ${PORT}`));
