import {createHash} from 'node:crypto';
import {createReadStream,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join,normalize} from 'node:path';
import {extractFile} from '@electron/asar';

const {name,version}=JSON.parse(readFileSync('package.json','utf8'));
const arch=process.arch;
const [asset,folder]={
  win32:[`ZEN-Setup-v${version}.exe`,'win-unpacked/resources'],
  darwin:[`ZEN-v${version}-${arch}.dmg`,(arch==='arm64'?'mac-arm64':'mac')+'/ZEN.app/Contents/Resources'],
  linux:[`ZEN-v${version}-${arch}.tar.gz`,'linux-unpacked/resources'],
}[process.platform];
const root=join('dist-packaged',folder);
const asar=join(root,'app.asar');
const pkg=JSON.parse(extractFile(asar,'package.json').toString());
if(pkg.version!==version || pkg.name!==name || pkg.productName!=='ZEN') throw Error('Unexpected packaged application identity');
for(const file of [pkg.main,'dist/renderer/index.html','dist/main/ollama-release.json']) {
  if (!extractFile(asar,normalize(file)).length) throw Error('Empty packaged file '+file);
}
for(const file of ['licenses/LICENSE','licenses/openclaw/LICENSE','licenses/deepseek/LICENSE','licenses/THIRD_PARTY_NOTICES.md','python/sidecar/voice.py']) {
  if (!statSync(join(root,file)).size) throw Error('Missing resource '+file);
}
const hash=createHash('sha256');
const archive=join('dist-packaged',asset);
if(statSync(archive).size<1024*1024) throw Error('Package appears truncated');
for await(const chunk of createReadStream(archive)) hash.update(chunk);
const line=hash.digest('hex')+'  '+asset;
writeFileSync('dist-packaged/SHA256SUMS',line+'\n');
console.log(line);
