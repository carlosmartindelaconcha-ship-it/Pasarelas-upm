/* VWOMA | Shared JSON file chooser UI for Set Up Data and OMA.
 * Keep Safari/Firefox's native file picker and the existing import controllers.
 * Translate only the custom empty-file status here, synchronously on every
 * language change, so the browser's own locale cannot override its wording.
 */
(() => {
  'use strict';
  const emptyLabels=Object.freeze({
    es:'Ningún archivo seleccionado',
    en:'No file selected',
    fr:'Aucun fichier sélectionné',
    it:'Nessun file selezionato',
    de:'Keine Datei ausgewählt',
    pt:'Nenhum ficheiro selecionado'
  });
  const choosers=[...document.querySelectorAll('input[data-vwoma-json-upload]')];
  function applyLanguage(language){
    const code=String(language||'es').toLowerCase().split('-')[0];
    const label=emptyLabels[code]||emptyLabels.es;
    for(const input of choosers){
      const empty=input.closest('.joint-json-upload-row')?.querySelector('.joint-json-upload-empty');
      if(empty)empty.textContent=label;
    }
  }
  function bindFileChooser(input){
    const row=input.closest('.joint-json-upload-row');
    const text=row?.querySelector('.joint-json-upload-selected');
    const empty=row?.querySelector('.joint-json-upload-empty');
    if(!row||!text||!empty)return;
    const update=()=>{
      const files=Array.from(input.files||[]);
      if(!files.length)return;
      text.textContent=files.map(file=>file.name).join(' · ');
      text.hidden=false;
      empty.hidden=true;
    };
    input.addEventListener('change',update);
  }
  for(const input of choosers)bindFileChooser(input);
  applyLanguage(document.documentElement.lang);
  document.addEventListener('vwoma:languagechange',event=>{
    applyLanguage(event.detail?.language||document.documentElement.lang);
  });
})();
