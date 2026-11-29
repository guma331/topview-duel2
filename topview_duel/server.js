'use strict';
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 20000, pingTimeout: 30000 });
app.use(express.static('public'));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'TOPVIEW DUEL' }));
const PORT = process.env.PORT || 3000;
const W = 1000, H = 600, TICK = 1 / 30, PLAYER_R = 18;

// Tick-based effects use 0.4 seconds per tick unless a skill says otherwise.
const CHARS = {
 flame:{name:'화염술사',color:'#ff7048',hp:300,speed:120,basicCd:1.1,skills:{q:{name:'메테오',cd:13},e:{name:'화염방사',cd:20},r:{name:'화염 잔상',cd:16},t:{name:'피들스틱의 화염폭풍',cd:70}}},
 wind:{name:'풍술사',color:'#75e0c5',hp:300,speed:120,basicCd:.5,skills:{q:{name:'질풍',cd:20},e:{name:'바람날',cd:18},r:{name:'바람 추격',cd:1},t:{name:'소용돌이',cd:50}}},
 earth:{name:'대지전사',color:'#c69b68',hp:300,speed:120,basicCd:1.3,skills:{q:{name:'땅울림',cd:15},e:{name:'산맥',cd:27},r:{name:'도약 강타',cd:12},t:{name:'대지진',cd:70}}},
 water:{name:'수류술사',color:'#62bfff',hp:300,speed:120,basicCd:1,skills:{q:{name:'물대포',cd:12},e:{name:'파도',cd:13},r:{name:'물웅덩이',cd:5},t:{name:'대수포',cd:65}}},
 ice:{name:'빙결술사',color:'#9deaff',hp:300,speed:120,basicCd:1,skills:{q:{name:'빙결창',cd:19},e:{name:'빙결',cd:22},r:{name:'빙결장',cd:17},t:{name:'빙하의 벽',cd:70}}},
 lightning:{name:'뇌전술사',color:'#f5e85b',hp:300,speed:120,basicCd:1,skills:{q:{name:'낙뢰',cd:14},e:{name:'전류 방출',cd:13},r:{name:'번개 덫',cd:13},t:{name:'낙뢰 폭풍',cd:75}}},
 poison:{name:'독술사',color:'#74d66c',hp:300,speed:120,basicCd:.8,skills:{q:{name:'유독성 액체',cd:15},e:{name:'독가스',cd:20},r:{name:'해독',cd:20},t:{name:'독의 군림',cd:70}}},
 grass:{name:'초목술사',color:'#75c96b',hp:300,speed:120,basicCd:.65,skills:{q:{name:'덩굴 채찍',cd:20},e:{name:'열매 폭격',cd:5},r:{name:'흡수',cd:15},t:{name:'세계수',cd:50}}}
};
let adminSdk = null, adminDb = null;
try {
  adminSdk = require('firebase-admin');
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    adminSdk.initializeApp({ credential: adminSdk.credential.cert(serviceAccount) });
    adminDb = adminSdk.firestore();
    console.log('Firebase Admin connected: secure score writes enabled');
  } else console.warn('FIREBASE_SERVICE_ACCOUNT_JSON not set: score writes are disabled');
} catch (e) { console.warn('Firebase Admin unavailable; score writes disabled:', e.message); }

const waiting = [];
const rooms = new Map();
const playerRoom = new Map();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const angleTo = (a,b) => Math.atan2(b.y-a.y,b.x-a.x);
const makeId = () => crypto.randomBytes(10).toString('hex');
function addShield(p, amount, seconds) { p.shield = Math.min(150, (p.shield || 0) + amount); p.shieldUntil = Math.max(p.shieldUntil || 0, Date.now() + seconds*1000); }
function damage(target, amount, source, color) {
  if (!target || target.hp <= 0 || target.invulnerableUntil > Date.now()) return 0;
  let left = Math.max(0, amount);
  const absorbed = Math.min(target.shield || 0, left); target.shield -= absorbed; left -= absorbed;
  target.hp = Math.max(0, target.hp-left);
  if (left > 0) target.lastHit = { damage: Math.round(left*10)/10, color: color || '#fff', source };
  if(amount>0&&typeof source==='string'&&typeof rooms!=='undefined'){for(const room of rooms.values()){const attacker=room.players[source];if(attacker&&attacker.absorbUntil>Date.now()){attacker.hp=Math.min(attacker.maxHp,attacker.hp+2);break;}}}
  return left;
}
function knockback(target, from, power) {
  if(target.worldTreeUntil>Date.now()&&target.character==='grass')return;
  const a = angleTo(from,target); target.knockVx = Math.cos(a)*power; target.knockVy = Math.sin(a)*power;
}
function addBurn(target, damagePerTick, ticks, interval=.4) {
  if(target.worldTreeUntil>Date.now()&&target.character==='grass')return;
  target.burns.push({ damage:damagePerTick, left:ticks, next:Date.now()+interval*1000, interval });
}
function addPoison(target, stacks=1) { target.poisonStacks=Math.min(30,(target.poisonStacks||0)+stacks); target.poisonNext=target.poisonNext||Date.now()+500; }
function addShock(target, stacks=1, source) { if(target.worldTreeUntil>Date.now()&&target.character==='grass')return; target.shockStacks=(target.shockStacks||0)+stacks; while(target.shockStacks>=3){target.shockStacks-=3;damage(target,11,source,'#fff36a');target.shockFlashUntil=Date.now()+550;} }
function zoneHit(room,z,p,now) { const owner=room.players[z.owner]; if(!owner)return; }

