'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Observer=require('../src/joint/setup-observer.js');
const {createController:measureGuide}=require('../src/joint/measure-guide.js');
const {createNavigation}=require('../src/joint/tab-navigation.js');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const escape=value=>String(value??'').replace(/[&<>"']/g,ch=>({
 '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[ch]));

function setupFixture(){
 const points=['P1','P2','P3'].map((id,i)=>({
  id,name:id,x:i*8+3,y:1,kind:'sensor',axis:'z',angle:0,device:null
 }));
 const host={role:'host',id:'H',name:'Maestro',
  peers:new Map([['G',{id:'G',name:'Participante'}]]),
  plan:{length:30,width:3,points},
  setupPlan:{selectedIndex:1,activeIndex:0,masterPointId:'P1',setups:[
   {assignments:[{deviceId:'H',pointId:'P1'},{deviceId:'G',pointId:'P2'}],
    measuredRunId:'run1',completedRunId:'run1'},
   {assignments:[{deviceId:'H',pointId:'P1'},{deviceId:'G',pointId:'P3'}],
    measuredRunId:null,completedRunId:null}
  ]}
 };
 const guest={role:'guest',id:'G',session:'session1',remoteSetups:null,remoteSetupsViewKey:null};
 const nodes=new Map();
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{
   id,hidden:false,textContent:'',innerHTML:'',value:'',
   classList:{toggle(){},add(){},remove(){}}
  });
  return nodes.get(id);
 };
 return {host,guest,$,observer:Observer.createController({s:guest,$,escape})};
}

test('participant sees five illustrated legend items within the setup figure',()=>{
 const f=setupFixture();
 assert.equal(f.observer.receive(Observer.snapshot(f.host,1,true)),true);
 const markup=f.$('jointGuestSetupLegend').innerHTML;
 assert.equal((markup.match(/class="joint-setup-legend-icon"/g)||[]).length,5);
 for(const label of ['Maestro','Participante activo','Medido','Pendiente','Apoyo'])
  assert.ok(markup.includes(label),label);
 const html=read('index.html'),css=read('style.css');
 assert.match(html,/class="joint-guest-setup-figure"[^>]*>[\s\S]*id="jointGuestSetupMap"[\s\S]*id="jointGuestSetupLegend"/);
 assert.match(css,/#jointGuestSetupLegend \.joint-setup-legend-icon\s*\{[^}]*width:27px;height:30px/s);
});

test('confirmed guest setup alone gets light green card, pending setup stays neutral',()=>{
 const f=setupFixture();
 f.observer.receive(Observer.snapshot(f.host,1,true));
 const html=f.$('jointGuestSetupList').innerHTML;
 const cards=[...html.matchAll(/<article class="([^"]*)"[^>]*>[\s\S]*?<\/article>/g)];
 assert.equal(cards.length,2);
 assert.match(cards[0][1],/\bis-completed\b/);
 assert.doesNotMatch(cards[1][1],/\bis-completed\b/);
 assert.equal(f.$('jointGuestSetupComplete').textContent,'1');
 const css=read('style.css');
 assert.match(css,/#jointGuestSetupList \.joint-guest-setup-card\.is-completed\s*\{/);
 assert.match(css,/#jointGuestSetupDetail\.is-completed\s*\{/);
 assert.match(css,/#jointPanelSetups #jointMeasureSetupGuide\.joint-measure-guide\.is-completed\s*\{/);
 assert.match(css,/#jointPanelSetups #jointSetupList\.joint-setup-picker\.is-completed\s*\{/);
});

test('master completion card turns green only after the actual run is confirmed',()=>{
 const f=setupFixture(),s=f.host;
 s.id='H';s.peers.get('G').channel={readyState:'open'};
 s.peers.get('G').status={sensor:true,calibrated:true,visible:true};
 s.plan.points[0].device='H';s.plan.points[1].device='G';
 s.sensor=true;s.calibration={complete:true};s.results=new Map([['H',{}],['G',{}]]);
 s.setupPlan.history=[];s.setupPlan.selectedIndex=1;
 s.run={id:'run1',finished:true,state:'finished',plan:s.plan};
 const classes=new Set();
 const original=f.$('jointMeasureSetupGuide');
 original.classList={toggle(name,on){if(on)classes.add(name);else classes.delete(name);}};
 const guide=measureGuide({s,$:f.$,escape,currentValid:()=>true});
 guide.renderMeasureGuide();
 assert.equal(classes.has('is-completed'),true);
 s.setupPlan.setups[0].completedRunId=null;
 guide.renderMeasureGuide();
 assert.equal(classes.has('is-completed'),false);
});

test('guest navigation denies Results, Compare and OMA even when requested programmatically',()=>{
 const nodes=new Map();
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{
    hidden:false,tabIndex:0,scrollLeft:0,clientWidth:360,offsetWidth:50,
    classList:{toggle(){}},setAttribute(){},getBoundingClientRect:()=>({top:12,left:12,height:48}),
    scrollTo(){},closest:()=>null
  });
  return nodes.get(id);
 };
 const view={getComputedStyle:()=>({top:'0px'}),addEventListener(){}};
 const navigation=createNavigation({
  $,window:view,raf:fn=>fn(),renderComparison:()=>{},
  isAllowed:name=>!['Results','Compare','OMA'].includes(name)
 });
 assert.equal(navigation.tab('Measure'),true);
 assert.equal(navigation.tab('Setups'),true);
 for(const name of ['Results','Compare','OMA']){
  assert.equal(navigation.tab(name),false,name);
  assert.equal(navigation.current(),'Setups');
 }
 const app=read('src/joint/joint-app.js'),css=read('style.css');
 assert.match(app,/tab\(s\.role==='guest'\|\|planned\?'Setups':'Results'\)/);
 assert.match(app,/isAllowed:name=>s\.role!=='guest'\|\|!\['Results','Compare','OMA'\]\.includes\(name\)/);
 assert.match(css,/#jointApp\[data-joint-role="guest"\] :is\(#jointTabResults,#jointTabCompare,#jointTabOMA\)/);
 assert.match(app,/button\.hidden=guest;/);
});

test('host only renders analytics after acquisition; guests return to setups',()=>{
 const app=read('src/joint/joint-app.js');
 const finish=app.slice(app.indexOf('        finished:()=>{'),app.indexOf('\n        }\n    };',app.indexOf('        finished:()=>{')));
 assert.match(finish,/if\(s\.role==='host'\)renderResults\(\)/);
 assert.match(finish,/tab\(s\.role==='guest'\|\|planned\?'Setups':'Results'\)/);
 assert.doesNotMatch(finish,/tab\(planned\?'Setups':'Results'\)/);
});
