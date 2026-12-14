'use strict';
// Builds dist/hello-ai-marketing.html: ONE self-contained file (CSS + JS + privacy policy inlined)
// that opens by double-click and runs in demo mode (sample replies, sample admin data).
// Run:  node tools/build-standalone.js
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const read = (p) => fs.readFileSync(path.join(pub, p), 'utf8');

let html = read('index.html');
const css = read('css/styles.css');
const js = read('js/app.js');
const privacy = read('privacy.html').match(/<main id="policy"[\s\S]*?<\/main>/)[0];
const favicon = 'data:image/png;base64,' + fs.readFileSync(path.join(pub, 'icons/favicon-32.png')).toString('base64');

html = html
  .replace(/<link rel="manifest"[^>]*>\n?/, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>\n?/, '')
  .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${favicon}">`)
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>\n${css}\n</style>`)
  .replace(/<script src="js\/app.js" defer><\/script>/, () => {
    const overlay = `
<template id="privacyTpl">${privacy}</template>
<script>
(function(){
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href="privacy.html"]');
    if (!a) return;
    e.preventDefault();
    var wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.style.alignItems = 'start';
    wrap.style.overflowY = 'auto';
    var box = document.createElement('div');
    box.className = 'modal';
    box.style.maxWidth = '760px';
    box.appendChild(document.getElementById('privacyTpl').content.cloneNode(true));
    var close = document.createElement('button');
    close.type = 'button'; close.className = 'btn primary block'; close.textContent = 'Close';
    close.onclick = function () { wrap.remove(); };
    box.appendChild(close);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
  });
})();
</script>
<script>
${js.replace(/<\/script>/g, '<\\/script>')}
</script>`;
    return overlay;
  });

fs.mkdirSync(path.join(__dirname, '..', 'dist'), { recursive: true });
const out = path.join(__dirname, '..', 'dist', 'hello-ai-marketing.html');
fs.writeFileSync(out, html);
console.log('Wrote', out, Math.round(html.length / 1024) + ' KB');
