'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Observer=require('../src/joint/setup-observer.js');
const Planner=require('../src/joint/setup-planner.js');

const escape=value=>String(value??'').replace(/[&<>"']/g,ch=>({
 '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[ch]));
function fixture(){
 const plan={length:30,width:3,points:[
  {id:'P1',name:'P1',x:3,y:1,axis:'z',angle:0,kind:'sensor'},
  {id:'P2',name:'P2',x:15,y:1,axis:'z',angle:0,kind:'sensor'},
  {id:'P3',name:'P3',x:27,y:1,axis:'z',angle:0,kind:'sensor'},
  {id:'A1',name:'A1',x:0,y:1,axis:'z',angle:0,kind:'support'}
 ]};
 const host={role:'host',id:'H',name:'Maestro',
  peers:new Map([
   ['G1',{id:'G1',name:'Android'}],
   ['G2',{id:'G2',name:'iPhone'}]
  ]),plan,
  setupMasterChoice:'P2',
  setupPlan:{selectedIndex:0,activeIndex:null,masterPointId:'P2',setups:[
   {assignments:[{deviceId:'H',pointId:'P2'},{deviceId:'G1',pointId:'P1'}],measuredRunId:null,completedRunId:null},
   {assignments:[{deviceId:'H',pointId:'P2'},{deviceId:'G2',pointId:'P3'}],measuredRunId:null,completedRunId:null}
  ]}
 };
 const guest={role:'guest',id:'G1',session:'session-1',remoteSetups:null,remoteSetupsViewKey:null};
 const nodes=new Map();
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{hidden:false,textContent:'',innerHTML:''});
  return nodes.get(id);
 };
 const observer=Observer.createController({s:guest,$,escape});
 return {host,guest,$,observer};
}
test('host sends a finite, read-only snapshot with all decisions and points',()=>{
 const f=fixture(),snapshot=Observer.snapshot(f.host,1,true);
 assert.equal(Observer.validSnapshot(snapshot),true);
 assert.equal(snapshot.masterId,'H');
 assert.deepEqual(snapshot.devices.map(d=>d.code),['M','P1','P2']);
 assert.equal(snapshot.setups.length,2);
 assert.deepEqual(snapshot.setups[0].assignments,[{deviceId:'H',pointId:'P2'},{deviceId:'G1',pointId:'P1'}]);
 assert.equal(JSON.stringify(snapshot).includes('rawSamples'),false);
});
test('guest displays all setups, selected one and own point without editing controls',()=>{
 const f=fixture();
 assert.equal(f.observer.receive(Observer.snapshot(f.host,1,true)),true);
 assert.equal(f.$('jointGuestSetupTotal').textContent,'2');
 assert.equal(f.$('jointGuestSetupComplete').textContent,'0');
 assert.equal(f.$('jointGuestSetupMyPoint').textContent,'—');
 assert.match(f.$('jointGuestSetupList').innerHTML,/Setup 1/);
 assert.match(f.$('jointGuestSetupList').innerHTML,/Setup 2/);
 assert.match(f.$('jointGuestSetupList').innerHTML,/Tu punto:/);
 assert.ok(f.$('jointGuestSetupMap').innerHTML.includes('<svg'));
 assert.match(f.$('jointGuestSetupMap').innerHTML,/P1 · P1/);
 assert.match(f.$('jointGuestSetupList').innerHTML,/P1 · P1/);
 assert.equal(f.$('jointGuestSetupDetail').hidden,false);
 assert.equal(f.observer.receive(Observer.snapshot(f.host,1,true)),false,'duplicate revision ignored');
});
test('guest follows host selection and activation, then recorded and completed stages',()=>{
 const f=fixture();
 f.observer.receive(Observer.snapshot(f.host,1,true));
 f.host.setupPlan.selectedIndex=1;
 f.observer.receive(Observer.snapshot(f.host,2,true));
 assert.match(f.$('jointGuestSetupList').innerHTML,/Seleccionado/);
 assert.equal(f.$('jointGuestSetupFocus').textContent,'Setup 2');
 f.host.setupPlan.selectedIndex=0;
 f.host.setupPlan.activeIndex=0;
 f.observer.receive(Observer.snapshot(f.host,3,true));
 assert.equal(f.$('jointGuestSetupMyPoint').textContent,'P1');
 assert.match(f.$('jointGuestSetupStatus').textContent,/activado/);
 f.host.setupPlan.setups[0].measuredRunId='run-1';
 f.observer.receive(Observer.snapshot(f.host,4,true));
 assert.match(f.$('jointGuestSetupList').innerHTML,/Registrado/);
 f.host.setupPlan.setups[0].completedRunId='run-1';
 f.observer.receive(Observer.snapshot(f.host,5,true));
 assert.equal(f.$('jointGuestSetupComplete').textContent,'1');
 assert.match(f.$('jointGuestSetupList').innerHTML,/Completado/);
});
test('ignored stale, malformed or oversized setup messages preserve the guest view',()=>{
 const f=fixture();
 const current=Observer.snapshot(f.host,2,true);
 f.observer.receive(current);
 const old=Observer.snapshot(f.host,1,true);
 assert.equal(f.observer.receive(old),false);
 const huge=Observer.snapshot(f.host,3,true);
 huge.setups=Array.from({length:65},()=>({}));
 assert.equal(f.observer.receive(huge),false);
 const forged=Observer.snapshot(f.host,3,true);
 forged.setups[0].assignments[1].pointId='<script>';
 assert.equal(f.observer.receive(forged),false);
 assert.equal(f.guest.remoteSetups.revision,2);
 assert.equal(f.$('jointGuestSetupTotal').textContent,'2');
});
test('participant planner hides all host controls and leaves only informative view',()=>{
 const s={role:'guest'};
 const nodes=new Map();
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{hidden:false});
  return nodes.get(id);
 };
 let rendered=0;
 const ctl=Planner.createController({
  s,$,escape,requireHostEdit:()=>{throw Error('Host only');},running:()=>false,
  savePlan:()=>{},tell:()=>{},tab:()=>{},renderDevices:()=>{},
  renderGuestSetups:()=>{rendered++;}
 });
 ctl.renderSetups();
 assert.equal(rendered,1);
 for(const id of ['jointSetupConfiguration','jointSetupCampaign','jointSetupTracking'])
  assert.equal($(id).hidden,true,id);
 assert.equal($('jointGuestSetupView').hidden,false);
});
test('host changes send snapshots through the existing WebRTC channel',()=>{
 const joint=fs.readFileSync(path.join(__dirname,'..','src','joint','joint-app.js'),'utf8');
 const planner=fs.readFileSync(path.join(__dirname,'..','src','joint','setup-planner.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
 assert.match(joint,/broadcast\(\{type:'SETUPS_STATE',state:hostSetupSnapshot\(\)\}\)/);
 assert.match(joint,/if\(m\.type==='SETUPS_STATE'&&s\.role==='guest'\)/);
 assert.match(joint,/send\(p,\{type:'SETUPS_STATE',state:hostSetupSnapshot\(\)\}\)/);
 assert.match(planner,/onSetupChanged\(\)/);
 assert.match(html,/id="jointGuestSetupView"/);
 assert.match(html,/src\/joint\/setup-observer\.js\?/);
});
