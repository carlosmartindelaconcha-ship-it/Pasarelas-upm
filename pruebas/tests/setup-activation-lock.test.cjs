'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Planner=require('../src/joint/setup-planner.js');
const {viewModel,createController:createGuide}=require('../src/joint/measure-guide.js');
const {createAcquisition}=require('../src/joint/acquisition.js');
const esc=x=>String(x??'').replace(/[&<>"']/g,v=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[v]));

function fixture() {
  const elements=new Map(),classSets=new Map();
  const $=id=>{
    if(!elements.has(id)){
      const classes=new Set();classSets.set(id,classes);
      elements.set(id,{
        id,hidden:false,disabled:false,title:'',value:'',textContent:'',innerHTML:'',
        classList:{toggle:(name,on)=>{if(on)classes.add(name);else classes.delete(name)}},
        setAttribute(){},getAttribute(){return null}
      });
    }
    return elements.get(id);
  };
  const s={
    id:'H',name:'Maestro',role:'host',session:'session-1',
    peers:new Map([['G',{id:'G',name:'Participante',channel:{readyState:'open'},
      status:{sensor:true,calibrated:true,visible:true}}]]),
    plan:{length:30,width:3,points:[
      {id:'P1',name:'P1',x:10,y:1,axis:'z',angle:0,kind:'sensor',device:null},
      {id:'P2',name:'P2',x:20,y:1,axis:'z',angle:0,kind:'sensor',device:null},
      {id:'P3',name:'P3',x:26,y:1,axis:'z',angle:0,kind:'sensor',device:null}
    ]},setupPlan:null,setupMasterChoice:'P1',setupMode:'auto',setupRepeatArmedIndex:null,
    syncCalibration:{accepted:true,peerIds:['G']},calibration:{complete:true},
    results:new Map([['H',{samples:[[1]]}],['G',{samples:[[1]]}]]),
    run:null,transaction:null,setupMarkupCache:null,sensor:true
  };
  const planner=Planner.createController({
    s,$,escape:esc,requireHostEdit:()=>{},running:()=>false,savePlan:()=>{},
    tell:()=>{},tab:()=>{},renderDevices:()=>{},
    allowManual:false,allowSetupEditing:false
  });
  planner.generateSetups();
  planner.applySetup(0);
  return {s,$,classSets,planner};
}

test('normal activation is disabled and rejected for a measured or completed setup',()=>{
  const f=fixture(),setup=f.s.setupPlan.setups[0];
  setup.measuredRunId='old-run';
  f.planner.renderSetups();
  assert.equal(f.$('jointApplySetup').disabled,true);
  assert.throws(()=>f.planner.applySetup(0),/ya se ha medido/);
  setup.completedRunId='old-run';
  f.planner.renderSetups();
  assert.match(f.$('jointSetupPicker').innerHTML,/Completado/);
  assert.ok(f.classSets.get('jointSetupList').has('is-completed'));
  assert.throws(()=>f.planner.applySetup(0),/ya se ha medido/);
  assert.equal(f.$('jointApplySetup').disabled,true);
  assert.equal(f.$('jointSetupToMeasure').disabled,true);
});

test('host descriptive card stays green even after releasing the finished run',()=>{
  const f=fixture(),setup=f.s.setupPlan.setups[0];
  setup.measuredRunId='old-run';setup.completedRunId='old-run';
  f.s.run=null;f.s.setupPlan.activeIndex=null;f.s.setupPlan.selectedIndex=0;
  const model=viewModel(f.s,true);
  assert.equal(model.completed,true);
  assert.equal(model.state,'Completado');
  const guide=createGuide({s:f.s,$:f.$,escape:esc,currentValid:()=>true});
  guide.renderMeasureGuide();
  assert.ok(f.classSets.get('jointMeasureSetupGuide').has('is-completed'));
  assert.equal(f.$('jointMeasureRepeat').hidden,false,'explicit repeat remains available');
  assert.equal(f.$('jointMeasureComplete').hidden,true);
});

test('explicit repetition arms an old setup but the new run must be confirmed again',()=>{
  const f=fixture(),setup=f.s.setupPlan.setups[0];
  setup.measuredRunId='old-run';setup.completedRunId='old-run';
  f.s.run=null;f.s.setupPlan.activeIndex=null;f.planner.selectSetup(0);
  f.planner.repeatSetup(0);
  assert.equal(f.s.setupRepeatArmedIndex,0);
  assert.equal(f.$('jointSetupToMeasure').disabled,false);
  assert.equal(f.$('jointApplySetup').disabled,true);
  f.s.run={
    id:'new-run',finished:true,state:'finished',setup:{index:1},
    plan:JSON.parse(JSON.stringify(f.s.plan))
  };
  f.planner.markMeasured();
  assert.equal(setup.measuredRunId,'new-run');
  assert.equal(setup.completedRunId,'old-run','old confirmation preserved');
  assert.equal(f.s.setupRepeatArmedIndex,null);
  assert.ok(!f.classSets.get('jointSetupList').has('is-completed'),
    'the new recording is not confirmed yet');
  f.planner.confirmMeasured();
  assert.equal(setup.completedRunId,'new-run');
  // Completing a run advances the picker to the NEXT pending setup.
  // Selecting the completed one again must display its green card.
  f.planner.selectSetup(0);
  assert.ok(f.classSets.get('jointSetupList').has('is-completed'));
});

test('acquisition itself rejects re-measurement without explicit repetition',async()=>{
  const f=fixture(),setup=f.s.setupPlan.setups[0];
  setup.measuredRunId='old-run';setup.completedRunId='old-run';
  const acq=createAcquisition({
    s:f.s,requireHostEdit:()=>{},localStatus:()=>({sensor:true}),
    pageHidden:()=>false,setupValid:()=>true,running:()=>false
  });
  await assert.rejects(acq.startRun(),/ya se ha medido/);
  assert.equal(f.s.run,null,'no recording started');
});

test('repeat action is wired separately from the ordinary Activate action',()=>{
  const src=fs.readFileSync(path.join(__dirname,'..','src','joint','ui-events.js'),'utf8');
  const joint=fs.readFileSync(path.join(__dirname,'..','src','joint','joint-app.js'),'utf8');
  assert.match(src,/\$\('jointApplySetup'\)\.onclick=guard\(\(\)=>\{applySetup\(\)/);
  assert.match(src,/\$\('jointMeasureRepeat'\)\.onclick=guard\(\(\)=>prepareAnotherRun\('repeat'\)\)/);
  assert.match(src,/repeatSetup\(previousIndex\)/);
  assert.match(joint,/selectSetup,applySetup,repeatSetup,markMeasured/);
});