function addZone(room, zone) {
  zone.id = makeId(); zone.createdAt = Date.now(); zone.hitAt = {}; zone.hitCount = {};
  room.zones.push(zone); return zone;
}
function safePlayer(p) {
  return { id:p.id, nickname:p.nickname, score:p.score||0, teamColor:p.teamColor||null, character:p.character, spell:p.spell||'flash', x:p.x, y:p.y, hp:p.hp, maxHp:p.maxHp, shield:p.shield||0,
    facing:p.facing||0, stunUntil:p.stunUntil||0, slowUntil:p.slowUntil||0, bindUntil:p.bindUntil||0,
    invulnerableUntil:p.invulnerableUntil||0, buffUntil:p.buffUntil||0, buff:p.buff||null, burns:p.burns.length, poisonStacks:p.poisonStacks||0, shockStacks:p.shockStacks||0, frozenUntil:p.frozenUntil||0, absorbUntil:p.absorbUntil||0, worldTreeUntil:p.worldTreeUntil||0, slowSelfUntil:p.slowSelfUntil||0 };
}
function roomState(room) {
  const now=Date.now();
  return { phase:room.phase, startedAt:room.startedAt, players:Object.values(room.players).map(safePlayer),
    projectiles:room.projectiles.map(b=>({id:b.id,owner:b.owner,x:b.x,y:b.y,vx:b.vx,vy:b.vy,character:b.character,kind:b.kind,color:b.color,radius:b.radius})),
    zones:room.zones.map(z=>({id:z.id,type:z.type,x:z.x,y:z.y,angle:z.angle,radius:z.radius||0,maxRadius:z.maxRadius||0,length:z.length||0,width:z.width||0,cone:z.cone||0,duration:z.duration||0,createdAt:z.createdAt,impactAt:z.impactAt||0,strikeAt:z.strikeAt||0,strikeX:z.strikeX||0,strikeY:z.strikeY||0,expiresAt:z.expiresAt,owner:z.owner,ownerColor:room.players[z.owner]?.teamColor||null,color:z.color,points:z.points||null,followTarget:z.followTarget||null,targetId:z.targetId||null,resolved:!!z.resolved,spearCount:z.spearCount||0,offsetAngle:z.offsetAngle||0,offset:z.offset||0,stun:z.stun||0,slow:z.slow||0,poison:z.poison||0,shock:z.shock||0,tickEvery:z.tickEvery||0,expanding:!!z.expanding,initialHit:z.initialHit||0,initialRadius:z.initialRadius||0})),
    walls:room.walls.map(w=>({id:w.id,x:w.x,y:w.y,angle:w.angle,length:w.length,expiresAt:w.expiresAt,owner:w.owner,ice:!!w.ice,permanent:!!w.permanent})), mapId:room.mapId, serverTime:now };
}
function broadcast(room) { if(room && !room.closed) io.to(room.id).emit('roomState',roomState(room)); }
function cleanQueue() { for(let i=waiting.length-1;i>=0;i--) if(!io.sockets.sockets.has(waiting[i])) waiting.splice(i,1); }
async function saveResult(room, winnerId, reason) {
  if (room.resultSaved) return; room.resultSaved=true;
  const winner=room.players[winnerId], loser=Object.values(room.players).find(p=>p.id!==winnerId);
  if (!adminDb || !winner || !loser) {
    io.to(room.id).emit('scoreStatus', { ok:false, message:'경기는 종료됐지만 서버의 Firebase Admin 설정이 없어 점수를 저장하지 못했어. Render 환경 변수 설정이 필요해.' });
    return;
  }
  try {
    await Promise.all([[winner,true],[loser,false]].map(async ([p,win])=>{
      if (!p.uid) return;
      const ref=adminDb.collection('players').doc(p.uid);
      await adminDb.runTransaction(async tx=>{
        const snap=await tx.get(ref); const old=snap.exists?snap.data():{};
        tx.set(ref,{ uid:p.uid, nickname:p.nickname||'Player',
          score:Math.max(0,(Number(old.score)||0)+(win?10:-3)),
          wins:(Number(old.wins)||0)+(win?1:0), losses:(Number(old.losses)||0)+(win?0:1),
          updatedAt:new Date(), lastMatchId:room.id },{merge:true});
      });
    }));
    io.to(room.id).emit('scoreStatus',{ok:true,winner:winnerId,reason});
  } catch(e) {
    console.error('Score save failed:',e);
    io.to(room.id).emit('scoreStatus',{ok:false,message:'점수 저장 실패: 서버 Firebase Admin 설정과 Firestore를 확인해줘.'});
  }
}
function finish(room, winnerId, reason='normal') {
  if (!room || room.closed || room.phase==='finished') return;
  room.phase='finished'; room.finishedAt=Date.now(); room.closed=true;
  io.to(room.id).emit('gameOver',{winner:winnerId,reason,matchId:room.id});
  saveResult(room,winnerId,reason);
  broadcast(room);
  setTimeout(()=>{ for(const id of Object.keys(room.players)) playerRoom.delete(id); rooms.delete(room.id); },12000);
}
function createRoom(a,b) {
  const id='duel_'+makeId();
  const maps=[[{x:500,y:165,angle:0,length:250},{x:500,y:435,angle:0,length:250},{x:300,y:300,angle:Math.PI/2,length:130},{x:700,y:300,angle:Math.PI/2,length:130}], [{x:330,y:210,angle:.55,length:190},{x:670,y:390,angle:.55,length:190},{x:500,y:300,angle:Math.PI/2,length:180}], [{x:360,y:300,angle:Math.PI/2,length:220},{x:640,y:300,angle:Math.PI/2,length:220},{x:500,y:180,angle:0,length:180},{x:500,y:420,angle:0,length:180}], [{x:350,y:300,angle:0,length:170},{x:650,y:300,angle:0,length:170},{x:500,y:210,angle:Math.PI/2,length:130},{x:500,y:390,angle:Math.PI/2,length:130}]]; const mapId=Math.floor(Math.random()*maps.length); const room={id,phase:'select',players:{},projectiles:[],zones:[],walls:maps[mapId].map((w,i)=>({...w,id:'map_'+i,permanent:true,expiresAt:Infinity})),mapId,closed:false,resultSaved:false};
  [a,b].forEach((s,i)=>{
    room.players[s.id]={id:s.id,teamColor:i===0?'#ff626f':'#58caff',uid:s.data.uid,nickname:s.data.nickname||'Player',score:s.data.score||0,character:null,spell:s.data.spell||'flash',x:i?750:250,y:300,hp:300,maxHp:300,
      shield:0,shieldUntil:0,facing:i?Math.PI:0,input:{x:0,y:0,angle:i?Math.PI:0},cooldowns:{},basicCount:0,burns:[],waveMarks:[],poisonStacks:0,shockStacks:0,poisonNext:0,stunUntil:0,slowUntil:0,bindUntil:0,
      invulnerableUntil:0,buffUntil:0,buff:null,knockVx:0,knockVy:0,lastTrailAt:0,trailHits:{},lastHit:null};
    playerRoom.set(s.id,id); s.join(id); s.emit('matched');
  });
  rooms.set(id,room); broadcast(room);
}
function lineBlocked(a,b,wall) {
  const ux=Math.cos(wall.angle),uy=Math.sin(wall.angle),dx=b.x-a.x,dy=b.y-a.y;
  const wx=wall.x,wy=wall.y,den=dx*dx+dy*dy||1,t=clamp(((wx-a.x)*dx+(wy-a.y)*dy)/den,0,1);
  const px=a.x+dx*t,py=a.y+dy*t;
  const along=Math.abs((px-wx)*ux+(py-wy)*uy), across=Math.abs((px-wx)*(-uy)+(py-wy)*ux);
  return along<wall.length/2+8 && across<15;
}
function clearOfWalls(p, room) { return !room.walls.some(w=>Math.abs((p.x-w.x)*(-Math.sin(w.angle))+(p.y-w.y)*Math.cos(w.angle))<PLAYER_R+8 && Math.abs((p.x-w.x)*Math.cos(w.angle)+(p.y-w.y)*Math.sin(w.angle))<w.length/2); }
function spawnProjectile(room,p,kind,angle,opts={}) {
  const speed=opts.speed||560; room.projectiles.push({id:makeId(),owner:p.id,x:p.x+Math.cos(angle)*25,y:p.y+Math.sin(angle)*25,
    vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed,speed,angle,travelled:0,maxDistance:opts.range||500,radius:opts.radius||10,
    damage:opts.damage||0,character:p.character,kind,color:opts.color||CHARS[p.character].color,effect:opts.effect||null,createdAt:Date.now(),hitCount:{}});
  io.to(room.id).emit('castEffect',{x:p.x,y:p.y,angle,character:p.character,kind,owner:p.id});
}
function castSkill(room,p,kind,angle) {
  const enemy=Object.values(room.players).find(v=>v.id!==p.id); if(!enemy)return;
  const now=Date.now(),c=p.character,dir={x:Math.cos(angle),y:Math.sin(angle)}; if(c==='grass'&&kind!=='basic')p.empoweredBasic=true;
  const cd=kind==='basic'?CHARS[c].basicCd:CHARS[c].skills[kind].cd;
  if(now-(p.cooldowns[kind]||0)<cd*1000)return;
  p.cooldowns[kind]=now; io.to(p.id).emit('cooldown',{kind,ms:cd*1000});
  const zone=(type,x,y,extra={})=>{const duration=extra.duration||3;const lifetime=extra.lifetime??duration;return addZone(room,{type,owner:p.id,x,y,duration,expiresAt:now+lifetime*1000,color:CHARS[c].color,...extra});};
  const proj=(k,a,o={})=>spawnProjectile(room,p,k,a,o);
  if(kind==='basic'){
    const cfg={flame:{speed:560,range:290,radius:11,damage:0,effect:{burn:{min:2,max:5,ticks:2,interval:.4}}},wind:{speed:620,range:125,radius:10,damage:2,effect:{knock:65}},earth:{speed:500,range:115,radius:15,damage:10,effect:{knock:85}},water:{speed:590,range:520,radius:10,damage:5,effect:{slow:1}},ice:{speed:540,range:300,radius:12,damage:5,effect:{iceBasic:true}},lightning:{speed:680,range:520,radius:9,damage:3,effect:{shock:1}},poison:{speed:560,range:340,radius:10,damage:5,effect:{poison:1}},grass:{speed:520,range:155,radius:16,damage:p.empoweredBasic?4:2,effect:{knock:25}}};
    if(c==='wind'){p.basicCount++;cfg.wind.damage=p.basicCount%3===0?3:2;}
    if(c==='grass'&&p.empoweredBasic){p.empoweredBasic=false;}
    proj('basic',angle,cfg[c]); return;
  }
  if(c==='flame'){
    if(kind==='q'){zone('meteorStrike',enemy.x,enemy.y,{radius:58,duration:1.05,lifetime:1.75,damage:30,stun:0.8,burnDamage:4,burnTicks:5,targetId:enemy.id});}
    if(kind==='e'){p.buff='flameAura';p.buffUntil=now+8000;zone('flameAura',p.x,p.y,{angle,radius:240,duration:8,followOwner:true,tickEvery:350,damage:2,maxHits:23,cone:Math.PI*.72});}
    if(kind==='r'){p.buff='flameTrail';p.buffUntil=now+10000;p.trailHits={};p.lastTrailAt=0;p.lastTrailX=undefined;p.lastTrailY=undefined;}
    if(kind==='t'){addShield(p,30,3);zone('flameUlt',p.x,p.y,{radius:0,maxRadius:275,duration:17,tickEvery:500,damage:3,maxHits:34,slow:1.2,followOwner:true,expanding:true,initialHit:35,initialRadius:275});}
  }
  if(c==='wind'){
    if(kind==='q'){p.buff='wind';p.buffUntil=now+15000;zone('windBuff',p.x,p.y,{radius:34,duration:15,followOwner:true,damage:0});}
    if(kind==='e'){addShield(p,15,1);proj(kind,angle,{speed:540,range:430,radius:31,damage:25,effect:{knock:210,slow:1}});}
    if(kind==='r'){const d=dist(p,enemy),a=angleTo(p,enemy);let nx,ny;if(d<=420){const behind=Math.max(115,Math.min(165,d*.42));nx=enemy.x-Math.cos(a)*behind;ny=enemy.y-Math.sin(a)*behind;}else{nx=p.x+Math.cos(a)*300;ny=p.y+Math.sin(a)*300;}const old={x:p.x,y:p.y};p.x=clamp(nx,PLAYER_R,W-PLAYER_R);p.y=clamp(ny,PLAYER_R,H-PLAYER_R);addShield(p,5,.5);io.to(room.id).emit('dashTrail',{from:old,to:{x:p.x,y:p.y},character:c});zone('windDash',p.x,p.y,{radius:70,duration:.65,damage:0});}
    if(kind==='t'){proj(kind,angle,{speed:720,range:1700,radius:44,damage:0,effect:{vortexProjectile:true}});addShield(p,20,2);}
  }
  if(c==='earth'){
    if(kind==='q'){zone('earthLine',p.x,p.y,{angle,length:500,width:78,duration:.85,tickEvery:150,damage:10,knock:45});}
    if(kind==='e'){addShield(p,20,2);const wx=p.x+dir.x*90,wy=p.y+dir.y*90;const wallAngle=angle+Math.PI/2;const w={id:makeId(),owner:p.id,x:wx,y:wy,angle:wallAngle,length:210,expiresAt:now+14000};room.walls.push(w);if(dist({x:wx,y:wy},enemy)<125){damage(enemy,20,p.id,CHARS[c].color);knockback(enemy,p,160);enemy.x=clamp(enemy.x+Math.cos(angle)*45,PLAYER_R,W-PLAYER_R);enemy.y=clamp(enemy.y+Math.sin(angle)*45,PLAYER_R,H-PLAYER_R);}}
    if(kind==='r'){const old={x:p.x,y:p.y};p.invulnerableUntil=now+650;p.x=clamp(p.x+dir.x*160,PLAYER_R,W-PLAYER_R);p.y=clamp(p.y+dir.y*160,PLAYER_R,H-PLAYER_R);addShield(p,5,.8);zone('earthAfterimage',p.x,p.y,{radius:72,duration:1.5,damage:10,stun:1,knock:120});io.to(room.id).emit('dashTrail',{from:old,to:{x:p.x,y:p.y},character:c});}
    if(kind==='t')zone('earthquake',p.x,p.y,{radius:0,maxRadius:260,duration:2.1,pulse:0,nextPulse:now+70,pulseRadii:[70,130,195,260]});
  }
  if(c==='water'){
    if(kind==='q'){p.slowSelfUntil=now+1500;proj(kind,angle,{speed:570,range:420,radius:25,damage:0,effect:{distanceScale:.16,maxDamage:68,baseDamage:0,slow:1,knock:115}});}
    if(kind==='e'){proj(kind,angle,{speed:205,range:450,radius:58,damage:0,effect:{wave:true,slow:1.1,maxTicks:99}});}
    if(kind==='r'){const own=room.zones.filter(z=>z.type==='waterTrap'&&z.owner===p.id);if(own.length>=4)room.zones.splice(room.zones.indexOf(own[0]),1);zone('waterTrap',p.x,p.y,{radius:27,duration:20,damage:10});}
    if(kind==='t'){p.castingUntil=now+850;p.castingAngle=angle;p.input.x=0;p.input.y=0;setTimeout(()=>{const live=rooms.get(room.id)?.players[p.id];if(live&&live.hp>0){spawnProjectile(room,live,'t',live.castingAngle,{speed:760,range:1700,radius:42,damage:0,effect:{distanceScale:.11,baseDamage:45,minDamage:45,maxDamage:105,slow:1,knock:170}});}},850);}
  }
  if(c==='ice'){
    if(kind==='q'){zone('iceSpearRain',enemy.x,enemy.y,{radius:58,duration:1.05,lifetime:1.75,targetId:enemy.id,spearCount:5,damage:12,bind:.55,color:'#9deaff'});}
    if(kind==='e'){zone('iceBreath',p.x,p.y,{angle,radius:230,cone:Math.PI*.62,duration:.55,damage:0,freeze:4});}
    if(kind==='r'){zone('icePath',p.x,p.y,{angle,length:Math.min(620,dist(p,enemy)),width:78,duration:8,damage:0,slow:1.5,ownerHaste:true});}
    if(kind==='t'){zone('iceAge',p.x,p.y,{radius:300,duration:1.4,damage:70,bind:1.4,stun:1.4,freeze:1.4,shieldOwner:45});}
  }
  if(c==='lightning'){
    if(kind==='q'){zone('lightningStrike',enemy.x,enemy.y,{radius:62,duration:.85,lifetime:1.55,targetId:enemy.id,damage:25,stun:.7,shock:5});}
    if(kind==='e'){for(let i=0;i<5;i++){const shotAngle=angle+(i-2)*.14;proj(kind,shotAngle,{speed:680,range:520,radius:9,damage:3,effect:{shock:1}});}p.slowSelfUntil=now+250;}
    if(kind==='r'){zone('lightningTrap',p.x+dir.x*110,p.y+dir.y*110,{radius:145,duration:13,damage:0,shock:1,slow:2.5,tickEvery:1000});}
    if(kind==='t'){zone('lightningStorm',enemy.x,enemy.y,{radius:245,duration:3.8,damage:4,tickEvery:145,shock:1,stun:.18,maxHits:25,strikeAt:0,strikeX:enemy.x,strikeY:enemy.y});}
  }
  if(c==='poison'){
    if(kind==='q'){proj(kind,angle,{speed:430,range:430,radius:18,damage:10,effect:{poisonPool:true,poison:0}});addShield(p,15,2);}
    if(kind==='e'){zone('poisonWave',p.x,p.y,{angle,length:480,width:105,duration:5,damage:0,poison:1,slow:1.5,tickEvery:700,moving:true,vx:dir.x*115,vy:dir.y*115});addShield(p,15,2);}
    if(kind==='r'){p.hp=Math.min(p.maxHp,p.hp+20);p.burns=[];p.poisonStacks=0;p.slowUntil=0;p.stunUntil=0;p.bindUntil=0;}
    if(kind==='t'){addShield(p,30,4);zone('poisonCloud',p.x,p.y,{radius:300,duration:30,damage:0,poison:1,tickEvery:800,slow:1.4,shieldOwner:5});}
  }
  if(c==='grass'){
    if(kind==='q'){addShield(p,15,2);proj(kind,angle,{speed:620,range:480,radius:13,damage:12,color:'#75c96b',effect:{vineHook:true,bind:.65}});}
    if(kind==='e'){for(let i=0;i<3;i++){const a=angle+(i-1)*.24;proj(kind,a,{speed:390,range:390,radius:19,damage:16,effect:{fruit:true,slow:.5}});}}
    if(kind==='r'){p.absorbUntil=now+7000;}
    if(kind==='t'){zone('worldTree',p.x,p.y,{radius:285,duration:20,damage:0,slow:1.6,ownerHaste:true,shieldOwner:5,rootOnCast:true,bind:3});p.worldTreeUntil=now+20000;p.empoweredBasic=true;}
  }
}

