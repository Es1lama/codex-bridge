import {monitor,asset,stream,disconnect} from './phone-monitor.mjs';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import {randomBytes,randomInt,createHash,X509Certificate} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';

const dir=path.resolve(process.argv[2]), read=name=>fs.readFileSync(path.join(dir,name));
const {host,port,reviewPort,expires,rooms}=JSON.parse(read('config.json'));
const html=fs.readFileSync(new URL('./mobile.html',import.meta.url),'utf8');
const local='127.0.0.1:'+reviewPort, fingerprint=new X509Certificate(read('cert.pem')).fingerprint256;
const random=()=>randomBytes(32).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const pending=new Map(), locks=new Set(), sent=new Map(), requests=new Map();
let paired=null, attempts=0;
if(expires<=Date.now())process.exit(0);
setTimeout(()=>process.exit(0),expires-Date.now());
function clean(){
  for(const [code,p] of pending)if(p.until<=Date.now())pending.delete(code);
}
setInterval(()=>{attempts=0;clean()},60000).unref();
function qr(){
  try{
    const QR=createRequire(import.meta.url)('/opt/homebrew/lib/node_modules/npm/node_modules/qrcode-terminal/vendor/QRCode');
    const q=new QR(-1,0);
    q.addData('https://'+host+'/');q.make();
    return Array.from({length:q.getModuleCount()},(_,i)=>Array.from({length:q.getModuleCount()},(_,j)=>q.isDark(i,j)?1:0));
  }catch{return []}
}
const matrix=qr();
async function bridge(room,route,body){
  const r=await fetch('http://127.0.0.1:'+room.port+'/api/'+route,{
    method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(18000),
    headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  if(!r.ok)throw Error();
  const data=await r.json();
  if(data.threadId!==room.thread)throw Error();
  return data;
}
function serve(admin){
  const authority=admin?local:host;
  return async function(req,res){
    const nonce=random();
    const send=(code,data={},type='application/json')=>{
      res.writeHead(code,{'Cache-Control':'no-store','Content-Type':type+'; charset=utf-8',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
      res.end(type==='text/html'?data:JSON.stringify(data));
    };
    try{
      if(req.headers.host!==authority||Date.now()>=expires)return send(403);
      if(!admin&&req.method==='GET'){
        if(req.url==='/monitor')return send(200,monitor(nonce),'text/html');
        if(asset(req,res))return;
      }
      if(req.url==='/'&&req.method==='GET')return send(200,html.replace('/*ADMIN*/false',String(admin)).replace('NONCE',nonce),'text/html');
      if(req.method!=='POST'||req.headers.origin!==(admin?'http://':'https://')+authority||
         req.headers['content-type']!=='application/json'||req.headers['x-bridge']!=='1')return send(403);
      const max=req.url==='/send'&&!admin&&paired&&hash(req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]||'')===paired.digest?5*1024*1024:24576;
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>max)return send(413);chunks.push(chunk);}
      const b=JSON.parse(Buffer.concat(chunks));
      if(!b||typeof b!=='object')return send(400);
      clean();
      if(admin){
        if(req.url==='/manage')return send(200,{host,expires,fingerprint,matrix,pairedAt:paired?.at||null});
        if(req.url==='/allow'){
          if(paired)return send(409);
          const p=pending.get(b.code);
          if(!p)return send(400);
          paired={digest:p.digest,at:Date.now()};
          pending.clear();
          return send(200);
        }
        if(req.url==='/revoke'){
          paired=null;disconnect();pending.clear();sent.clear();requests.clear();
          return send(200);
        }
        return send(403);
      }
      if(req.url==='/pair'){
        if(paired)return send(409);
        if(++attempts>18||pending.size>=36)return send(429);
        let code;
        do{code=String(randomInt(100000000)).padStart(8,'0')}while(pending.has(code));
        const token=random(),until=Math.min(expires,Date.now()+180000);
        pending.set(code,{digest:hash(token),until});
        return send(200,{code,token,until});
      }
      // Keep phone identity scoped to this HTTPS origin, never in a cross-port cookie.
      const credential=req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
      if(!credential)return send(401);
      const digest=hash(credential);
      if(req.url==='/check'&&!paired){
        for(const [code,p] of pending)if(p.digest===digest)return send(202,{code,until:p.until});
      }
      if(!paired||digest!==paired.digest)return send(401);
      const owner=paired;
      if(req.url==='/check')return send(200,{names:rooms.map(r=>r.name),expires});
      if(req.url==='/logout'){paired=null;disconnect();sent.clear();requests.clear();return send(200);}
      if(!Number.isInteger(b.room)||!rooms[b.room])return send(400);
      const room=rooms[b.room];
      if(req.url==='/events')return await stream(req,res,room,()=>owner===paired&&Date.now()<expires,send);
      if(req.url==='/view'){
        const last=await bridge(room,'last-message');
        if(owner!==paired)return send(401);
        const outgoing=sent.get(b.room);
        return send(200,{status:last.turnStatus,turn:last.turnId,reply:last.lastMessage||'',
          message:outgoing?.turn===last.turnId?outgoing.text:''});
      }
      if(!['/send','/interrupt','/retry','/restart'].includes(req.url))return send(403);
      if(req.url==='/send'&&(typeof b.text!=='string'||!b.text.trim()))return send(400);
      if(typeof b.id!=='string'||!/^[a-f0-9]{32}$/.test(b.id))return send(400);
      if(requests.has(b.id))return send(409);
      if(locks.has(b.room))return send(409);
      locks.add(b.room);
      try{
        const h=await bridge(room,'health');
        if(owner!==paired||Date.now()>=expires)return send(401);
        const active=h.activeTurnId||null;
        if(active!==(b.steer||null))return send(409);
        if(req.url!=='/restart'&&(!h.ok||!['running','ready'].includes(h.status)))return send(409);
        if(req.url==='/interrupt'&&!active)return send(409);
        if(req.url==='/retry'){
          const last=await bridge(room,'last-message');
          if(!last.turnId||last.turnId!==b.last)return send(409);
        }
        if(owner!==paired||Date.now()>=expires)return send(401);
        requests.set(b.id,true);
        if(requests.size>1024)requests.delete(requests.keys().next().value);
        const target={expectedThreadId:room.thread,expectedTurnId:active};
        if(req.url!=='/send'){
          const route=req.url.slice(1);
          const resp=await fetch('http://127.0.0.1:'+room.port+'/api/'+route,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify(route==='retry'?{...target,expectedLastTurnId:b.last}:target)});
          const result=await resp.json();
          if(owner!==paired||Date.now()>=expires)return send(401);
          if(!resp.ok||!result.ok)return send(409);
          if(route==='interrupt'?result.interruptedTurnId!==active:result.threadId!==room.thread)return send(409);
          return send(200,{ok:true});
        }
        const r=await bridge(room,'send',{...target,text:b.text,sender:'已配对手机',idleOnly:!active});
        if(!r.ok||!r.turnId)throw Error();
        if(owner!==paired)return send(401);
        sent.set(b.room,{turn:r.turnId,text:b.text});
        return send(200,{turn:r.turnId,steered:!!r.steered});
      }finally{locks.delete(b.room);}
    }catch{return send(502);}
  };
}
const opts={requestTimeout:15000,headersTimeout:10000,maxHeaderSize:4096};
const phone=https.createServer({...opts,key:read('key.pem'),cert:read('cert.pem'),minVersion:'TLSv1.2',handshakeTimeout:6000},serve(false));
phone.maxConnections=16;
phone.listen(port,'127.0.0.1');
http.createServer(opts,serve(true)).listen(reviewPort,'127.0.0.1');
