'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function loadTranslations(){
  const document={
    readyState:'loading', addEventListener(){}, documentElement:{lang:'es'},
    dispatchEvent(){}, head:null, body:null
  };
  const window={localStorage:{getItem(){return 'es';}, setItem(){}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','vwoma-i18n.js'),'utf8'),{
    document,window,navigator:{languages:['es']},CustomEvent:class CustomEvent{}
  });
  return window.VWOMAi18n;
}

const messages=[
  'Preparando relojes',
  'Procesando',
  'Ajustando signos',
  'Pulsa «Gesto X», «Gesto Y» o «Gesto Z».',
  'Elige un eje. Tras 3 s quieto, mueve el conjunto durante 30 s. Si falla, repite ese eje.',
  'Midiendo 1.000 intercambios de reloj por participante (objetivo 1.000 Hz)…',
  'Midiendo RTT y offset…',
  '0 / 200 comprobaciones completadas',
  'Offset inicial: -13.27 ms · RTT mín.: 5.20 ms',
  'Eje X · un solo ida y vuelta.',
  'Eje X · Ana',
  'Eje X · una sola ida y vuelta.',
  'Mueve el conjunto en Y durante 30 segundos.',
  'Gesto X preparado: quietos durante la cuenta atrás.',
  'No llegaron todos los datos de Z. Repite ese eje.',
  'No llegó la ventana de X de Ana, Luis. Repite solo ese gesto.',
  'El eje Y debe repetirse para validar la sincronización.',
  'El gesto X es el menos coherente entre móviles. Repite solo ese eje.',
  'Solo se completaron 123 de 1.000 intercambios con Ana. Repite la calibración.',
  'No se pudo ajustar el reloj de Ana.',
  'Coeficientes de signos incompatibles con el eje Z.',
  'No se pueden alinear los signos: calibración o correlación del eje X incompleta.',
  'Corrección no disponible: gesto poco claro',
  'Corrección provisional del eje: 18.5 ms; signo invertido. Señales filtradas y sin tendencia.',
  'Corrección final aplicada: -11.2 ms; signo conservado. Señales filtradas y sin tendencia.',
  'Z: gesto poco claro',
  'Y: muestras insuficientes',
  'X: 18.32 ms · r 0.901 · signo invertido (−1)',
  'No se validó el gesto Y: Ana: gesto poco claro (maestro 125 muestras, participante 112). Repite solo este eje.',
  'No se validó el gesto Z: Ana: gesto poco claro (maestro 125 muestras, participante 112); Luis: muestras insuficientes (maestro 125 muestras, participante 9). Repite solo este eje.',
  'No se pudieron alinear los factores de calibración: No se pueden alinear los signos: calibración o correlación del eje Z incompleta.',
  'No se confirmó la corrección de signos en 2 participante(s).',
  'No se confirmó la corrección de signos en 1 participante(s). Comprueba que ambos móviles tengan esta versión y repite la sincronización.'
];
test('synchronization diagnostics are fully translated in five languages',()=>{
  const api=loadTranslations();
  for(const language of ['en','fr','it','de','pt']){
    api.setLanguage(language,{save:false});
    for(const source of messages){
      if(source==='Eje X · un solo ida y vuelta.')continue; // Not an emitted UI phrase.
      const translated=api.t(source);
      assert.notEqual(translated,source,language+' failed: '+source);
      if(source.includes('Ana'))assert.ok(translated.includes('Ana'));
      if(source.includes('125'))assert.ok(translated.includes('125'));
      if(source.includes('18.32'))assert.ok(translated.includes('18.32'));
      if(source.includes('−1'))assert.ok(translated.includes('−1'));
    }
  }
});
test('English axis failure messages do not mix Spanish status text',()=>{
  const api=loadTranslations();api.setLanguage('en',{save:false});
  assert.equal(api.t('Corrección no disponible: gesto poco claro'),'Correction unavailable: Gesture signal not clear enough');
  assert.equal(api.t('Los retardos X, Y y Z no son coherentes.'),'The X, Y and Z time delays are inconsistent.');
  assert.match(api.t('Corrección final aplicada: -11.2 ms; signo conservado. Señales filtradas y sin tendencia.'),/^Final correction applied: -11\.2 ms; sign unchanged\./);
  assert.match(api.t('No se validó el gesto Z: Ana: gesto poco claro (maestro 125 muestras, participante 112); Luis: muestras insuficientes (maestro 125 muestras, participante 9). Repite solo este eje.'),/Repeat only this axis\.$/);
});
test('synchronization summary is not re-injected after DOM translation',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','src','joint','calibration-controller.js'),'utf8');
  assert.match(source,/syncSummaryMarkupCache/);
  assert.match(source,/syncSummaryMarkupCache\.get\(summary\)!==markup/);
});