function castSpell(room,p,angle) {
  const now=Date.now(), kind=p.spell||'flash', cd=kind==='flash'?12000:kind==='heal'?18000:kind==='stab'?14000:kind==='snail'?18000:kind==='cleanse'?18000:kind==='shield'?20000:18000;
  if(now-(p.cooldowns.spell||0)<cd)return;
  p.cooldowns.spell=now;io.to(p.id).emit('cooldown',{kind:'spell',ms:cd});
  const enemy=Object.values(room.players).find(v=>v.id!==p.id);
  if(kind==='flash'){p.x=clamp(p.x+Math.cos(angle)*155,PLAYER_R,W-PLAYER_R);p.y=clamp(p.y+Math.sin(angle)*155,PLAYER_R,H-PLAYER_R);}
  if(kind==='heal')p.hp=Math.min(p.maxHp,p.hp+30);
  if(kind==='stab'&&enemy){damage(enemy,30,p.id,'#ff713d');io.to(room.id).emit('castEffect',{x:enemy.x,y:enemy.y,angle,character:'flame',kind:'spell_flame',owner:p.id});}
  if(kind==='snail'&&enemy&&dist(p,enemy)<330&&!(enemy.worldTreeUntil>now&&enemy.character==='grass'))enemy.slowUntil=Math.max(enemy.slowUntil,now+3000);
  if(kind==='cleanse'){p.stunUntil=0;p.frozenUntil=0;p.slowUntil=0;p.bindUntil=0;p.burns=[];p.poisonStacks=0;}
  if(kind==='shield')addShield(p,40,3);
  if(kind==='haste'){p.buff='haste';p.buffUntil=now+3000;}
  io.to(room.id).emit('castEffect',{x:p.x,y:p.y,angle,character:p.character,kind:'spell_'+kind,owner:p.id});
}

