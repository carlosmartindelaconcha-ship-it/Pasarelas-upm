/* VWOMA | Shared JSON file chooser UI for Set Up Data and OMA.
 * Native input stays available for Safari/Firefox; only its visible labels
 * are replaced so all supported languages use the same accessible markup.
 * The existing import controllers retain ownership of file validation.
 */
(() => {
  'use strict';
  function bindFileChooser(input) {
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
  for(const input of document.querySelectorAll('input[data-vwoma-json-upload]'))
    bindFileChooser(input);
})();
