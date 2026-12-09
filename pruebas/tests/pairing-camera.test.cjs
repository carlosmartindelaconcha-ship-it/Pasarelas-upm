'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createState}=require('../src/joint/session-state.js');
const source=fs.readFileSync(path.join(__dirname,'../src/joint/webrtc-transport.js'),'utf8');
const sdp='v=0\r\na=candidate:1 1 udp 123 device.local 5000 typ host\r\n';
const token=value=>'J1.'+btoa(JSON.stringify(value)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const offer=()=>({v:4,network:'local',kind:'offer',host:'host',peer:'guest',session:'session',expires:Date.now()+60000,sdp:{type:'offer',sdp}});
function stream(){
  const listeners={};
  const track={readyState:'live',enabled:true,stops:0,
    stop(){this.readyState='ended';this.stops++;},
    addEventListener(type,fn){listeners[type]=fn;},
    end(){this.readyState='ended';listeners.ended?.();}};
  return {track,getTracks:()=>[track],getVideoTracks:()=>[track]};
}
function fixture(options={}){
  const elements=new Map(),frames=new Map(),timers=new Map(),pageEvents={},calls=[],errors=[],tasks=[];
  const streams=[],pcs=[];let serial=0,time=1000,qr=null;
  const $=id=>{
    if(!elements.has(id))elements.set(id,{value:'local',textContent:'',hidden:true,disabled:false,open:false,
      srcObject:null,readyState:4,videoWidth:640,videoHeight:480,
      replaceChildren(){},showModal(){this.open=true;},close(){this.open=false;},
      async play(){if(options.playError)throw Error('play failed');}});
    return elements.get(id);
  };
  const s=createState(()=>String(++serial));s.role=options.guest?null:'host';s.id='host';s.session='session';
  const active=()=>!!s.scan?.getVideoTracks().some(t=>t.readyState==='live'&&t.enabled);
  class PC {
    constructor(config){calls.push('peer');this.cameraAtConstruction=active();this.config=config;pcs.push(this);
      this.iceGatheringState='complete';this.signalingState='stable';this.iceConnectionState='new';this.connectionState='new';this.listeners=new Map();}
    createDataChannel(){return {readyState:'connecting',send(){}};}
    async createOffer(){if(options.offerError)throw Error('offer failed');return {type:'offer',sdp};}
    async createAnswer(){calls.push('answer');assert.equal(active(),true);return {type:'answer',sdp};}
    async setLocalDescription(d){assert.equal(active(),true);this.localDescription=d;
      this.signalingState=d.type==='offer'?'have-local-offer':'stable';
      this.onicecandidate?.({candidate:{candidate:sdp.split('\r\n')[1].slice(2),type:'host',protocol:'udp'}});
      if(options.gatherPending)this.iceGatheringState='gathering';}
    async setRemoteDescription(d){if(options.remoteError)throw Error('remote failed');this.remoteDescription=d;}
    addEventListener(name,fn){this.listeners.set(name,fn);}
    removeEventListener(name){this.listeners.delete(name);}
    close(){this.signalingState='closed';this.connectionState='closed';}
  }
  const ctx={console,TextEncoder,TextDecoder,Uint8Array,Blob,Response,Map,Set,Date,JSON,Number,Math,Promise,Error,performance:{now:()=>time},
    atob,btoa,RTCPeerConnection:PC,document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:[],width:1,height:1})})})},
    navigator:{userAgent:options.ua||'Mozilla/5.0 (Android) Firefox/149.0',mediaDevices:{getUserMedia:constraints=>{
      calls.push('camera');assert.equal(constraints.audio,false);
      if(options.mediaError)return Promise.reject(Error('camera denied'));
      if(options.request)return options.request();
      const st=stream();streams.push(st);return Promise.resolve(st);
    }}},
    jsQR:()=>qr?{data:qr}:null,qrcode:()=>({addData(){},make(){},createSvgTag:()=>'<svg/>'}),
    setTimeout:(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
    setInterval:()=>++serial,clearInterval(){},
    requestAnimationFrame:fn=>{const id=++serial;frames.set(id,fn);return id;},cancelAnimationFrame:id=>frames.delete(id),
    addEventListener:(name,fn)=>{pageEvents[name]=fn;}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/joint/hotspot-ice.js'),'utf8'),ctx);
  vm.runInNewContext(source,ctx);
  const transport=ctx.VWOMATransport.createTransport({s,VERSION:4,STUN_SERVERS:[],MAX_PEERS:8,MAX_TOKEN:50000,MAX_MESSAGE:90000,
    QR_CHUNK_SIZE:430,MAX_QR_PAGES:256,uid:()=>String(++serial).padStart(12,'0'),now:()=>time,finite:Number.isFinite,$,
    running:()=>false,tell:()=>{},incident:()=>{},guard:fn=>()=>{const task=Promise.resolve().then(fn).catch(e=>errors.push(e));tasks.push(task);return task;},
    tab:()=>{},open:()=>{},workspace:()=>{},requireHostEdit:()=>{},localStatus:()=>{},renderDevices:()=>{},savePlan:()=>{},renderPlan:()=>{},startSync:()=>{},onMessage:()=>{}});
  return {s,$,transport,calls,streams,pcs,errors,timers,pageEvents,active,
    async scan(value){qr=value;time+=200;const pending=[...frames.values()];frames.clear();for(const fn of pending)fn();await Promise.all(tasks);},
    open(p){const ch=p.channel||{send(){}};ch.readyState='open';if(p.channel)ch.onopen();else transport.wireChannel(p,ch);},
  };
}
test('host gets camera before WebRTC, reuses it for QR, and releases it only when channel opens',async()=>{
  const f=fixture();await f.transport.invite();const p=[...f.s.peers.values()][0];
  assert.deepEqual(f.calls,['camera','peer']);assert.equal(f.pcs[0].cameraAtConstruction,true);
  assert.equal(p.cameraAtQr,true);assert.equal(f.active(),true);assert.ok(f.s.qrPages.length);
  await f.transport.scanCode();assert.equal(f.streams.length,1);
  await f.scan(token({...offer(),kind:'answer',peer:p.id,sdp:{type:'answer',sdp}}));
  assert.deepEqual(f.errors,[]);assert.equal(f.active(),true);assert.equal(f.$('jointScanner').hidden,true);
  f.open(p);assert.equal(f.active(),false);assert.equal(f.streams[0].track.stops,1);
});
for(const ua of ['Mozilla/5.0 (Android) Firefox/149.0','Mozilla/5.0 (iPhone) Safari/605.1']){
  test('participant keeps the QR camera during waiting, answer gathering and display: '+ua,async()=>{
    const f=fixture({guest:true,ua});await f.transport.scanCode();await f.scan(token(offer()));
    assert.deepEqual(f.errors,[]);assert.equal(f.s.peers.size,0);assert.equal(f.active(),true);
    assert.equal(f.$('jointScanner').hidden,true);assert.equal(f.$('jointStopScan').hidden,false);
    await f.transport.createGuestAnswer();const p=f.s.peers.get('host');
    assert.deepEqual(f.calls,['camera','peer','peer','answer']);assert.equal(f.streams.length,1);
    assert.ok(f.pcs.every(pc=>pc.cameraAtConstruction));assert.equal(f.pcs[1].signalingState,'closed');
    assert.equal(p.pc.remoteDescription.sdp,sdp);
    assert.equal(p.cameraAtCreation,true);assert.equal(p.cameraAtQr,true);assert.equal(f.active(),true);
    assert.ok(p.diagnostics.some(x=>x.event==='candidato'&&x.detail.includes('cámara activa: sí')));
    f.open(p);assert.equal(f.streams[0].track.stops,1);
    const diagnostic=f.transport.diagnosticText(p,'test');
    assert.match(diagnostic,/Cámara activa ahora: no/);assert.match(diagnostic,/Cámara activa al crear WebRTC: sí/);
    assert.match(diagnostic,/Cámara activa al preparar el QR: sí/);
  });
}
test('denied camera creates no connection or QR',async()=>{
  const f=fixture({mediaError:true});await assert.rejects(f.transport.invite(),/camera denied/);
  assert.equal(f.pcs.length,0);assert.equal(f.s.qrPages.length,0);assert.equal(f.active(),false);
});
test('closing during a pending camera permission stops a late stream and creates no peer',async()=>{
  let grant;const st=stream();const f=fixture({request:()=>new Promise(resolve=>grant=resolve)});
  const attempt=f.transport.invite();await f.transport.stopScan({type:'close'});grant(st);
  await assert.rejects(attempt,/cancelado/);assert.equal(st.track.stops,1);assert.equal(f.pcs.length,0);
});
test('late permission from a cancelled attempt cannot replace the next scanner camera',async()=>{
  const grants=[];const f=fixture({request:()=>new Promise(resolve=>grants.push(resolve))});
  const first=f.transport.scanCode();await f.transport.stopScan();const second=f.transport.scanCode();
  const old=stream(),current=stream();grants[1](current);await second;grants[0](old);
  await assert.rejects(first,/cancelado/);assert.equal(old.track.stops,1);assert.equal(f.s.scan,current);assert.equal(f.active(),true);
  await f.transport.stopScan();assert.equal(current.track.stops,1);
});
test('failed offer and failed answer release the camera',async()=>{
  const host=fixture({offerError:true});await assert.rejects(host.transport.invite(),/offer failed/);
  assert.equal(host.streams[0].track.stops,1);assert.equal(host.s.peers.size,0);
  const guest=fixture({guest:true,remoteError:true});await guest.transport.scanCode();await guest.scan(token(offer()));
  await assert.rejects(guest.transport.createGuestAnswer(),/remote failed/);
  assert.equal(guest.streams[0].track.stops,1);assert.equal(guest.s.peers.size,0);
});
test('ICE timeout releases the camera and preserves an already connected participant',async()=>{
  const f=fixture();const connected=f.transport.newPeer('kept');connected.opened=true;connected.channel={readyState:'open'};
  await f.transport.invite();const p=f.s.peers.get(f.s.currentInvite);
  const timeout=f.timers.get(p.pairTimer);timeout.fn();
  assert.equal(f.active(),false);assert.equal(p.pairFailed,true);assert.equal(connected.pc.connectionState,'new');
});
test('gathering timeout releases the camera without producing a QR',async()=>{
  const f=fixture({gatherPending:true});const attempt=f.transport.invite();
  for(let i=0;i<20&&!f.timers.size;i++)await Promise.resolve();
  const timeout=[...f.timers.values()].find(x=>x.ms===15000);assert.ok(timeout);timeout.fn();
  await assert.rejects(attempt,/15 segundos/);assert.equal(f.active(),false);assert.equal(f.s.qrPages.length,0);
});
test('invalid scanned token releases the camera',async()=>{
  const f=fixture({guest:true});await f.transport.scanCode();await f.scan('invalid');
  assert.equal(f.errors.length,1);assert.equal(f.active(),false);assert.equal(f.pcs.length,0);
});
test('preview failure releases the stream',async()=>{
  const f=fixture({playError:true});await assert.rejects(f.transport.scanCode(),/play failed/);
  assert.equal(f.active(),false);assert.equal(f.streams[0].track.stops,1);
});
test('manual stop, page exit and an ended track release the camera',async()=>{
  const manual=fixture();await manual.transport.invite();await manual.transport.stopScan({type:'click'});assert.equal(manual.active(),false);
  const page=fixture();await page.transport.invite();page.pageEvents.pagehide();assert.equal(page.active(),false);
  const ended=fixture();await ended.transport.invite();const p=ended.s.peers.get(ended.s.currentInvite);ended.streams[0].track.end();
  assert.equal(ended.active(),false);assert.equal(p.pairFailed,true);
});
