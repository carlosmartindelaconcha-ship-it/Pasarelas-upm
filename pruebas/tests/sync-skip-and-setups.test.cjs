'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createController}=require('../src/joint/calibration-controller.js');
const {createAcquisition}=require('../src/joint/acquisition.js');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');

function fixture(role='host'){
  const messages=[],timers=[],events=[],nodes=new Map();
  const $=id=>{
    if(!nodes.has(id))nodes.set(id,{
      hidden:false,textContent:'',value:'',innerHTML:'',disabled:false,alt:'',
      attrs:{},classList:{add(){},remove(){},toggle(){}},
      getAttribute(k){return this.attrs[k]??null;},
      setAttribute(k,v){this.attrs[k]=v;},replaceChildren(){}
    });
    return nodes.get(id);
  };
  const makePeer=id=>({
    id,name:id,channel:{readyState:'open'},
    status:{sensor:true,calibrated:true,visible:true},samples:[]
  });
  const s={
    id:'host',role,peers:new Map([['guest1',makePeer('guest1')],['guest2',makePeer('guest2')]]),
    calibration:{complete:true,map:{
      x:{sign:1},y:{sign:-1},z:{sign:1}
    }},
    syncCalibration:{phase:'idle',accepted:false,results:{},correctionMs:15}
  };
  const ctl=createController({
    s,$,escape:String,now:()=>1000,toMaster:x=>x,finite:Number.isFinite,
    sampleRate:()=>60,tell:message=>events.push(message),renderDevices(){},
    tab(){},requireHostEdit(){},localStatus:()=>({sensor:true}),
    startSync:async()=>{},pause:async()=>{},clockFit:()=>null,
    send:(p,m)=>{messages.push({peer:p.id,...m});return true;},
    broadcast:m=>messages.push(m),
    uid:()=> 'skip-12',structuredClone,median:()=>0,
    setTimeout:(fn,delay)=>timers.push({fn,delay}),math:{},
    onSyncAccepted:()=>events.push('ACCEPTED')
  });
  return {s,$,ctl,messages,timers,events};
}

test('host skips physical alignment, preserves axis signs and applies 0 ms only after both ACKs',()=>{
  const f=fixture();
  const signs=structuredClone(f.s.calibration);
  f.ctl.skipSyncCalibration();
  assert.equal(f.s.syncCalibration.phase,'skipping');
  assert.equal(f.s.syncCalibration.accepted,false);
  assert.equal(f.s.syncCalibration.physicalSkipped,true);
  assert.equal(f.s.syncCalibration.correctionMs,0);
  assert.deepEqual(f.s.calibration,signs);
  assert.deepEqual(f.messages.map(x=>[x.peer,x.type,x.id]),[
    ['guest1','SYNC_SKIP_PHYSICAL','skip-12'],
    ['guest2','SYNC_SKIP_PHYSICAL','skip-12']
  ]);
  assert.equal(f.events.includes('ACCEPTED'),false);
  assert.equal(f.ctl.confirmSyncSkipped('guest1','skip-12'),true);
  assert.equal(f.s.syncCalibration.accepted,false);
  assert.equal(f.ctl.confirmSyncSkipped('guest1','skip-12'),false);
  assert.equal(f.ctl.confirmSyncSkipped('guest2','skip-12'),true);
  assert.equal(f.s.syncCalibration.accepted,true);
  assert.equal(f.s.syncCalibration.phase,'accepted');
  assert.equal(f.s.syncCalibration.correctionMs,0);
  assert.deepEqual(f.s.calibration,signs);
  assert.deepEqual(f.events.filter(x=>x==='ACCEPTED'),['ACCEPTED']);
  assert.equal(f.$('jointSyncSkip').hidden,true);
  for(const timer of f.timers)timer.fn();
  assert.equal(f.s.syncCalibration.phase,'accepted','an old timeout cannot revert an accepted skip');
});

test('skip control is hidden on participants and still requires calibrated axes',()=>{
  const f=fixture('guest');
  f.ctl.renderSyncCalibration();
  assert.equal(f.$('jointSyncSkip').hidden,true);
  f.s.role='host';
  f.s.calibration.complete=false;
  f.ctl.renderSyncCalibration();
  assert.equal(f.$('jointSyncSkip').disabled,true);
});

