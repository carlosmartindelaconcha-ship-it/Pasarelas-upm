/* VWOMA | Shared JSON file chooser UI for Set Up Data and OMA.
 * All six empty-state strings are already present in HTML. CSS shows only
 * the string matching <html lang>, which the main VWOMA picker updates.
 * Never overwrite these language-specific spans from JavaScript.
 */
(() => {
  'use strict';
  function bindFileChooser(input){
    const row=input.closest('.joint-json-upload-row');
    const selected=row?.querySelector('.joint-json-upload-selected');
    const empty=row?.querySelector('.joint-json-upload-empty');
    if(!row||!selected||!empty)return;
    const update=()=>{
      const files=Array.from(input.files||[]);
      if(!files.length)return;
      selected.textContent=files.map(file=>file.name).join(' · ');
      selected.hidden=false;
      empty.hidden=true;
    };
    input.addEventListener('change',update);
  }
  for(const input of document.querySelectorAll('input[data-vwoma-json-upload]'))
    bindFileChooser(input);
})();
