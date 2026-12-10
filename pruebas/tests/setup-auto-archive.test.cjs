'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createController}=require('../src/joint/setup-auto-archive.js');
const symbols=require('../src/joint/setup-symbols.js');
const {createController:createGuide}=require('../src/joint/measure-guide.js');
const {createController:createObserver}=require('../src/joint/setup-observer.js');

function fixture(){
  const expected=['H','G'];
  const plan={activeIndex:0,selectedIndex:0,setups:[
    {index:1,measuredRunId:'run-1',completedRunId:null,
      assignments:expected.map((deviceId,i)=>({deviceId,pointId:'P'+(i+1)}))},
    {index:2,measuredRunId:null,completedRunId:null,
      assignments:expected.map((deviceId,i)=>({deviceId,pointId:'P'+(i+2)}))}
  ]};
  const geometry={length:30,width:3,points:['P1','P2','P3'].map((id,i)=>({
    id,name:id,x:(i+1)*7,y:1,axis:'z',angle:0,kind:'sensor',
    device:i===0?'H':i===1?'G':null
  }))};
  const s={role:'host',session:'session-1',id:'H',plan:geometry,setupPlan:plan,
    transferError:null,results:new Map(),run:{
      id:'run-1',finished:true,state:'finished',setup:{index:1},plan:JSON.parse(JSON.stringify(geometry))
    }};
  const files=[],messages=[],statuses=[],events=[];
  let failStore=false,failDownload=false,archiveCount=0;
  let stored=[];
  let advanced=0;
  const controller=createController({
    s,
    buildSessionExport:()=>{
      const records=[...s.results.values()].map(r=>({...r,samples:[{raw:[1],masterTimeMs:100}]}));
      return {session:s.session,runId:s.run.id,setup:{index:1},
        records,complete:records.length===2,windowMasterMs:{start:0,end:200}};
    },
    saveCampaignSetup:async data=>{
      archiveCount++;
      if(failStore)throw Error('Storage unavailable');
      stored.push(data);
    },
    storedCampaignSetups:async()=>stored,
    confirmMeasured:()=>{
      if(s.setupPlan.setups[0].completedRunId===s.run.id)throw Error('Double completion');
      s.setupPlan.setups[0].completedRunId=s.run.id;
      s.setupPlan.selectedIndex=1;statuses.push('confirmed');
    },
    download:(name,data)=>{if(failDownload)throw Error('Downloads blocked');files.push({name,data})},
    advance:()=>{advanced++;s.setupPlan.activeIndex=null;s.run=null;s.results.clear()},
    tell:(message,error)=>messages.push({message,error}),
    onStateChange:()=>events.push(s.autoSetupArchive.mode)
  });
  const put=id=>s.results.set(id,{id:'run-1',device:{id},samples:[[0,1,2]]});
  return {s,plan,files,messages,statuses,events,controller,put,advanced:()=>advanced,
    count:()=>archiveCount,failStore:v=>failStore=v,failDownload:v=>failDownload=v};
}
test('not a single setup is completed before every assigned device record arrives',async()=>{
  const f=fixture();f.put('H');
  assert.equal(f.controller.ready(),null);
  assert.equal(await f.controller.archive(),false);
  assert.equal(f.count(),0);assert.equal(f.advanced(),0);
  assert.equal(f.plan.setups[0].completedRunId,null);
  f.put('G');f.s.results.get('G').id='wrong-run';
  assert.equal(await f.controller.archive(),false);
  assert.equal(f.count(),0);
});
test('all recordings trigger a single durable archive then confirmation, download and selection of the next setup',async()=>{
  const f=fixture();f.put('H');f.put('G');
  assert.equal(await f.controller.archive(),true);
  assert.equal(f.plan.setups[0].completedRunId,'run-1');
  assert.equal(f.plan.selectedIndex,1);
  assert.equal(f.advanced(),1);
  assert.equal(f.count(),1);
  assert.equal(f.files.length,1);
  assert.equal(f.files[0].name,'setup_1_run-1.json');
  assert.equal(await f.controller.archive(),false);
  assert.deepEqual(f.events,['saving','saved']);
  assert.deepEqual(f.statuses,['confirmed']);
});
test('failed persistent save prevents completion, preserves the run, and provides a retry',async()=>{
  const f=fixture();f.put('H');f.put('G');f.failStore(true);
  assert.equal(await f.controller.archive(),false);
  assert.equal(f.plan.setups[0].completedRunId,null);
  assert.equal(f.s.run.id,'run-1');
  assert.equal(f.advanced(),0);
  assert.equal(f.s.autoSetupArchive.mode,'error');
  f.failStore(false);
  assert.equal(await f.controller.archive(),false,'automatic retry must not loop');
  assert.equal(await f.controller.archive(true),true,'explicit recovery after storage failure');
  assert.equal(f.plan.setups[0].completedRunId,'run-1');
});
test('blocked browser downloads do not invalidate an archived confirmed setup',async()=>{
  const f=fixture();f.put('H');f.put('G');f.failDownload(true);
  assert.equal(await f.controller.archive(),true);
  assert.equal(f.advanced(),1);
  assert.equal(f.plan.setups[0].completedRunId,'run-1');
  assert.equal(f.files.length,0);
  assert.ok(f.messages.some(x=>x.message.includes('copia local sigue disponible')));
});
test('automatic flow exists on host only, retaining the guest as a read-only subscriber',async()=>{
  const f=fixture();f.put('H');f.put('G');
  f.s.role='guest';
  assert.equal(await f.controller.archive(),false);
  assert.equal(f.count(),0);
});
test('both descriptive assignment cards use the exact same oriented SVG point symbol',()=>{
  const glyph=symbols.assignmentPointIcon({point:{id:'P1',angle:30},status:'master'});
  assert.match(glyph,/class="joint-setup-assignment-icon"/);
  assert.match(glyph,/data-status="master"/);
  assert.match(glyph,/rotate\(-30\)/);
  const css=fs.readFileSync(path.join(__dirname,'..','style.css'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.match(css,/#jointPanelSetups \.joint-setup-assignment-icon/);
  assert.equal((html.match(/<h4[^>]*>Móviles y puntos asignados<\/h4>/g)||[]).length,2);
});
test('host and guest HTML cards include the smartphone symbol beside assigned point labels',()=>{
  const guide=fs.readFileSync(path.join(__dirname,'..','src','joint','measure-guide.js'),'utf8');
  const observer=fs.readFileSync(path.join(__dirname,'..','src','joint','setup-observer.js'),'utf8');
  assert.match(guide,/symbols\.assignmentPointIcon\(\{point:d\.point,status:d\.master\?'master':'slave'\}\)/);
  assert.match(observer,/symbols\.assignmentPointIcon\(\{point:pointById\.get\(a\.pointId\)/);
});
test('completion and next-setup controls are no longer steps in the normal user flow',()=>{
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const ui=fs.readFileSync(path.join(__dirname,'..','src','joint','ui-events.js'),'utf8');
  const app=fs.readFileSync(path.join(__dirname,'..','src','joint','joint-app.js'),'utf8');
  assert.match(html,/src\/joint\/setup-auto-archive\.js\?/);
  assert.match(html,/id="jointMeasureComplete"[^>]*hidden>Reintentar guardado/);
  assert.match(app,/onRecordReceived:\(\)=>\{void tryAutoArchive\(\);\}/);
  assert.match(app,/tryAutoArchive=force=>autoArchive\.archive\(force\)/);
  assert.match(ui,/\$\('jointMeasureNext'\)\.hidden=true/);
  assert.match(app,/s\.setupPlan\.activeIndex=null/);
  assert.match(app,/s\.run=null;s\.results\.clear\(\)/);
});
