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
 assert.match(html,/src\/joint\/setup-observer\.js\?v=20261210-measure-follow-v2/);
 assert.match(html,/src\/joint\/joint-app\.js\?v=20261210-measure-follow-v2/);
});

test('participant is notified only when the host activates a new setup',()=>{
 const f=fixture(),activated=[];
 const observer=Observer.createController({s:f.guest,$:f.$,escape,onActivated:index=>activated.push(index)});
 assert.equal(observer.receive(Observer.snapshot(f.host,1,true)),true);
 assert.deepEqual(activated,[],'selecting a setup does not scroll');
 f.host.setupPlan.selectedIndex=1;
 observer.receive(Observer.snapshot(f.host,2,true));
 assert.deepEqual(activated,[],'selection is not activation');
 f.host.setupPlan.activeIndex=1;
 observer.receive(Observer.snapshot(f.host,3,true));
 assert.deepEqual(activated,[1]);
 f.host.setupPlan.setups[1].measuredRunId='run-1';
 observer.receive(Observer.snapshot(f.host,4,true));
 assert.deepEqual(activated,[1],'status updates must not scroll again');
 assert.equal(observer.receive(Observer.snapshot(f.host,4,true)),false);
 assert.deepEqual(activated,[1],'duplicate revisions must not scroll');
 f.host.setupPlan.activeIndex=null;
 observer.receive(Observer.snapshot(f.host,5,true));
 assert.deepEqual(activated,[1]);
 f.host.setupPlan.activeIndex=0;
 f.host.setupPlan.selectedIndex=0;
 observer.receive(Observer.snapshot(f.host,6,true));
 assert.deepEqual(activated,[1,0],'next activation scrolls exactly once');
});

test('participant follows the host into measurement once, including a late setup snapshot',()=>{
 const f=fixture(),activated=[],opened=[];
 const observer=Observer.createController({s:f.guest,$:f.$,escape,
  onActivated:index=>activated.push(index),onMeasureOpened:index=>opened.push(index)});
 f.host.setupPlan.activeIndex=0;
 observer.receive(Observer.snapshot(f.host,1,true,false));
 assert.deepEqual(activated,[0]);
 assert.deepEqual(opened,[],'activation alone must show the setup card');
 observer.receive(Observer.snapshot(f.host,2,true,true));
 assert.deepEqual(opened,[0],'opening the instrument follows the host');
 observer.receive(Observer.snapshot(f.host,3,true,true));
 assert.deepEqual(opened,[0],'status updates must not reopen the screen');
 observer.receive(Observer.snapshot(f.host,4,true,false));
 observer.receive(Observer.snapshot(f.host,5,true,true));
 assert.deepEqual(opened,[0,0],'a new opening follows the host again');
 const late=fixture(),lateOpened=[];
 late.host.setupPlan.activeIndex=0;
 Observer.createController({s:late.guest,$:late.$,escape,
  onMeasureOpened:index=>lateOpened.push(index)})
  .receive(Observer.snapshot(late.host,7,true,true));
 assert.deepEqual(lateOpened,[0],'a reconnect receives the current open screen');
 const unassigned=fixture(),unassignedOpened=[];
 unassigned.host.setupPlan.activeIndex=1;
 Observer.createController({s:unassigned.guest,$:unassigned.$,escape,
  onMeasureOpened:index=>unassignedOpened.push(index)})
  .receive(Observer.snapshot(unassigned.host,1,true,true));
 assert.deepEqual(unassignedOpened,[],'phones outside this setup remain waiting');
});

test('activated setups reveal the guest selection card; skip button uses no icon',()=>{
 const app=fs.readFileSync(path.join(__dirname,'..','src','joint','joint-app.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'..','style.css'),'utf8');
 assert.match(app,/onActivated:\(\)=>\{[\s\S]*?tab\('Setups'\);[\s\S]*?revealActionTarget\('jointGuestSetupSelection','start'\)/);
 assert.match(app,/if\(running\(\)\|\|s\.transaction\|\|document\.body\?\.classList\?\.contains\('recording-lock'\)\)return/);
 assert.match(html,/id="jointGuestSetupSelection" class="joint-guest-setup-panel joint-guest-setup-selection"/);
 const skip=html.match(/<button id="jointSyncSkip"[^>]*>/)?.[0];
 assert.ok(skip);
 assert.doesNotMatch(skip,/data-vwoma-icon/);
 assert.match(css,/margin:6px 0 0;padding:8px 12px/);
 assert.match(css,/\.joint-guest-setup-current strong \{[^}]*font-size:clamp\(2rem,7vw,2\.8rem\)/s);
});
