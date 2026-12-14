import type {Page} from 'playwright';

// Merchant metadata is untrusted evidence. Only return typed, bounded fields.
// Missing quantities, shipping costs and currencies must never be guessed.
export async function productObservations(page:Page){
  const blocks=await page.locator('script[type="application/ld+json"]').evaluateAll(nodes=>{
    const result:string[]=[];
    let remaining=128*1024;
    for(const node of nodes.slice(0,16)){
      const value=node.textContent??'';
      if(!value||value.length>remaining)continue;
      result.push(value);
      remaining-=value.length;
    }
    return result;
  });
  const origin=new URL(page.url()).origin;
  const offers:Record<string,unknown>[]=[];
  const queue:unknown[]=[];
  for(const block of blocks){
    try{queue.push(JSON.parse(block));}catch{/* Incomplete metadata is not evidence. */}
  }
  const label=(value:unknown)=>typeof value==='string'?value.trim().slice(0,100):undefined;
  const amount=(value:unknown)=>{
    if(typeof value!=='string'&&typeof value!=='number')return;
    if(!/^\d{1,9}(?:\.\d{1,4})?$/.test(String(value)))return;
    return Number(value);
  };
  for(let i=0;i<queue.length&&i<128&&offers.length<5;i++){
    const node=queue[i];
    if(!node||typeof node!=='object')continue;
    if(Array.isArray(node)){queue.push(...node.slice(0,32));continue;}
    const data=node as Record<string,unknown>;
    for(const key of ['@graph','itemListElement','item','hasVariant','mainEntity']){
      if(data[key]&&queue.length<256)queue.push(data[key]);
    }
    if(data['@type']!=='Product'||!label(data.name))continue;
    for(const offer of (Array.isArray(data.offers)?data.offers:[data.offers]).slice(0,5)){
      if(offers.length>=5||offer?.['@type']!=='Offer')continue;
      const price=amount(offer.price);
      const currency=label(offer.priceCurrency);
      if(price===undefined||!currency||!/^[A-Z]{3}$/.test(currency))continue;
      let url:string|undefined;
      const link=offer.url??data.url;
      if(typeof link==='string'){
        try{
          const parsed=new URL(link,page.url());
          if(parsed.origin===origin&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash&&parsed.href.length<=240)
            url=parsed.href;
        }catch{/* Never synthesize a destination. */}
      }
      const count=amount(data.numberOfItems);
      const quantity=count&&Number.isInteger(count)?count:undefined;
      const availability=label(offer.availability)?.split('/').pop();
      const brand=typeof data.brand==='string'?label(data.brand):label((data.brand as {name?:string})?.name);
      offers.push({name:label(data.name),brand,color:label(data.color),size:label(data.size),
        price,currency,quantity,perItem:quantity?Number((price/quantity).toFixed(4)):undefined,
        availability,url});
    }
  }
  return offers;
}
