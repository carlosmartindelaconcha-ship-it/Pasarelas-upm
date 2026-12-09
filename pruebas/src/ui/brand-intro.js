/* VWOMA entrance: isolate the original ink once, then let CSS animate it. */
(function registerBrandIntro(root) {
    'use strict';

    function separateLogoPixels(source, width, height) {
        if (!width || !height || width * height > 4000000 || source.length !== width * height * 4) return null;
        const seeds = new Uint8Array(width * height), columns = new Uint8Array(width);
        const histograms = Array.from({length:3}, () => new Uint32Array(256));
        let samples = 0;
        for (let p = 0; p < seeds.length; p++) {
            const i = p * 4, r = source[i], g = source[i+1], b = source[i+2];
            if (source[i+3] > 128 && r < 50 && g < 80 && b < 150 && b > g + 15) {
                seeds[p] = 1; columns[p % width] = 1;
                histograms[0][r]++; histograms[1][g]++; histograms[2][b]++; samples++;
            }
        }
        if (samples < 100) return null;
        const ranges = [];
        for (let x = 0; x < width; x++) {
            if (!columns[x]) continue;
            const start = x;
            while (x + 1 < width && columns[x+1]) x++;
            ranges.push([start,x]);
        }
        if (ranges.length !== 5) return null;
        const ink = histograms.map(histogram => {
            let count = 0;
            for (let value = 0; value < 256; value++) {
                count += histogram[value];
                if (count >= samples / 2) return value;
            }
            return 0;
        });
        const direction = ink.map(value => 255 - value);
        const norm = direction.reduce((sum,value) => sum + value * value,0);
        const wave = new Uint8ClampedArray(source), letters = [];
        const nearSeed = (x,y) => {
            for (let yy = Math.max(0,y-2); yy <= Math.min(height-1,y+2); yy++)
                for (let xx = Math.max(0,x-2); xx <= Math.min(width-1,x+2); xx++)
                    if (seeds[yy*width+xx]) return true;
            return false;
        };
        for (const [first,last] of ranges) {
            let top = height, bottom = -1;
            for (let y = 0; y < height; y++) for (let x = first; x <= last; x++)
                if (seeds[y*width+x]) { top = Math.min(top,y); bottom = Math.max(bottom,y); }
            if (bottom < top) return null;
            const x0 = Math.max(0,first-3), y0 = Math.max(0,top-3);
            const w = Math.min(width,last+4)-x0, h = Math.min(height,bottom+4)-y0;
            const pixels = new Uint8ClampedArray(w*h*4);
            for (let y = y0; y < y0+h; y++) for (let x = x0; x < x0+w; x++) {
                const p = y*width+x, i = p*4;
                const alpha = ((255-source[i])*direction[0] + (255-source[i+1])*direction[1] +
                    (255-source[i+2])*direction[2]) / norm;
                const error = Math.sqrt(direction.reduce((sum,value,c) =>
                    sum + (source[i+c] - (255-alpha*value)) ** 2,0) / 3);
                const nearby = seeds[p] || ((source[i] < 250 || source[i+1] < 250 || source[i+2] < 250) && nearSeed(x,y));
                // Clear the compressed edge fringe too, so no letter outline vibrates with the sine.
                if (nearby) { wave[i] = wave[i+1] = wave[i+2] = 255; wave[i+3] = 255; }
                if (!seeds[p] && !(alpha >= .02 && error < 12 && nearby)) continue;
                const j = ((y-y0)*w+x-x0)*4;
                pixels[j] = ink[0]; pixels[j+1] = ink[1]; pixels[j+2] = ink[2];
                pixels[j+3] = Math.round(Math.max(0,Math.min(1,alpha))*source[i+3]);
            }
            letters.push({x:x0,y:y0,width:w,height:h,pixels});
        }
        return {width,height,wave,letters};
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = {separateLogoPixels};
        return;
    }
    const document = root.document;
    if (!document) return;
    const intro = document.getElementById('vwomaIntro');
    if (!intro) return;
    const mark = intro.querySelector('.vwoma-intro-mark');
    const original = intro.querySelector('.vwoma-intro-original');
    const media = root.matchMedia?.('(prefers-reduced-motion: reduce)');
    const removers = [];
    let closed = false, preparing = false, playing = false, deadline = 0, fuse = 0;
    const listen = (target,type,handler,options) => {
        target.addEventListener(type,handler,options);
        removers.push(() => target.removeEventListener(type,handler,options));
    };
    function finish() {
        if (closed) return;
        closed = true;
        root.clearTimeout(deadline); root.clearTimeout(fuse);
        for (const remove of removers) remove();
        intro.hidden = true;
        intro.classList.remove('is-playing');
        intro.remove();
    }
    if (!mark || !original || media?.matches || document.visibilityState === 'hidden') {
        finish(); return;
    }
    const cancelBeforeStart = () => { if (!playing) finish(); };
    if ('PointerEvent' in root) listen(document,'pointerdown',cancelBeforeStart,{capture:true,passive:true});
    else {
        listen(document,'touchstart',cancelBeforeStart,{capture:true,passive:true});
        listen(document,'mousedown',cancelBeforeStart,true);
    }
    listen(document,'keydown',finish,true);
    listen(document,'wheel',finish,{capture:true,passive:true});
    listen(intro,'click',event => { event.preventDefault(); event.stopPropagation(); finish(); });
    listen(document,'visibilitychange',() => { if (document.visibilityState === 'hidden') finish(); });
    listen(root,'pagehide',finish);
    listen(intro,'animationend',event => {
        if (event.target === intro && event.animationName === 'vwoma-intro-exit') finish();
    });
    if (media) {
        const changed = () => { if (media.matches) finish(); };
        if (media.addEventListener) listen(media,'change',changed);
        else if (media.addListener) {
            media.addListener(changed); removers.push(() => media.removeListener(changed));
        }
    }
    // A slow image must never cover a page that the visitor has already begun using.
    deadline = root.setTimeout(finish,800);
    function prepare() {
        if (closed || preparing) return;
        preparing = true;
        try {
            const width = original.naturalWidth, height = original.naturalHeight;
            if (!width || !height || width * height > 4000000 || media?.matches ||
                document.visibilityState === 'hidden' || root.getComputedStyle(intro).position !== 'fixed') {
                finish(); return;
            }
            const probe = document.createElement('canvas');
            probe.width = width; probe.height = height;
            const context = probe.getContext('2d',{willReadFrequently:true});
            if (!context) { finish(); return; }
            context.drawImage(original,0,0,width,height);
            const layers = separateLogoPixels(context.getImageData(0,0,width,height).data,width,height);
            if (!layers) { finish(); return; }
            const motion = document.createElement('div');
            motion.className = 'vwoma-intro-motion'; motion.setAttribute('aria-hidden','true');
            const canvasFor = (pixels,w,h,className) => {
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h; canvas.className = className;
                const drawing = canvas.getContext('2d');
                if (!drawing) throw Error('Canvas unavailable');
                const image = drawing.createImageData(w,h);
                image.data.set(pixels); drawing.putImageData(image,0,0);
                return canvas;
            };
            motion.appendChild(canvasFor(layers.wave,width,height,'vwoma-intro-wave'));
            layers.letters.forEach((letter,index) => {
                const canvas = canvasFor(letter.pixels,letter.width,letter.height,'vwoma-intro-letter');
                canvas.style.left = (letter.x/width*100)+'%';
                canvas.style.top = (letter.y/height*100)+'%';
                canvas.style.width = (letter.width/width*100)+'%';
                canvas.style.height = (letter.height/height*100)+'%';
                canvas.style.setProperty('--letter-delay',(100+60*index)+'ms');
                motion.appendChild(canvas);
            });
            mark.appendChild(motion);
            probe.width = probe.height = 0;
            root.clearTimeout(deadline);
            playing = true;
            intro.classList.add('is-playing');
            intro.hidden = false;
            fuse = root.setTimeout(finish,3300);
        } catch (_) { finish(); }
    }
    listen(original,'error',finish);
    if (original.complete) {
        if (original.naturalWidth) prepare();
        else finish();
    } else listen(original,'load',prepare,{once:true});
})(globalThis);
