const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {WebSocketServer}=require('ws');
const PORT=process.env.PORT||3000;
const TEACHER_KEY=process.env.TEACHER_KEY||crypto.randomBytes(6).toString('hex');
const KEYS=Object.entries(process.env).filter(([k,v])=>(k==='TEACHER_KEY'||/^TEACHER_KEY_/.test(k))&&v).map(([k,v])=>v);if(!KEYS.includes(TEACHER_KEY))KEYS.push(TEACHER_KEY);
const ROOM_HOURS=24;
const rooms=new Map(); // token -> {expires,pages,chat,clients}
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml'};
function send(res,code,body,type='application/json'){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body)}
function serveFile(res,f){fs.readFile(f,(e,d)=>e?send(res,404,'not found','text/plain'):send(res,200,d,MIME[path.extname(f)]||'application/octet-stream'))}
const STUN=[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun.cloudflare.com:3478']}];
let iceCache=null,iceAt=0;
async function getIce(){const app=process.env.METERED_APP,key=process.env.METERED_KEY;
  if(!app||!key)return STUN;
  if(iceCache&&Date.now()-iceAt<600e3)return iceCache;
  const r=await fetch('https://'+encodeURIComponent(app)+'.metered.live/api/v1/turn/credentials?apiKey='+encodeURIComponent(key),{signal:AbortSignal.timeout(4000)});
  if(!r.ok)return iceCache||STUN;const j=await r.json();if(!Array.isArray(j))return iceCache||STUN;
  iceCache=[STUN[0],...j.map(x=>({urls:x.urls,username:x.username,credential:x.credential}))];iceAt=Date.now();return iceCache}
const pdfDir=path.join(__dirname,'node_modules/pdfjs-dist/build');
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x');
  if(req.method==='POST'&&u.pathname==='/api/rooms'){
    let b='';req.on('data',c=>{b+=c;if(b.length>1e4)req.destroy()});
    req.on('end',()=>{let j={};try{j=JSON.parse(b)}catch{}
      if(typeof j.key!=='string'||!j.key||!KEYS.includes(j.key))return send(res,403,'{"error":"bad key"}');
      const token=crypto.randomBytes(16).toString('base64url');
      const owner=crypto.randomBytes(16).toString('base64url');rooms.set(token,{owner,banned:new Set(),expires:Date.now()+ROOM_HOURS*3600e3,page:0,files:[],pages:[{w:1000,h:2100,bg:null,strokes:[]}],chat:[],clients:new Set()});
      send(res,200,JSON.stringify({token,owner,url:'/r/'+token,expiresInHours:ROOM_HOURS}));});
    return;}
  if(u.pathname==='/api/ice'){const r=rooms.get(u.searchParams.get('room'));if(!r||r.expires<Date.now())return send(res,403,'{"error":"denied"}');
    getIce().then(l=>send(res,200,JSON.stringify({iceServers:l})),()=>send(res,200,JSON.stringify({iceServers:STUN})));return;}
  if(u.pathname==='/.well-known/assetlinks.json')return send(res,200,JSON.stringify([{relation:['delegate_permission/common.handle_all_urls'],target:{namespace:'android_app',package_name:'com.teacherboard.app',sha256_cert_fingerprints:['37:DE:36:DA:EB:E9:DE:6C:82:0C:B6:E1:14:76:04:60:91:FD:74:55:5A:4F:78:B4:B1:84:D2:B4:B4:BC:1A:44']}}]));
  if(u.pathname.startsWith('/r/')){const r=rooms.get(u.pathname.slice(3));
    if(!r||r.expires<Date.now())return send(res,404,'<meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;text-align:center;padding:3em">الرابط غير صالح أو انتهى<br>Invalid or expired link<br><br><a href="/" style="display:inline-block;font-size:20px;padding:14px 28px;background:#16a34a;color:#fff;border-radius:12px;text-decoration:none;font-weight:bold">الرئيسية / غرفة جديدة</a><script>setTimeout(function(){location.replace("/")},6000)</script>','text/html;charset=utf-8');
    return serveFile(res,path.join(__dirname,'room.html'));}
  if(u.pathname.startsWith('/pdfjs/')){const n=path.basename(u.pathname);return serveFile(res,path.join(pdfDir,n));}
  const p=u.pathname==='/'?'/index.html':u.pathname;
  if(!['/index.html','/manifest.webmanifest','/icon.svg'].includes(p))return send(res,404,'not found','text/plain');
  const f=path.join(__dirname,p);
  serveFile(res,f);
});
const wss=new WebSocketServer({server,maxPayload:30e6});
wss.on('connection',(ws,req)=>{
  const u=new URL(req.url,'http://x');const token=u.searchParams.get('room');
  const room=rooms.get(token);
  if(!room||room.expires<Date.now()){ws.close(4403,'denied');return}
  const uid=String(u.searchParams.get('u')||'').slice(0,20);
  if(room.banned.has(uid)){ws.close(4404,'kicked');return}
  ws.uid=uid;ws.pname=String(u.searchParams.get('n')||'').slice(0,20)||'?';ws.cid=crypto.randomBytes(4).toString('hex');
  const ot=u.searchParams.get('o');ws.owner=!!ot&&ot.length===room.owner.length&&crypto.timingSafeEqual(Buffer.from(ot),Buffer.from(room.owner));
  room.clients.add(ws);
  const people=()=>{if(!room.clients.size)return;const m=JSON.stringify({t:'people',list:[...room.clients].map(c=>({id:c.cid,name:c.pname,owner:c.owner}))});for(const c of room.clients)if(c.owner&&c.readyState===1)c.send(m)};
  const bc=(m,except)=>{const s=JSON.stringify(m);for(const c of room.clients)if(c!==except&&c.readyState===1)c.send(s)};
  ws.send(JSON.stringify({t:'init',pages:room.pages,chat:room.chat,expires:room.expires,now:Date.now(),hours:ROOM_HOURS,n:room.clients.size,owner:ws.owner,me:ws.cid,page:room.page||0,files:room.files}));
  const callst=()=>bc({t:'callstate',list:[...room.clients].filter(c=>c.incall).map(c=>({id:c.cid,name:c.pname}))});
  bc({t:'count',n:room.clients.size});people();callst();
  ws.on('message',d=>{let m;try{m=JSON.parse(d)}catch{return}
    const pg=room.pages[m.page];
    if(m.t==='rtc'){const to=[...room.clients].find(c=>c.cid===m.to&&c.incall);if(ws.incall&&to&&to.readyState===1&&m.d&&JSON.stringify(m.d).length<20000)to.send(JSON.stringify({t:'rtc',from:ws.cid,d:m.d}));return}
    if(m.t==='page'){if(ws.owner&&Number.isInteger(m.page)&&m.page>=0&&m.page<room.pages.length){room.page=m.page;bc({t:'page',page:m.page},ws)}return}
    if(m.t==='calljoin'){if(ws.incall)return;const n=[...room.clients].filter(c=>c.incall).length;if(n>=6){ws.send(JSON.stringify({t:'callfull'}));return}ws.incall=true;callst();return}
    if(m.t==='callleave'){ws.incall=false;callst();return}
    if(m.t==='end'){if(!ws.owner)return;for(const c of [...room.clients])c.close(4405,'ended');rooms.delete(token);return}
    if(m.t==='kick'){if(!ws.owner)return;for(const c of [...room.clients])if(c.cid===m.id&&!c.owner){room.banned.add(c.uid);c.close(4404,'kicked')}return}
    if(m.t==='stroke'&&pg){const s={c:String(m.c).slice(0,9),s:+m.s||3,e:!!m.e,p:m.p.slice(0,20000),u:String(m.u||'').slice(0,20)};if(m.sh){s.sh=String(m.sh).slice(0,8);s.i=String(m.i||'').slice(0,12)}pg.strokes.push(s);bc({t:'stroke',page:m.page,s},ws)}
    else if(m.t==='sedit'&&pg&&Array.isArray(m.p)){const st=pg.strokes.find(x=>x.sh&&x.i&&x.i===String(m.i));if(st){st.p=m.p.slice(0,20000).map(Number);bc({t:'redraw',page:m.page,strokes:pg.strokes})}}
    else if(m.t==='sdel'&&pg){const n=pg.strokes.length;pg.strokes=pg.strokes.filter(x=>!(x.sh&&x.i&&x.i===String(m.i)));if(pg.strokes.length!==n)bc({t:'redraw',page:m.page,strokes:pg.strokes})}
    else if(m.t==='seg'&&pg&&Array.isArray(m.p)){bc({t:'seg',page:m.page,s:{c:String(m.c).slice(0,9),s:+m.s||3,e:!!m.e,p:m.p.slice(0,2000).map(Number)}},ws)}
    else if(m.t==='chat'){const c={name:String(m.name||'').slice(0,20),text:String(m.text||'').slice(0,1000),ts:Date.now()};room.chat.push(c);if(room.chat.length>500)room.chat.shift();bc({t:'chat',c})}
    else if(m.t==='clear'&&pg){pg.strokes=[];bc({t:'clear',page:m.page})}
    else if(m.t==='undo'&&pg){const i=pg.strokes.map(x=>x.u).lastIndexOf(String(m.u||'').slice(0,20));if(i>=0)pg.strokes.splice(i,1);bc({t:'redraw',page:m.page,strokes:pg.strokes})}
    else if(m.t==='closefile'&&ws.owner){const i=room.files.findIndex(f=>f.id===String(m.id||''));if(i<0)return;const f=room.files[i];
      if(f.first<0||f.first+f.count>room.pages.length||room.pages.length-f.count<1)return;
      room.files.splice(i,1);room.pages.splice(f.first,f.count);
      if(room.page>=f.first+f.count)room.page-=f.count;else if(room.page>=f.first)room.page=Math.min(f.first,room.pages.length-1);if(room.page<0||room.page>=room.pages.length)room.page=0;
      for(const g of room.files)if(g.first>f.first)g.first-=f.count;
      bc({t:'delpages',first:f.first,count:f.count});bc({t:'files',files:room.files})}
    else if(m.t==='delpages'&&Number.isInteger(m.first)&&Number.isInteger(m.count)&&m.count>0&&m.first>=0&&m.first+m.count<=room.pages.length&&room.pages.length-m.count>=1){room.pages.splice(m.first,m.count);if(room.page>=m.first+m.count)room.page-=m.count;else if(room.page>=m.first)room.page=Math.min(m.first,room.pages.length-1);if(room.page<0||room.page>=room.pages.length)room.page=0;room.files=room.files.filter(f=>{if(f.first+f.count<=m.first)return true;if(f.first>=m.first+m.count){f.first-=m.count;return true}return false});bc({t:'delpages',first:m.first,count:m.count});bc({t:'files',files:room.files})}
    else if(m.t==='addpages'&&Array.isArray(m.pages)&&m.pages.length<=100){const first=room.pages.length;for(const p of m.pages)room.pages.push({w:+p.w,h:+p.h,bg:p.bg,strokes:[]});if(typeof m.name==='string'&&m.name.trim()){room.files.push({id:crypto.randomBytes(4).toString('hex'),name:m.name.trim().slice(0,80),first,count:m.pages.length});bc({t:'files',files:room.files})}bc({t:'pages',pages:room.pages.slice(first),first})}
    else if(m.t==='addblank'){room.pages.push({w:1000,h:2100,bg:null,strokes:[]});bc({t:'pages',pages:room.pages.slice(-1),first:room.pages.length-1})}
  });
  ws.on('close',()=>{room.clients.delete(ws);ws.incall=false;callst();bc({t:'count',n:room.clients.size});people()});
});
setInterval(()=>{for(const [k,r] of rooms)if(r.expires<Date.now()){for(const c of r.clients)c.close(4403,'expired');rooms.delete(k)}},60000);
console.log('key vars:',Object.entries(process.env).filter(([k])=>/^TEACHER_KEY/.test(k)).map(([k,v])=>k+'='+v.length+(/^\w+$/.test(v)?'':'(nonword)')).join(' '));
server.listen(PORT,()=>console.log('Teacher key:',TEACHER_KEY,'port',PORT));
