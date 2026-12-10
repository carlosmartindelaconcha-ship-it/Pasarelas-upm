'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');

test('participant setup view has exactly two independent white panels in order',()=>{
  const html=read('index.html');
  const view=html.slice(html.indexOf('id="jointGuestSetupView"'),html.indexOf('id="jointSetupConfiguration"'));
  const overview=view.indexOf('class="joint-guest-setup-panel joint-guest-setup-overview"');
  const selection=view.indexOf('class="joint-guest-setup-panel joint-guest-setup-selection"');
  assert.ok(overview>=0&&selection>overview);
  assert.ok(view.indexOf('id="jointGuestSetupTotal"')<selection);
  assert.ok(view.indexOf('id="jointGuestSetupList"')<selection);
  assert.ok(view.indexOf('id="jointGuestSetupStatus"')>selection);
  assert.ok(view.indexOf('id="jointGuestSetupMyPoint"')>selection);
  assert.ok(view.indexOf('id="jointGuestSetupMap"')>view.indexOf('id="jointGuestSetupMyPoint"'));
  assert.ok(view.indexOf('id="jointGuestSetupAssignments"')>view.indexOf('jointGuestSetupMap'));
  const css=read('style.css');
  assert.match(css,/\.joint-guest-setup-panel\s*\{[^}]*background:#fff/s);
  assert.match(css,/\.joint-guest-setup-current strong\s*\{[^}]*font-size:clamp\(2rem/s);
});

test('each participant is P-numbered, while measurement points keep S prefixes',()=>{
  const files=['src/joint/plan-controller.js','src/joint/setup-planner.js','src/joint/setup-observer.js','src/joint/setup-symbols.js','src/joint/measure-guide.js'];
  for(const name of files){
    const c=read(name);
    assert.doesNotMatch(c,/(?:code:|return index>=0\?)[^\n]*'S'\s*\+/);
  }
  assert.match(read('src/joint/plan-controller.js'),/sensor:'S'/);
  assert.match(read('src/joint/setup-observer.js'),/code:'P'\+\(i\+1\)/);
  assert.match(read('src/joint/setup-symbols.js'),/deviceCodes\?\.get\(a\.deviceId\)/);
});

test('device labels are independently localizable and survive rate updates',()=>{
  const app=read('src/joint/joint-app.js'),i18n=read('vwoma-i18n.js');
  assert.match(app,/data-joint-device-label/);
  assert.match(app,/unchangedI18nLabel/);
  assert.match(app,/deviceLabel\(p\.channel\?\.readyState==='open'\?'Conectado':'Desconectado'\)/);
  assert.match(app,/deviceLabel\('desfase estimado:'\)/);
  assert.match(app,/deviceLabel\('Mi reloj respecto al maestro:'\)/);
  for(const value of ['desfase estimado:','intercambios','Mi reloj respecto al maestro:','Setup seleccionado','Participante activo'])
    assert.ok(i18n.includes("'"+value+"'"),value);
});
