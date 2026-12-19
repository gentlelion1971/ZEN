// Finances connector via Plaid (owner 2026-12-18): the TurboTax
// pattern. The user logs into their bank inside Plaid Link; ZEN
// never sees bank credentials and stores only the Plaid access
// token in the OS-encrypted secret store. The user supplies their
// own Plaid developer client_id/secret (free tier), so data flows
// bank -> Plaid -> this device, with the local model on top.
// Read-only tools: accounts, balances, transactions, liabilities.
import {getSetting,setSetting} from '../store.js';
import {getSecret,setSecret,deleteSecret} from '../credentials.js';
import {connectorMode} from './connectors.js';
import type {ToolDefinition} from './types.js';

const ENVS=['sandbox','development','production'] as const;
type PlaidEnv=typeof ENVS[number];
function plaidEnv():PlaidEnv{
  const env=getSetting('plaid:env','sandbox') as PlaidEnv;
  return ENVS.includes(env)?env:'sandbox';
}
function credentials():{clientId:string;secret:string}|null{
  const clientId=getSetting('plaid:client-id','');
  const secret=getSecret('plaid:secret');
  return clientId&&secret?{clientId,secret}:null;
}
export function plaidStatus(){
  return {configured:!!credentials(),env:plaidEnv(),
    connected:!!getSecret('plaid:access-token'),
    institution:getSetting('plaid:institution','')};
}
export function savePlaidKeys(clientId:string,secret:string,env:string){
  if(!clientId.trim()||!secret.trim())throw Error('Plaid client_id and secret are required.');
  setSetting('plaid:client-id',clientId.trim());
  setSecret('plaid:secret',secret.trim());
  setSetting('plaid:env',ENVS.includes(env as PlaidEnv)?env:'sandbox');
  return plaidStatus();
}
async function plaidApi(path:string,body:Record<string,unknown>):Promise<Record<string,unknown>>{
  const creds=credentials();
  if(!creds)throw Error('Plaid is not configured. Add your Plaid client_id and secret in Settings > Connectors > Finances.');
  const response=await fetch(`https://${plaidEnv()}.plaid.com${path}`,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_id:creds.clientId,secret:creds.secret,...body}),
    signal:AbortSignal.timeout(60000),
  });
  const parsed=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok){
    const message=typeof parsed.error_message==='string'?parsed.error_message:`Plaid HTTP ${response.status}`;
    throw Error(message);
  }
  return parsed;
}
export async function plaidLinkToken():Promise<string>{
  const result=await plaidApi('/link/token/create',{
    user:{client_user_id:'zen-local-user'},
    client_name:'ZEN',language:'en',country_codes:['US'],
    products:['transactions','liabilities'],
  });
  return String(result.link_token??'');
}
export async function plaidExchange(publicToken:string,institution=''){
  const result=await plaidApi('/item/public_token/exchange',{public_token:publicToken});
  const accessToken=String(result.access_token??'');
  if(!accessToken)throw Error('Plaid did not return an access token.');
  setSecret('plaid:access-token',accessToken);
  setSetting('plaid:item-id',String(result.item_id??''));
  setSetting('plaid:institution',institution);
  return plaidStatus();
}
export function plaidDisconnect(){
  deleteSecret('plaid:access-token');
  setSetting('plaid:institution','');
  return plaidStatus();
}
function accessToken():string{
  const token=getSecret('plaid:access-token');
  if(!token)throw Error('No bank connected. Connect Finances (Plaid) in Settings > Connectors.');
  return token;
}
const obj=(properties:Record<string,unknown>,required:string[]=[])=>
  ({type:'object',properties,required,additionalProperties:false});
function readOnlyTool(name:string,description:string,
  parameters:Record<string,unknown>,
  run:(args:Record<string,unknown>)=>Promise<unknown>):ToolDefinition{
  return {name,description,parameters,
    // Finances permission mode: ask confirms, low-risk/allow-all run
    // read-only bank tools without approval (standing grant).
    get requiresConfirmation(){return connectorMode('finances')==='ask';},
    handler:async args=>{
      try{return {ok:true,data:await run(args)};}
      catch(error){return {ok:false,error:error instanceof Error?error.message:String(error)};}
    }};
}
export const plaidTools:ToolDefinition[]=[
  readOnlyTool('finances_accounts',
    'List connected bank/card accounts with balances (Finances/Plaid connector). Use for balance, account and net-worth questions.',
    obj({}),
    async()=>{
      const result=await plaidApi('/accounts/balance/get',{access_token:accessToken()});
      const accounts=(result.accounts as Record<string,unknown>[]??[]).map(a=>({
        name:a.name,officialName:a.official_name,type:a.type,subtype:a.subtype,mask:a.mask,
        balances:a.balances}));
      return {institution:getSetting('plaid:institution',''),accounts};
    }),
  readOnlyTool('finances_transactions',
    'Recent bank/card transactions from the Finances/Plaid connector. Use for spending, charges, deposits and statement questions.',
    obj({days:{type:'number',description:'Lookback days, default 30, max 730.'}}),
    async args=>{
      const days=Math.min(730,Math.max(1,Number(args.days)||30));
      const end=new Date(),start=new Date(Date.now()-days*86400000);
      const fmt=(d:Date)=>d.toISOString().slice(0,10);
      const result=await plaidApi('/transactions/get',{
        access_token:accessToken(),start_date:fmt(start),end_date:fmt(end),
        options:{count:100,offset:0}});
      const transactions=(result.transactions as Record<string,unknown>[]??[]).map(t=>({
        date:t.date,name:t.name,amount:t.amount,category:t.personal_finance_category,
        pending:t.pending,accountId:t.account_id}));
      return {total:result.total_transactions,transactions};
    }),
  readOnlyTool('finances_liabilities',
    'Credit card / loan liabilities (balances, APR, due dates) from the Finances/Plaid connector.',
    obj({}),
    async()=>{
      const result=await plaidApi('/liabilities/get',{access_token:accessToken()});
      return result.liabilities??{};
    }),
];