function applyProjectileHit(room,b,target) {
  let amount=b.damage;
  if(b.effect?.distanceScale) amount=clamp((b.effect.baseDamage||0)+b.travelled*b.effect.distanceScale,b.effect.minDamage||0,b.effect.maxDamage||999);
  if(b.effect?.burn?.min && !(target.worldTreeUntil>Date.now()&&target.character==='grass')) { const n=b.effect.burn.min+Math.floor(Math.random()*(b.effect.burn.max-b.effect.burn.min+1)); addBurn(target,n,b.effect.burn.ticks,b.effect.burn.interval); }
  const dealt=damage(target,amount,b.owner,b.color);
  if(b.effect?.poison&&!(target.worldTreeUntil>Date.now()&&target.character==='grass')){addPoison(target,b.effect.poison);if(b.effect.poisonCloud)addZone(room,{type:'poisonCloud',owner:b.owner,x:target.x,y:target.y,radius:65,duration:5,expiresAt:Date.now()+5000,color:'#70d95f',damage:2,tickEvery:500,maxHits:10});}
  if(b.effect?.chain){const near=Object.values(room.players).find(p=>p.id!==target.id&&p.id!==b.owner&&dist(p,target)<160);if(near)damage(near,Math.max(1,amount*.45),b.owner,'#fff36a');}
  if(b.effect?.iceStacks){target.bindUntil=Math.max(target.bindUntil,Date.now()+300);}
  if(b.effect?.iceSpear){target.bindUntil=Math.max(target.bindUntil,Date.now()+(b.effect.bind||.35)*1000);if(target.frozenUntil>Date.now()){target.frozenUntil=0;target.stunUntil=0;damage(target,15,b.owner,'#b8f5ff');}}
  if(b.effect?.vineHook){const owner=room.players[b.owner];if(owner){const dx=owner.x-target.x,dy=owner.y-target.y,d=Math.hypot(dx,dy)||1;target.x=clamp(target.x+dx/d*Math.min(150,d*.55),PLAYER_R,W-PLAYER_R);target.y=clamp(target.y+dy/d*Math.min(150,d*.55),PLAYER_R,H-PLAYER_R);target.bindUntil=Math.max(target.bindUntil,Date.now()+(b.effect.bind||.65)*1000);}}
  if(b.effect?.iceBasic){addBurn(target,1,2,.5);}
  if(b.effect?.iceBasic&&target.frozenUntil>Date.now()){target.frozenUntil=0;target.stunUntil=0;damage(target,10,b.owner,'#b8f5ff');}
  if(b.effect?.shock)addShock(target,b.effect.shock,b.owner);
  if(b.effect?.knock){}
  if(b.effect?.vortexProjectile){addZone(room,{type:'vortex',owner:b.owner,x:b.x,y:b.y,radius:190,maxRadius:240,duration:3.5,expiresAt:Date.now()+3500,color:'#baffef',damage:0,pull:210});}
  if(b.effect?.fruit)addZone(room,{type:'fruitPool',owner:b.owner,x:target.x,y:target.y,radius:75,duration:3,expiresAt:Date.now()+3000,color:'#70d76d',damage:0,slow:1.2});
  if(b.effect?.poisonPool)addZone(room,{type:'poisonPool',owner:b.owner,x:target.x,y:target.y,radius:135,duration:5,expiresAt:Date.now()+5000,color:'#70d95f',damage:0,poison:1,tickEvery:700});
  if(b.effect?.stun&&!(target.worldTreeUntil>Date.now()&&target.character==='grass'))target.stunUntil=Math.max(target.stunUntil,Date.now()+b.effect.stun*1000);
  if(b.effect?.slow && !(target.worldTreeUntil>Date.now()&&target.character==='grass') && !(target.buff==='wind'&&target.buffUntil>Date.now()))target.slowUntil=Math.max(target.slowUntil,Date.now()+b.effect.slow*1000);
  if(b.effect?.knock){const owner=room.players[b.owner]||target;knockback(target,owner,b.effect.knock);}
  io.to(room.id).emit('hitEffect',{x:target.x,y:target.y,damage:Math.round(dealt*10)/10,color:b.color,character:b.character});
}
function updateZones(room,now) {
  for(let i=room.zones.length-1;i>=0;i--){const z=room.zones[i];if(now>=z.expiresAt){room.zones.splice(i,1);continue;}
    const owner=room.players[z.owner]; if(z.type==='flameTrail'&&!owner)continue;
    if(['meteorStrike','lightningStrike','iceSpearRain'].includes(z.type)){
      const target=room.players[z.targetId];
      if(!z.resolved && now>=z.createdAt+z.duration*1000){
        z.resolved=true; z.impactAt=now;
        if(target&&target.hp>0&&dist(target,z)<=z.radius){
          if(z.type==='meteorStrike'){
            damage(target,z.damage,z.owner,'#ff713d'); addBurn(target,z.burnDamage||4,z.burnTicks||5,.4);
            if(!(target.worldTreeUntil>now&&target.character==='grass'))target.stunUntil=Math.max(target.stunUntil,now+(z.stun||.8)*1000);
            io.to(room.id).emit('hitEffect',{x:target.x,y:target.y,damage:z.damage,color:'#ff713d',character:'flame'});
          } else if(z.type==='lightningStrike'){
            damage(target,z.damage,z.owner,'#fff36a'); addShock(target,z.shock||5,z.owner);
            if(!(target.worldTreeUntil>now&&target.character==='grass'))target.stunUntil=Math.max(target.stunUntil,now+(z.stun||.7)*1000);
            io.to(room.id).emit('hitEffect',{x:target.x,y:target.y,damage:z.damage,color:'#fff36a',character:'lightning'});
          } else {
            for(let n=0;n<(z.spearCount||5);n++)damage(target,z.damage||12,z.owner,'#9deaff');
            target.bindUntil=Math.max(target.bindUntil,now+(z.bind||.55)*1000);
            if(target.frozenUntil>now){target.frozenUntil=0;target.stunUntil=0;damage(target,15,z.owner,'#b8f5ff');}
            io.to(room.id).emit('hitEffect',{x:target.x,y:target.y,damage:(z.damage||12)*(z.spearCount||5),color:'#9deaff',character:'ice'});
          }
        }
      }
    }
    if(z.type==='earthLine'){const a=z.angle,dx=Math.cos(a),dy=Math.sin(a);for(const t of Object.values(room.players)){if(t.id===z.owner)continue;const rx=t.x-z.x,ry=t.y-z.y,along=rx*dx+ry*dy,side=Math.abs(-rx*dy+ry*dx);if(along>0&&along<z.length&&side<z.width/2&&(z.hitAt[t.id]||0)<now){damage(t,z.damage,z.owner,z.color);knockback(t,owner||z,z.knock);z.hitAt[t.id]=now+220;}}}
    if(z.type==='iceBreath'||z.type==='lightningFan'){for(const t of Object.values(room.players)){if(t.id===z.owner||(z.hitAt[t.id]||0)>now)continue;const a=angleTo(owner||z,t),delta=Math.atan2(Math.sin(a-z.angle),Math.cos(a-z.angle));if(dist(owner||z,t)<z.radius&&Math.abs(delta)<z.cone/2){if(z.type==='iceBreath'){if(!(t.worldTreeUntil>now&&t.character==='grass')){t.frozenUntil=now+4000;t.stunUntil=now+4000;t.freezeOwner=z.owner;}}else addShock(t,Math.max(1,5-Math.floor(dist(owner||z,t)/65)),z.owner);z.hitAt[t.id]=now+z.duration*1000;}}}
    if(z.type==='icePath'){for(const t of Object.values(room.players)){const dx=t.x-z.x,dy=t.y-z.y,a=z.angle,along=dx*Math.cos(a)+dy*Math.sin(a),side=Math.abs(-dx*Math.sin(a)+dy*Math.cos(a));if(along>=0&&along<=z.length&&side<z.width/2){if(t.id===z.owner){t.buff='iceSpeed';t.buffUntil=z.expiresAt;}else t.slowUntil=Math.max(t.slowUntil,now+500);}}}
    if(z.type==='iceAge'&&now>=z.createdAt+100&&!z.triggered){z.triggered=true;for(const t of Object.values(room.players)){if(t.id!==z.owner&&dist(z,t)<z.radius){damage(t,z.damage||70,z.owner,z.color);if(t.worldTreeUntil>now&&t.character==='grass')continue;t.bindUntil=Math.max(t.bindUntil,now+(z.bind||1)*1000);t.stunUntil=Math.max(t.stunUntil,now+(z.stun||1)*1000);}}addShield(owner,z.shieldOwner||45,3);}
    if(z.type==='vineGrab'){const t=room.players[z.target];if(t&&owner&&now<owner.grabUntil&&!(t.worldTreeUntil>now&&t.character==='grass')){const dx=owner.x-t.x,dy=owner.y-t.y,d=Math.hypot(dx,dy)||1;t.bindUntil=now+180;t.x+=dx/d*5;t.y+=dy/d*5;if(now-(owner.lastGrabTick||0)>350){damage(t,10,z.owner,z.color);owner.lastGrabTick=now;owner.grabTicks++;}if(owner.grabTicks>=3)owner.grabUntil=0;}}
    if(z.type==='windBuff'&&owner){z.x=owner.x;z.y=owner.y;}
    if(z.type==='poisonWave'&&z.moving){z.x+=z.vx*TICK;z.y+=z.vy*TICK;}
    if(z.type==='lightningStorm'&&now>=(z.nextTick||0)){z.nextTick=now+(z.tickEvery||145);z.strikeAt=now;const a=Math.random()*Math.PI*2,rr=Math.sqrt(Math.random())*125;z.strikeX=z.x+Math.cos(a)*rr;z.strikeY=z.y+Math.sin(a)*rr;for(const t of Object.values(room.players)){if(t.id===z.owner||t.hp<=0||(z.hitCount[t.id]||0)>=(z.maxHits||25))continue;if(Math.hypot(t.x-z.strikeX,t.y-z.strikeY)<82){z.hitCount[t.id]=(z.hitCount[t.id]||0)+1;damage(t,z.damage||4,z.owner,'#fff36a');addShock(t,z.shock||1,z.owner);if(!(t.worldTreeUntil>now&&t.character==='grass'))t.stunUntil=Math.max(t.stunUntil,now+(z.stun||.18)*1000);io.to(room.id).emit('hitEffect',{x:t.x,y:t.y,damage:z.damage||4,color:'#fff36a',character:'lightning'});}}}
    if(['waterWavePool','fruitPool','poisonPool','poisonCloud','poisonWave','lightningTrap','worldTree'].includes(z.type)&&now>=(z.nextTick||0)){z.nextTick=now+(z.tickEvery||700);for(const t of Object.values(room.players)){if(t.id===z.owner||t.hp<=0)continue;let inside=dist(z,t)<=z.radius;if(z.type==='poisonWave'){const a=z.angle,dx=t.x-z.x,dy=t.y-z.y;inside=Math.abs(-dx*Math.sin(a)+dy*Math.cos(a))<z.width/2&&dx*Math.cos(a)+dy*Math.sin(a)>0&&dx*Math.cos(a)+dy*Math.sin(a)<z.length;}if(inside){if(z.type==='lightningStorm'&&(z.hitCount[t.id]||0)>=(z.maxHits||25))continue;if(z.type==='lightningStorm')z.hitCount[t.id]=(z.hitCount[t.id]||0)+1;if(z.damage)damage(t,z.damage,z.owner,z.color);if(z.poison&&!(t.worldTreeUntil>now&&t.character==='grass'))addPoison(t,z.poison);if(z.shock)addShock(t,z.shock,z.owner);if(z.stun&&!(t.worldTreeUntil>now&&t.character==='grass'))t.stunUntil=Math.max(t.stunUntil,now+z.stun*1000);if(z.slow&&!(t.worldTreeUntil>now&&t.character==='grass'))t.slowUntil=Math.max(t.slowUntil,now+z.slow*1000);}}if(z.type==='worldTree'&&owner){owner.worldTreeUntil=z.expiresAt;if(z.rootOnCast&&!z.rooted){z.rooted=true;for(const t of Object.values(room.players)){if(t.id!==z.owner&&dist(z,t)<z.radius&&!(t.worldTreeUntil>now&&t.character==='grass')){t.bindUntil=Math.max(t.bindUntil,now+3000);damage(t,30,z.owner,z.color);}}}}}
    if(z.type==='flameUlt'){z.radius=Math.min(z.maxRadius||275,((now-z.createdAt)/1000)*260);if(z.initialHit&&!z.initialDone){for(const t of Object.values(room.players)){if(t.id!==z.owner&&dist(z,t)<(z.initialRadius||125)+PLAYER_R){damage(t,z.initialHit,z.owner,z.color);knockback(t,owner||z,260);}}z.initialDone=true;}}
    if(z.type==='vortex'){const age=(now-z.createdAt)/1000;z.radius=Math.min(z.maxRadius,age/1.8*z.maxRadius);for(const t of Object.values(room.players)){if(t.id===z.owner||t.hp<=0)continue;const d=dist(z,t);if(d<z.radius+12){const a=angleTo(t,z);t.x=clamp(t.x+Math.cos(a)*(z.pull||150)*TICK,28,W-28);t.y=clamp(t.y+Math.sin(a)*(z.pull||150)*TICK,28,H-28);}if(d<24&&!z.finalHit){damage(t,age>=1.8?100:80,z.owner,z.color);knockback(t,z,220);z.finalHit=true;}}}

    if(z.followOwner&&owner){z.x=owner.x;z.y=owner.y;if(z.type==='flameAura')z.angle=owner.facing;}
    
    if(z.type==='lightningBeam'){for(const p of Object.values(room.players)){if(p.id===z.owner||p.hp<=0)continue;const a=angleTo(owner||z,p),delta=Math.atan2(Math.sin(a-z.angle),Math.cos(a-z.angle));if(dist(owner||z,p)<=z.radius&&Math.abs(delta)<=z.cone/2){if(z.freeze)p.stunUntil=Math.max(p.stunUntil,now+z.freeze*1000);if(z.damage&&!z.hitCount[p.id]){damage(p,z.damage,z.owner,z.color);z.hitCount[p.id]=1;}}}}
    if(z.type==='earthquake'&&now>=z.nextPulse){z.pulse++;z.nextPulse=now+400;const r=z.pulseRadii[z.pulse-1]||260;z.radius=r;for(const p of Object.values(room.players)){if(p.id===z.owner||p.hp<=0)continue;if(Math.abs(dist(z,p)-r)<52){damage(p,35,z.owner,z.color);knockback(p,z,260);io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:35,color:z.color,character:'earth'});}}if(z.pulse>=4)z.expiresAt=now+300;}
    if(z.type==='waterTrap'){for(const p of Object.values(room.players)){if(p.id===z.owner||p.hp<=0)continue;if(dist(z,p)<z.radius+PLAYER_R){damage(p,10,z.owner,z.color);p.bindUntil=now+2000;knockback(p,z,110);io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:10,color:z.color,character:'water'});room.zones.splice(i,1);break;}}}
    if(z.type==='earthAfterimage'){for(const p of Object.values(room.players)){if(p.id===z.owner||p.hp<=0||z.hit)continue;if(dist(z,p)<z.radius+PLAYER_R){damage(p,z.damage,z.owner,z.color);p.stunUntil=now+z.stun*1000;knockback(p,z,z.knock);addShield(owner,5,.8);z.hit=true;io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:z.damage,color:z.color,character:'earth'});}}}
    if(['flameAura','flameUlt','flameTrail'].includes(z.type)&&now>=(z.nextTick||0)){z.nextTick=now+(z.tickEvery||400);for(const p of Object.values(room.players)){if(p.id===z.owner||p.hp<=0)continue;if(z.type==='flameAura'){const a=angleTo(owner,p),delta=Math.atan2(Math.sin(a-z.angle),Math.cos(a-z.angle));if(dist(owner,p)>z.radius||Math.abs(delta)>z.cone/2)continue;}else if(dist(z,p)>z.radius)continue;
      const count=z.hitCount[p.id]||0;if(count>=(z.maxHits||999))continue;if(z.type==='flameTrail'&&owner){const shared=owner.trailHits[p.id]||0;if(shared>=25)continue;owner.trailHits[p.id]=shared+1;}z.hitCount[p.id]=count+1;damage(p,z.damage,z.owner,z.color);if(z.slow&&!(p.worldTreeUntil>now&&p.character==='grass'))p.slowUntil=Math.max(p.slowUntil,now+z.slow*1000);io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:z.damage,color:z.color,character:'flame'});
    }}
  }
}
function tickRoom(room,now) {
  if(room.phase!=='game')return;
  for(const p of Object.values(room.players)){
    if(p.hp<=0)continue;
    if(p.shieldUntil&&now>=p.shieldUntil){p.shield=0;p.shieldUntil=0;} if(p.frozenUntil&&now>=p.frozenUntil){p.frozenUntil=0;p.stunUntil=0;damage(p,30,p.freezeOwner||'ice','#b8f5ff');p.freezeOwner=null;}
    if(p.buffUntil&&now>=p.buffUntil){p.buff=null;p.buffUntil=0;}
    if((p.poisonStacks||0)>0&&now>=(p.poisonNext||0)){p.poisonStacks--;damage(p,2,'poison','#79df60');p.poisonNext=now+500;} if(p.character==='grass'&&now-(p.lastGrassShield||0)>=10000){addShield(p,3,2);p.lastGrassShield=now;} for(let i=p.burns.length-1;i>=0;i--){const b=p.burns[i];if(now>=b.next){const dealt=damage(p,b.damage,'burn','#ff8148');io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:dealt,color:'#ff8148',character:'flame'});b.left--;b.next+=b.interval*1000;if(b.left<=0)p.burns.splice(i,1);}}
    for(let i=p.waveMarks.length-1;i>=0;i--){const mark=p.waveMarks[i];if(now>=mark.next){const dealt=damage(p,mark.damage,mark.owner,mark.color);io.to(room.id).emit('hitEffect',{x:p.x,y:p.y,damage:dealt,color:mark.color,character:'water'});mark.left--;mark.next+=1000;if(mark.left<=0)p.waveMarks.splice(i,1);}}
    let speed=CHARS[p.character].speed;
    if(p.buff==='wind'&&p.buffUntil>now)speed=204; if(p.buff==='haste'&&p.buffUntil>now)speed*=1.8; if(p.buff==='iceSpeed'&&p.buffUntil>now)speed*=1.4;
    if(p.slowSelfUntil>now)speed*=.48; if(p.regenUntil>now&&now>=(p.regenNext||0)){p.hp=Math.min(p.maxHp,p.hp+6);p.regenNext=now+1000;}
    if(p.slowUntil>now&&!(p.buff==='wind'&&p.buffUntil>now)&&!(p.worldTreeUntil>now&&p.character==='grass'))speed*=.48; if(p.worldTreeUntil>now&&p.character==='grass')speed*=1.9; if(p.absorbUntil>now)speed*=1.05;
    if(p.stunUntil<=now&&p.bindUntil<=now&&!(p.castingUntil>now)){let ix=p.input.x,iy=p.input.y;const len=Math.hypot(ix,iy)||1;let nx=ix/len,ny=iy/len;
      const ox=p.x,oy=p.y;p.x=clamp(p.x+nx*speed*TICK,PLAYER_R,W-PLAYER_R);p.y=clamp(p.y+ny*speed*TICK,PLAYER_R,H-PLAYER_R);
      for(const w of room.walls){if(!clearOfWalls(p,{walls:[w]})){p.x=ox;p.y=oy;break;}}
    }
    if(Math.abs(p.knockVx)+Math.abs(p.knockVy)>2){const ox=p.x,oy=p.y;p.x=clamp(p.x+p.knockVx*TICK,PLAYER_R,W-PLAYER_R);p.y=clamp(p.y+p.knockVy*TICK,PLAYER_R,H-PLAYER_R);if(!clearOfWalls(p,{walls:room.walls})){p.x=ox;p.y=oy;}p.knockVx*=.84;p.knockVy*=.84;}
    p.facing=p.input.angle;
    if(p.worldTreeUntil>now&&p.character==='grass'&&p.shield<5){addShield(p,5-p.shield,1.1);} if(p.buff==='flameTrail'&&p.buffUntil>now&&now-p.lastTrailAt>140&&(p.lastTrailX===undefined||Math.hypot(p.x-p.lastTrailX,p.y-p.lastTrailY)>10)){addZone(room,{type:'flameTrail',owner:p.id,x:p.x,y:p.y,radius:30,duration:10,expiresAt:now+10000,color:'#ff653d',tickEvery:650,damage:2,maxHits:25,skillId:p.trailSkillId});p.lastTrailAt=now;p.lastTrailX=p.x;p.lastTrailY=p.y;}
  }
  for(let i=room.projectiles.length-1;i>=0;i--){const b=room.projectiles[i],owner=room.players[b.owner],target=Object.values(room.players).find(p=>p.id!==b.owner);if(!owner||!target){room.projectiles.splice(i,1);continue;}
    const dx=b.vx*TICK,dy=b.vy*TICK,nx=b.x+dx,ny=b.y+dy;b.x=nx;b.y=ny;b.travelled+=Math.hypot(dx,dy);
    const blocked=b.character==='flame'&&b.kind==='e'?false:room.walls.some(w=>lineBlocked({x:b.x-dx,y:b.y-dy},b,w));
    if(blocked){room.projectiles.splice(i,1);continue;}
    if(b.effect?.wave&&dist(b,target)<b.radius+PLAYER_R&&!b.hitCount[target.id]){b.hitCount[target.id]=1;addZone(room,{type:'waterWavePool',owner:b.owner,x:b.x,y:b.y,radius:100,duration:3.5,expiresAt:now+3500,color:b.color,damage:5,tickEvery:1100,slow:1.1});room.projectiles.splice(i,1);continue;}
    else if(!b.effect?.wave&&dist(b,target)<b.radius+PLAYER_R){applyProjectileHit(room,b,target);room.projectiles.splice(i,1);continue;}
    if(b.travelled>=b.maxDistance||b.x<0||b.x>W||b.y<0||b.y>H){if(b.effect?.wave)addZone(room,{type:'waterWavePool',owner:b.owner,x:b.x,y:b.y,radius:100,duration:3.5,expiresAt:now+3500,color:b.color,damage:5,tickEvery:1100,slow:1.1});room.projectiles.splice(i,1);}
  }
  updateZones(room,now);
  room.walls=room.walls.filter(w=>w.permanent||w.expiresAt>now);
  const dead=Object.values(room.players).find(p=>p.hp<=0);if(dead){const winner=Object.values(room.players).find(p=>p.id!==dead.id);finish(room,winner?.id,'knockout');}
}
io.on('connection',socket=>{
  socket.data.uid=null;
  socket.on('authenticate',async ({token}={})=>{
    try{if(!adminDb){ // Firebase Admin verifies Firebase ID tokens on the server.
        socket.emit('authStatus',{ok:false,message:'서버 인증 검증이 아직 설정되지 않았어. Render에 Firebase Admin 서비스 계정 환경 변수를 등록해야 해.'});return;
      }
      const decoded=await adminSdk.auth().verifyIdToken(token);socket.data.uid=decoded.uid;socket.data.nickname=socket.data.nickname||decoded.name||decoded.email||'Player';
      socket.emit('authStatus',{ok:true,uid:decoded.uid});
    }catch(e){socket.data.uid=null;socket.emit('authStatus',{ok:false,message:'로그인 토큰 확인 실패. 다시 로그인해줘.'});}
  });
  socket.on('setProfile',d=>{if(!socket.data.uid)return;const n=String(d?.nickname||'').trim().slice(0,14);if(n)socket.data.nickname=n;const sp=['flash','heal','stab','snail','cleanse','shield','haste'].includes(d?.spell)?d.spell:'flash';socket.data.spell=sp;});
  socket.on('findMatch',async()=>{
    if(!socket.data.uid){socket.emit('queueStatus','먼저 Google 로그인을 해줘.');return;}
    if(playerRoom.has(socket.id))return;cleanQueue();
    const i=waiting.findIndex(id=>id!==socket.id);
    if(i>=0){const other=io.sockets.sockets.get(waiting.splice(i,1)[0]);if(other){
      for(const ss of [other,socket]){try{const snap=await adminDb.collection('players').doc(ss.data.uid).get();ss.data.score=snap.exists?(Number(snap.data().score)||0):0;}catch{ss.data.score=0;}}
      createRoom(other,socket);
    }else waiting.push(socket.id);}
    else if(!waiting.includes(socket.id)){waiting.push(socket.id);socket.emit('queueStatus','상대를 찾는 중...');}
  });
  socket.on('cancelMatch',()=>{const i=waiting.indexOf(socket.id);if(i>=0)waiting.splice(i,1);socket.emit('queueStatus','매칭이 취소됐어.');});
  socket.on('chooseCharacter',key=>{const room=rooms.get(playerRoom.get(socket.id));if(!room||room.phase!=='select'||!CHARS[key])return;const p=room.players[socket.id];p.character=key;p.hp=p.maxHp=300;if(Object.values(room.players).every(v=>v.character)){room.phase='game';room.startedAt=Date.now();room.players[Object.keys(room.players)[0]].x=250;room.players[Object.keys(room.players)[1]].x=750;}broadcast(room);});
  socket.on('input',d=>{const room=rooms.get(playerRoom.get(socket.id));if(!room||room.phase!=='game'||!d)return;const p=room.players[socket.id];if(!p)return;p.input={x:clamp(Number(d.x)||0,-1,1),y:clamp(Number(d.y)||0,-1,1),angle:Number.isFinite(d.angle)?d.angle:0};});
  socket.on('attack',d=>{const room=rooms.get(playerRoom.get(socket.id));if(!room||room.phase!=='game'||!d)return;const p=room.players[socket.id];if(!p||p.hp<=0)return;const kind=['basic','q','e','r','t','spell'].includes(d.kind)?d.kind:null;if(!kind)return;const angle=clamp(Number(d.angle)||0,-Math.PI*4,Math.PI*4);if(kind==='spell')castSpell(room,p,angle);else {if(p.stunUntil>Date.now()||p.bindUntil>Date.now())return;castSkill(room,p,kind,angle);}broadcast(room);});
  socket.on('disconnect',()=>{const i=waiting.indexOf(socket.id);if(i>=0)waiting.splice(i,1);const rid=playerRoom.get(socket.id);if(!rid)return;const room=rooms.get(rid);if(room&&!room.closed){const other=Object.values(room.players).find(p=>p.id!==socket.id);if(room.phase==='game'&&other)finish(room,other.id,'disconnect');else{room.closed=true;io.to(rid).emit('opponentLeft');rooms.delete(rid);}}playerRoom.delete(socket.id);});
});
setInterval(()=>{const now=Date.now();for(const room of rooms.values()){if(room.phase==='game'&&!room.closed)tickRoom(room,now);if(room.phase==='game'&&!room.closed&&now-(room.lastBroadcastAt||0)>=100){room.lastBroadcastAt=now;broadcast(room);}}},1000/30);
server.listen(PORT,()=>console.log(`TOPVIEW DUEL listening on ${PORT}`));
