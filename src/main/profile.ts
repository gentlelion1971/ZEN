// Assistant profile (owner 2026-12-18): the user may rename the
// assistant (display name / nickname instead of ZEN) and assign it
// an email inbox, so sending it an email is sending it a request.
import {getSetting,setSetting} from './store.js';

export function displayName():string{
  return getSetting('profile:display-name','').trim()||'ZEN';
}
export function setDisplayName(name:string):string{
  const trimmed=name.trim().slice(0,40);
  setSetting('profile:display-name',trimmed);
  return displayName();
}
export interface AgentEmailConfig{
  enabled:boolean;accountId:string;allowlist:string[];
}
export function agentEmailConfig():AgentEmailConfig{
  let allowlist:string[]=[];
  try{allowlist=JSON.parse(getSetting('profile:agent-email-allowlist','[]')) as string[];}catch{allowlist=[];}
  return {enabled:getSetting('profile:agent-email-enabled','false')==='true',
    accountId:getSetting('profile:agent-email-account',''),
    allowlist:allowlist.map(a=>a.toLowerCase())};
}
export function setAgentEmailConfig(config:AgentEmailConfig):AgentEmailConfig{
  setSetting('profile:agent-email-enabled',config.enabled?'true':'false');
  setSetting('profile:agent-email-account',config.accountId);
  setSetting('profile:agent-email-allowlist',
    JSON.stringify(config.allowlist.map(a=>a.trim().toLowerCase()).filter(Boolean)));
  return agentEmailConfig();
}
export function profileStatus(){
  return {displayName:displayName(),agentEmail:agentEmailConfig()};
}
