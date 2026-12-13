// A typed, reversible settings interface. The LLM supplies intent, never a
// raw settings key, file path, SQL statement or executable command.
export const preferenceKeys = {
  responseLanguage: 'default-response-language',
  theme: 'theme',
  thinking: 'thinking-enabled',
  resultValidator: 'result-validator-enabled',
  voice: 'tts_voice',
  preferredModel: 'preferred-local-model',
  orchestratorModel: 'orchestrator-model',
} as const;
export type PreferenceName = keyof typeof preferenceKeys;
export type PreferencePatch = Partial<Record<PreferenceName,string>>;
export const preferenceDefaults: Record<PreferenceName,string> = {
 responseLanguage:'auto',theme:'dark',thinking:'false',resultValidator:'false',voice:'zh_CN-huayan-medium',preferredModel:'automatic',orchestratorModel:'automatic',
};
export function validatePreferences(input:unknown,installed:string[]):PreferencePatch {
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Settings changes must be an object.');
 const result:PreferencePatch={};
 for(const [name,value] of Object.entries(input)){
  if(!Object.hasOwn(preferenceKeys,name)||typeof value!=='string')throw Error('Unsupported setting: '+name);
  const key=name as PreferenceName;
  if(key==='responseLanguage'){
   if(value!=='auto') {if(value.length>35||!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value))throw Error('Choose a supported language code, e.g. zh-CN or en.');try{Intl.getCanonicalLocales(value);}catch{throw Error('Invalid language code');}}
  }else if(key==='theme'){if(!['dark','light'].includes(value))throw Error('Theme must be dark or light.');}
  else if(key==='thinking'||key==='resultValidator'){if(!['true','false'].includes(value))throw Error('Choose true or false.');}
  else if(key==='voice'){if(!['zh_CN-huayan-medium','en_US-lessac-medium'].includes(value))throw Error('Unknown voice.');}
  else if((key==='preferredModel'||key==='orchestratorModel')){if(value!=='automatic'&&(!installed.includes(value)||/(?:[-:]cloud)(?:$|[-:])/i.test(value)))throw Error('Model is not installed. Use the model preparation tool first.');}
  result[key]=value;
 }
 if(!Object.keys(result).length)throw Error('No settings changes requested.');
 return result;
}
export function chooseInstalledModel(installed:string[],ram:number,vram:number,goal:'speed'|'balanced'|'quality'):string|null {
 const G=1024**3;
 const small=ram>=12*G?['qwen3:1.7b','qwen3:4b','qwen2.5:7b','qwen3:8b']:ram>=8*G?['qwen3:1.7b','qwen3:4b']:['qwen3:1.7b'];
 const balanced=vram>=8*G&&ram>=12*G?['qwen3:8b','qwen2.5:7b','qwen3:4b','qwen3:1.7b']:ram>=12*G?['qwen3:4b','qwen2.5:7b','qwen3:1.7b']:['qwen3:1.7b','qwen3:4b'];
 const quality=vram>=11*G&&ram>=16*G?['qwen3:14b',...balanced]:balanced;
 const order=goal==='speed'?small:goal==='quality'?quality:balanced;
 return order.find(t=>installed.includes(t))??null;
}
