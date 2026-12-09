'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');

function i18nApi(){
  const document={
    readyState:'loading', addEventListener(){}, documentElement:{lang:'es'},
    dispatchEvent(){}, head:null, body:null
  };
  const window={localStorage:{getItem(){return 'es';},setItem(){}}};
  vm.runInNewContext(read('vwoma-i18n.js'),{
    document,window,navigator:{languages:['es']},CustomEvent:class CustomEvent{}
  },{filename:'vwoma-i18n.js'});
  return window.VWOMAi18n;
}

test('sync waveform series and dynamic countdown prompts translate in all available languages',()=>{
  const api=i18nApi();
  const expected={
    en:['Participant','Corrected participant','STILL · 3','NOW!','MEASURE · 29.5 s'],
    fr:['Participant','Participant corrigé','IMMOBILE · 3','MAINTENANT !','MESURE · 29.5 s'],
    it:['Partecipante','Partecipante corretto','FERMO · 3','ORA!','MISURA · 29.5 s'],
    de:['Teilnehmer','Korrigierter Teilnehmer','RUHIG · 3','JETZT!','MESSEN · 29.5 s'],
    pt:['Participante','Participante corrigido','IMÓVEL · 3','AGORA!','MEDE · 29.5 s']
  };
  for(const [language,labels] of Object.entries(expected)){
    api.setLanguage(language,{save:false});
    const result=['Participante','Participante corregido','QUIETO · 3','¡AHORA!','MIDE · 29.5 s'].map(api.t);
    assert.equal(result.join(' | '),labels.join(' | '),language);
  }
  api.setLanguage('es',{save:false});
  assert.equal(api.t('MIDE · 29.5 s'),'MIDE · 29.5 s');
});

test('synchronization chart keeps master, participant, corrected participant in that order',()=>{
  const js=read('src/joint/calibration-controller.js');
  const start=js.indexOf('const datasets=[');
  const end=js.indexOf('datasets.forEach',start);
  assert.ok(start>=0&&end>start);
  const labels=js.slice(start,end);
  assert.ok(labels.indexOf("label:'Maestro'")<labels.indexOf("label:'Participante'"));
  assert.ok(labels.indexOf("label:'Participante'")<labels.indexOf("label:'Participante corregido'"));
  assert.match(labels,/label:'Maestro'[^}]+order:3/);
  assert.match(labels,/label:'Participante'[^}]+order:2/);
  assert.match(labels,/label:'Participante corregido'[^}]+order:1/);
  assert.match(js,/sort:\(a,b\)=>a\.datasetIndex-b\.datasetIndex/);
});
