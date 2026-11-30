require('dotenv').config();
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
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
`);
const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || '';
if (adminEmail && adminPassword && adminPassword.length >= 10 && !db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail)) {
  db.prepare('INSERT INTO users(email,password_hash,nickname,avatar,role) VALUES(?,?,?,?,?)').run(adminEmail, bcrypt.hashSync(adminPassword, 12), 'Admin Mente Mestra', '👑', 'admin');
}

app.disable('x-powered-by');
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
app.get('/api/health',(req,res)=>res.json({ok:true,service:'Mente Mestra',time:new Date().toISOString()}));
app.post('/api/auth/register',limiter,async(req,res)=>{const email=String(req.body.email||'').trim().toLowerCase(), password=String(req.body.password||''), nickname=String(req.body.nickname||'').trim(), avatar=String(req.body.avatar||'🦉');if(!/^\S+@\S+\.\S+$/.test(email)||email.length>180)return res.status(400).json({error:'Informe um e-mail válido.'});if(password.length<8||password.length>100)return res.status(400).json({error:'A senha precisa ter entre 8 e 100 caracteres.'});if(nickname.length<2||nickname.length>20)return res.status(400).json({error:'O apelido precisa ter de 2 a 20 caracteres.'});try{const result=db.prepare('INSERT INTO users(email,password_hash,nickname,avatar) VALUES(?,?,?,?)').run(email,await bcrypt.hash(password,12),nickname,avatar.slice(0,8));const user=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users WHERE id=?').get(result.lastInsertRowid);res.status(201).json({token:tokenFor(user),user});}catch(e){if(String(e.code)==='SQLITE_CONSTRAINT_UNIQUE')return res.status(409).json({error:'Este e-mail já tem uma conta.'});res.status(500).json({error:'Não foi possível criar sua conta.'});}});
app.post('/api/auth/login',limiter,async(req,res)=>{const email=String(req.body.email||'').trim().toLowerCase(),password=String(req.body.password||'');const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);if(!user||!(await bcrypt.compare(password,user.password_hash)))return res.status(401).json({error:'E-mail ou senha incorretos.'});const safe=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users WHERE id=?').get(user.id);res.json({token:tokenFor(user),user:safe});});
app.get('/api/me',auth,(req,res)=>res.json({user:req.user}));
app.patch('/api/me',auth,(req,res)=>{const nickname=String(req.body.nickname||'').trim(),avatar=String(req.body.avatar||'🦉');if(nickname.length<2||nickname.length>20)return res.status(400).json({error:'Apelido precisa ter de 2 a 20 caracteres.'});db.prepare('UPDATE users SET nickname=?,avatar=? WHERE id=?').run(nickname,avatar.slice(0,8),req.user.id);res.json({user:db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games FROM users WHERE id=?').get(req.user.id)});});
app.get('/api/leaderboard',(req,res)=>{const users=db.prepare('SELECT id,nickname,avatar,xp,wins,games FROM users ORDER BY xp DESC,wins DESC LIMIT 50').all();res.json({users});});
const rooms=new Map();
function code(){let c;do{c=Math.random().toString(36).slice(2,7).toUpperCase();}while(rooms.has(c));return c;}
function roomPublic(r){return {code:r.code,hostId:r.hostId,mode:r.mode,modeName:modeNames[r.mode],status:r.status,stage:r.stage,round:r.round,players:r.players.map(p=>({id:p.id,nickname:p.nickname,avatar:p.avatar,score:p.score,ready:p.ready})),game:r.game};}
function broadcast(r){io.to(r.code).emit('room:update',roomPublic(r));}
function getRoomForSocket(socket){const c=socket.data.room, r=rooms.get(c);if(!r||!r.players.some(p=>p.id===socket.user.id))throw new Error('Você não está nesta sala.');return r;}
app.post('/api/rooms',auth,(req,res)=>{const mode=String(req.body.mode||'infiltrado');if(!modes.includes(mode))return res.status(400).json({error:'Modo de jogo inválido.'});const r={code:code(),hostId:req.user.id,mode,status:'lobby',stage:'lobby',round:1,players:[{...publicUser(req.user),score:0,ready:true,socketId:null}],game:{messages:[],submissions:{},votes:{},prompt:null,answer:null,endsAt:null}};rooms.set(r.code,r);res.status(201).json({room:roomPublic(r)});});
app.post('/api/rooms/:code/join',auth,(req,res)=>{const r=rooms.get(req.params.code.toUpperCase());if(!r)return res.status(404).json({error:'Sala não encontrada. Confira o código.'});let p=r.players.find(x=>x.id===req.user.id);if(!p){if(r.status!=='lobby')return res.status(409).json({error:'A partida já começou.'});if(r.players.length>=12)return res.status(409).json({error:'A sala está cheia (máximo 12).'});p={...publicUser(req.user),score:0,ready:false,socketId:null};r.players.push(p);}res.json({room:roomPublic(r)});});
app.post('/api/rooms/:code/leave',auth,(req,res)=>{const r=rooms.get(req.params.code.toUpperCase());if(!r)return res.json({ok:true});r.players=r.players.filter(p=>p.id!==req.user.id);if(!r.players.length){rooms.delete(r.code);}else{if(r.hostId===req.user.id)r.hostId=r.players[0].id;broadcast(r);}res.json({ok:true});});
app.get('/api/admin/overview',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});res.json({users:db.prepare('SELECT COUNT(*) n FROM users').get().n,games:db.prepare('SELECT COUNT(*) n FROM game_history').get().n,rooms:rooms.size,top:db.prepare('SELECT nickname,xp,wins,games FROM users ORDER BY xp DESC LIMIT 10').all(),recent:db.prepare('SELECT u.nickname,h.mode,h.points,h.created_at FROM game_history h JOIN users u ON u.id=h.user_id ORDER BY h.id DESC LIMIT 20').all()});});
app.get('/api/admin/users',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});res.json({users:db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games,created_at FROM users ORDER BY id DESC LIMIT 100').all()});});
app.patch('/api/admin/users/:id/role',auth,(req,res)=>{if(req.user.role!=='admin')return res.status(403).json({error:'Acesso restrito à administração.'});const role=req.body.role;if(!['player','admin'].includes(role))return res.status(400).json({error:'Perfil inválido.'});if(Number(req.params.id)===req.user.id&&role!=='admin')return res.status(400).json({error:'Você não pode remover seu próprio acesso de administrador.'});db.prepare('UPDATE users SET role=? WHERE id=?').run(role,Number(req.params.id));res.json({ok:true});});

const prompts={infiltrado:['Qual lugar combina com férias perfeitas?','Que objeto você levaria para uma ilha deserta?','Qual comida representa uma festa?'],mente:['Qual seria o superpoder mais útil no dia a dia?','Que música todo mundo deveria conhecer?','Qual animal seria o melhor colega de trabalho?'],interrogatorio:['O que você faria se acordasse invisível por um dia?','Qual foi a desculpa mais criativa que você já deu?','Que talento secreto você gostaria de ter?'],desafio:['Quanto é 17 × 3?','Qual planeta é conhecido como planeta vermelho?','Quantos lados tem um hexágono?'],duelo:['Defenda: pizza com abacaxi é uma boa ideia.','Invente um slogan para uma máquina do tempo.','Convença a sala de que gatos seriam ótimos presidentes.']};
function startGame(r){if(r.players.length<2)throw new Error('Convide pelo menos mais uma pessoa para começar.');r.status='playing';r.round=1;r.stage=r.mode==='infiltrado'?'discussion':r.mode==='mente'?'answers':r.mode==='interrogatorio'?'interview':r.mode==='desafio'?'question':'duel';r.players.forEach(p=>{p.score=0;p.ready=false;});r.game={messages:[],submissions:{},votes:{},prompt:prompts[r.mode][Math.floor(Math.random()*prompts[r.mode].length)],answer:null,endsAt:r.mode==='desafio'?Date.now()+30000:null};if(r.mode==='infiltrado'){const idx=Math.floor(Math.random()*r.players.length);r.game.infiltratorId=r.players[idx].id;r.game.secret='A praia';}broadcast(r);for(const p of r.players){const s=io.sockets.sockets.get(p.socketId);if(s)s.emit('game:private',{role:r.mode==='infiltrado'?(p.id===r.game.infiltratorId?'infiltrado':'normal'):'player',secret:r.mode==='infiltrado'&&p.id!==r.game.infiltratorId?r.game.secret:null});}}
function saveRound(r){const insert=db.prepare('INSERT INTO game_history(room_code,mode,user_id,points) VALUES(?,?,?,?)');const update=db.prepare('UPDATE users SET xp=xp+?,games=games+1,wins=wins+? WHERE id=?');const tx=db.transaction(()=>{for(const p of r.players){const pts=p.score;insert.run(r.code,r.mode,p.id,pts);update.run(Math.max(5,pts),pts>0?1:0,p.id);}});tx();}
function maybeFinish(r){if(r.players.every(p=>r.game.submissions?.[p.id]!==undefined)){r.stage='reveal';r.game.answer=r.game.submissions;}}
io.use((socket,next)=>{try{socket.user=jwt.verify(socket.handshake.auth?.token||'',SECRET);const u=db.prepare('SELECT id,email,nickname,avatar,role,xp,wins,games FROM users WHERE id=?').get(socket.user.id);if(!u)return next(new Error('Sessão inválida.'));socket.user=u;next();}catch{next(new Error('Faça login para usar o modo multiplayer.'));}});
io.on('connection',socket=>{
 socket.on('room:join',(raw,ack=()=>{})=>{try{const c=String(raw||'').toUpperCase(),r=rooms.get(c);if(!r)throw new Error('Sala não encontrada.');const p=r.players.find(x=>x.id===socket.user.id);if(!p)throw new Error('Entre na sala primeiro.');if(p.socketId&&p.socketId!==socket.id){const old=io.sockets.sockets.get(p.socketId);if(old)old.leave(c);}p.socketId=socket.id;socket.data.room=c;socket.join(c);ack({ok:true,room:roomPublic(r)});socket.emit('game:private',{role:r.mode==='infiltrado'&&r.game.infiltratorId?(socket.user.id===r.game.infiltratorId?'infiltrado':'normal'):'player',secret:r.mode==='infiltrado'&&r.game.infiltratorId&&socket.user.id!==r.game.infiltratorId?r.game.secret:null});broadcast(r);}catch(e){ack({error:e.message});}});
 socket.on('room:ready',()=>{try{const r=getRoomForSocket(socket),p=r.players.find(x=>x.id===socket.user.id);p.ready=!p.ready;broadcast(r);}catch{}});
 socket.on('game:start',(_,ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode iniciar.');startGame(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:submit',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.status!=='playing')throw new Error('A partida não está ativa.');const text=String(payload.text||'').trim().slice(0,280);if(!text)throw new Error('Escreva uma resposta antes de enviar.');if(r.mode==='desafio'){const answers={'Quanto é 17 × 3?':'51','Qual planeta é conhecido como planeta vermelho?':'marte','Quantos lados tem um hexágono?':'6'};const correct=String(text).trim().toLowerCase()===answers[r.game.prompt];if(correct){r.players.find(p=>p.id===socket.user.id).score+=10;r.game.answer=text;r.stage='reveal';broadcast(r);ack({ok:true,correct:true});return;}}
r.game.submissions[socket.user.id]=text;if(r.mode==='interrogatorio'||r.mode==='infiltrado')r.game.messages.push({from:socket.user.id,nickname:socket.user.nickname,text,at:Date.now()});if(r.mode==='duelo'&&Object.keys(r.game.submissions).length>=2)r.stage='voting';if(r.mode==='mente')maybeFinish(r);broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:reveal',(_,ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode revelar.');if(!['desafio','interrogatorio'].includes(r.mode))throw new Error('Ação inválida para este modo.');r.stage='reveal';r.game.answer='Tempo encerrado';broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:message',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);const text=String(payload.text||'').trim().slice(0,280);if(!text)throw new Error('Mensagem vazia.');if(r.status!=='playing')throw new Error('A partida não está ativa.');r.game.messages.push({from:socket.user.id,nickname:socket.user.nickname,text,at:Date.now()});broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:vote',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket),target=Number(payload.playerId);if(!r.players.some(p=>p.id===target))throw new Error('Pessoa inválida.');r.game.votes[socket.user.id]=target;const counts={};Object.values(r.game.votes).forEach(id=>counts[id]=(counts[id]||0)+1);const voted=Object.keys(r.game.votes).length;if(r.mode==='infiltrado'&&voted>=r.players.length){const caught=Number(Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0])===r.game.infiltratorId;if(caught){r.players.find(p=>p.id!==r.game.infiltratorId).score+=10;}else{r.players.find(p=>p.id===r.game.infiltratorId).score+=10;}r.stage='reveal';r.game.answer={infiltratorId:r.game.infiltratorId,caught,secret:r.game.secret,votes:counts};}else if(r.mode==='duelo'&&voted>=r.players.length){const winner=Number(Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0]);const p=r.players.find(x=>x.id===winner);if(p)p.score+=10;r.stage='reveal';r.game.answer={votes:counts,winner};}broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('game:next',(payload={},ack=()=>{})=>{try{const r=getRoomForSocket(socket);if(r.hostId!==socket.user.id)throw new Error('Só a pessoa anfitriã pode avançar.');if(r.round>=3){r.status='finished';r.stage='finished';saveRound(r);}else{r.round++;r.stage=r.mode==='infiltrado'?'discussion':r.mode==='mente'?'answers':r.mode==='interrogatorio'?'interview':r.mode==='desafio'?'question':'duel';r.game={messages:[],submissions:{},votes:{},prompt:prompts[r.mode][(r.round-1)%prompts[r.mode].length],answer:null,endsAt:r.mode==='desafio'?Date.now()+30000:null};}broadcast(r);ack({ok:true});}catch(e){ack({error:e.message});}});
 socket.on('disconnect',()=>{const r=rooms.get(socket.data.room);if(!r)return;const p=r.players.find(x=>x.id===socket.user.id);if(p&&p.socketId===socket.id)p.socketId=null;broadcast(r);});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
server.listen(PORT,'0.0.0.0',()=>console.log(`Mente Mestra disponível na porta ${PORT}`));
