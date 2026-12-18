import {createHash} from 'node:crypto';
import {createEbayClient} from './ebayClient.mjs';
let defaultClient;
export async function checkEbay(keyword,{seen=new Set(),client,now=()=>new Date(),marketplace='EBAY_US'}={}) {
  if (!(seen instanceof Set)) throw new Error('seen must be a Set');
  client ??= defaultClient ??= createEbayClient({clientId:process.env.PINGED_EBAY_CLIENT_ID,clientSecret:process.env.PINGED_EBAY_CLIENT_SECRET});
  const {items,total}=await client.search({query:keyword,marketplace});
  const batch=new Set();
  const matches=[];
  for(const item of items){
    let link;
    try {const url=new URL(item.url); if(url.protocol!=='https:' || url.username || url.password || !['www.ebay.com','www.ebay.co.uk','www.ebay.de','www.ebay.com.au','www.ebay.ca','www.ebay.ie'].includes(url.hostname)) continue; link=url.href;} catch {continue;}
    const id=createHash('sha256').update('ebay:'+item.id).digest('hex');
    if(seen.has(id)||batch.has(id)) continue;
    batch.add(id);
    matches.push({id,sourceId:'ebay',title:item.title,link,summary:item.price===null?'':String(item.price)+' '+(item.currency??''),published:item.listedAt,price:item.price,currency:item.currency});
  }
  return {sourceId:'ebay',checkedAt:now().toISOString(),status:'ok',totalEntries:total??items.length,matches};
}
