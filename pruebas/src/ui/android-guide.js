/* Android setup guide; does not interact with acquisition or pairing. */
(function setupAndroidGuide() {
    'use strict';
    const trigger = document.getElementById('androidGuideOpen');
    const dialog = document.getElementById('androidGuideDialog');
    if (!trigger || !dialog) return;
    const closeButton = document.getElementById('androidGuideClose');
    const doneButton = document.getElementById('androidGuideDone');
    const status = document.getElementById('androidGuideCopyStatus');
    function closeGuide() {
        if (typeof dialog.close === 'function' && dialog.open) dialog.close();
        else dialog.removeAttribute('open');
    }
    trigger.addEventListener('click', () => {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    });
    closeButton?.addEventListener('click', closeGuide);
    doneButton?.addEventListener('click', closeGuide);
    dialog.addEventListener('close', () => {
        if (status) status.textContent = '';
        if (trigger.isConnected) trigger.focus({preventScroll:true});
    });
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right ||
            event.clientY < r.top || event.clientY > r.bottom) closeGuide();
    });
    for (const button of dialog.querySelectorAll('[data-copy-pref]')) {
        button.addEventListener('click', async () => {
            if (!status) return;
            try {
                await navigator.clipboard.writeText(button.getAttribute('data-copy-pref') || '');
                status.textContent = 'Nombre del ajuste copiado.';
            } catch (_) {
                status.textContent = 'Puedes seleccionar el nombre del ajuste y copiarlo.';
            }
        });
    }
})();