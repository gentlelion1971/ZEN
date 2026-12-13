// Read-only model grounding benchmark. No desktop capture or mouse actions.
import fs from 'node:fs';
import {groundGui,validateGuiConfig} from '../dist/main/gui-grounding.js';
const [provider,endpoint,model,manifest]=process.argv.slice(2);
if(!manifest)throw Error('Usage: node scripts/test-gui-live.mjs showui|ui-tars|gui-owl http://127.0.0.1:8766/v1 model-id benchmark.json');
const cfg=validateGuiConfig({provider,endpoint,model});
const cases=JSON.parse(fs.readFileSync(manifest,'utf8'));
let pass=0;
for(const c of cases){const start=performance.now();try{const [x,y]=await groundGui(cfg,fs.readFileSync(c.png).toString('base64'),c.target);const [l,t,r,b]=c.bounds;const ok=x>=l&&x<=r&&y>=t&&y<=b;if(ok)pass++;console.log(JSON.stringify({target:c.target,ok,x,y,ms:Math.round(performance.now()-start)}));}catch(e){console.log(JSON.stringify({target:c.target,ok:false,error:String(e),ms:Math.round(performance.now()-start)}));}}
console.log(JSON.stringify({model,pass,total:cases.length}));process.exitCode=pass===cases.length?0:1;