test('guest recording with skipped physical sync keeps network clock model and zero physical correction',()=>{
  const s={
    role:'guest',id:'guest1',name:'Participante',session:'session-1',
    peers:new Map(),recent:[],results:new Map(),
    syncModel:{offset:26.75,drift:0,reference:0,count:20,rtt:4},
    syncCalibration:{id:'skip-12',phase:'accepted',accepted:true,physicalSkipped:true,correctionMs:0},
    plan:{length:30,width:3,points:[{id:'P3',name:'P3',kind:'sensor',device:'guest1'}]},
    calibration:{complete:true,map:{x:{sign:1},y:{sign:-1},z:{sign:1}}}
  };
  const acq=createAcquisition({
    s,MAX_SAMPLES:5000,now:()=>1000,running:()=>false,incident:()=>{},
    toMaster:(value,model)=>value-model.offset,syncOnce(){},
    navigator:{},setInterval:()=>1,clearInterval(){},
    requireHostEdit(){},localStatus:()=>({sensor:true}),pageHidden:()=>false,
    readDuration:()=>5,pointFor:()=>s.plan.points[0],tell(){},pause:async()=>{},
    finite:Number.isFinite,uid:()=> 'run1',broadcast(){},send(){},
    correctedVector:value=>value,persist(){},persistBeforeClosing:async()=>{},
    sendRecord:async()=>{},localRecord:()=>null,structuredClone,
    ui:{enterRecording(){},runArmed(){}},setupValid:()=>true
  });
  acq.beginRun('run1',4000,9000,5);
  assert.equal(s.run.initialClock.offset,26.75);
  assert.equal(s.run.initialClock.physicalCorrectionMs,0);
  assert.equal(s.run.synchronizationCalibration.physicalSkipped,true);
  assert.equal(s.run.device.calibration.map.y.sign,-1);
});

test('the participant UI hides all host setup controls even if stylesheet display rules apply',()=>{
  const css=read('style.css'),app=read('src/joint/joint-app.js'),html=read('index.html');
  assert.match(css,/#jointPanelSetups \[hidden\] \{display:none!important;\}/);
  assert.match(css,/#jointApp\[data-joint-role="guest"\] #jointPanelSetups > #jointSetupConfiguration/);
  assert.match(css,/#jointApp\[data-joint-role="guest"\] #jointPanelSetups > #jointSetupCampaign/);
  assert.match(app,/root\.dataset\.jointRole=s\.role/);
  assert.match(html,/id="jointGuestSetupView"/);
  assert.match(html,/id="jointSyncSkip"/);
});

test('setup updates can be requested, acknowledged and retried after reconnect',()=>{
  const app=read('src/joint/joint-app.js');
  assert.match(app,/type:'SETUPS_REQUEST'/);
  assert.match(app,/if\(m\.type==='SETUPS_REQUEST'&&s\.role==='host'\)/);
  assert.match(app,/type:'SETUPS_STATE_ACK'/);
  assert.match(app,/if\(m\.type==='SETUPS_STATE_ACK'&&s\.role==='host'\)/);
  assert.match(app,/p\.setupStateAck!==revision/);
  assert.match(app,/s\.uiTick%24===0/);
  assert.match(app,/if\(m\.type==='SYNC_SKIP_PHYSICAL'&&s\.role==='guest'\)/);
  assert.match(app,/type:'SYNC_SKIP_ACK'/);
  assert.match(app,/broadcast\(\{type:'SYNC_UI_SETUPS'/);
});

test('skip button, explanation and completion status are translated in all languages',()=>{
  const document={
    readyState:'loading',addEventListener(){},documentElement:{lang:'es'},
    dispatchEvent(){},head:null,body:null
  };
  const window={localStorage:{getItem(){return 'es';},setItem(){}}};
  vm.runInNewContext(read('vwoma-i18n.js'),{
    document,window,navigator:{languages:['es']},CustomEvent:class CustomEvent{}
  });
  const api=window.VWOMAi18n;
  const phrases=[
    'Omitir sincronización',
    'No se aplicará corrección física de tiempo (0 ms). Se conservará el ajuste de relojes de red disponible.',
    'Sincronización física omitida. No se aplica desfase físico (0 ms).',
    'Sincronización física omitida. Desfase físico aplicado: 0 ms. Se conserva el ajuste de relojes de red disponible; no se ha verificado la coincidencia física de las señales.'
  ];
  for(const language of ['en','fr','it','de','pt']){
    api.setLanguage(language,{save:false});
    for(const source of phrases)assert.notEqual(api.t(source),source,language+': '+source);
  }
});


// The setup measurement action has a stable DOM id; only its localized
// label changes and must translate without changing click behavior.
test('host setup card uses Medir setup with complete translations',()=>{
  const html=read('index.html');
  assert.match(html,/<button id="jointSetupToMeasure"[^>]*>Medir setup<\/button>/);
  assert.doesNotMatch(html,/<button id="jointSetupToMeasure"[^>]*>Abrir instrumento<\/button>/);
  const events=read('src/joint/ui-events.js');
  assert.match(events,/\$\('jointSetupToMeasure'\)\.onclick=guard\(\(\)=>\{/);
  const document={
    readyState:'loading',addEventListener(){},documentElement:{lang:'es'},
    dispatchEvent(){},head:null,body:null
  };
  const window={localStorage:{getItem(){return 'es';},setItem(){}}};
  vm.runInNewContext(read('vwoma-i18n.js'),{
    document,window,navigator:{languages:['es']},CustomEvent:class CustomEvent{}
  });
  const expected={
    en:'Measure setup',fr:'Mesurer le setup',it:'Misura setup',
    de:'Setup messen',pt:'Medir setup'
  };
  for(const [language,label] of Object.entries(expected)){
    window.VWOMAi18n.setLanguage(language,{save:false});
    assert.equal(window.VWOMAi18n.t('Medir setup'),label,language);
  }
});
