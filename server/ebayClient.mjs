// Server-side eBay Browse API adapter. No credentials or tokens reach the browser.
export function createEbayClient({clientId, clientSecret, fetchImpl = fetch, now = Date.now} = {}) {
  let token, expires = 0, pending;
  async function accessToken() {
    if (token && now() < expires) return token;
    if (!clientId || !clientSecret) throw new Error('eBay credentials not configured');
    if (!pending) pending = (async () => {
      const response = await fetchImpl('https://api.ebay.com/identity/v1/oauth2/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: {Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({grant_type:'client_credentials',scope:'https://api.ebay.com/oauth/api_scope'})
      });
      if (!response.ok) throw new Error('eBay OAuth HTTP ' + response.status);
      const data = await response.json();
      if (typeof data.access_token !== 'string' || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new Error('Invalid eBay token response');
      token = data.access_token; expires = now() + Math.max(0,data.expires_in - 60)*1000;
      return token;
    })().finally(() => {pending = undefined;});
    return pending;
  }
  return {async search({query, marketplace='EBAY_US', limit=50, offset=0, minPrice, maxPrice, currency='USD', buyingOption, conditionIds, country} = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 100) throw new Error('Invalid search query');
    if (!['EBAY_US','EBAY_GB','EBAY_DE','EBAY_AU','EBAY_CA','EBAY_IE'].includes(marketplace)) throw new Error('Unsupported marketplace');
    if (!Number.isInteger(limit) || limit<1 || limit>200 || !Number.isInteger(offset) || offset<0 || offset>=10000 || offset%limit!==0) throw new Error('Invalid pagination');
    const url = new URL('https://api.ebay.com/buy/browse/v1/item_summary/search');
    url.search = new URLSearchParams({q:query.trim(),limit:String(limit),offset:String(offset),sort:'newlyListed'}).toString();
    const filters=[];
    for(const price of [minPrice,maxPrice]) if(price!==undefined && (!Number.isFinite(price)||price<0)) throw new Error('Invalid price');
    if(minPrice!==undefined && maxPrice!==undefined && minPrice>maxPrice) throw new Error('Invalid price range');
    if(minPrice!==undefined || maxPrice!==undefined){
      if(!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency');
      filters.push('price:['+(minPrice??'')+'..'+(maxPrice??'')+']','priceCurrency:'+currency);
    }
    if(buyingOption!==undefined){
      if(!['FIXED_PRICE','AUCTION'].includes(buyingOption)) throw new Error('Invalid buying option');
      filters.push('buyingOptions:{'+buyingOption+'}');
    }
    if(conditionIds!==undefined){
      if(!Array.isArray(conditionIds)||!conditionIds.length||conditionIds.some(x=>!Number.isInteger(x)||x<1)) throw new Error('Invalid condition IDs');
      filters.push('conditionIds:{'+conditionIds.join('|')+'}');
    }
    if(country!==undefined){
      if(!/^[A-Z]{2}$/.test(country)) throw new Error('Invalid country');
      filters.push('itemLocationCountry:'+country);
    }
    if(filters.length) url.searchParams.set('filter',filters.join(','));
    const request = async () => fetchImpl(url, {redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+await accessToken(),'X-EBAY-C-MARKETPLACE-ID':marketplace}});
    let response = await request();
    if (response.status===401) {token=undefined; expires=0; response=await request();}
    if (!response.ok) throw new Error('eBay Browse HTTP '+response.status);
    const data = await response.json();
    if (data.itemSummaries !== undefined && !Array.isArray(data.itemSummaries)) throw new Error('Invalid eBay search response');
    return {items:(data.itemSummaries ?? []).filter(x=>typeof x.itemId==='string' && typeof x.title==='string').map(x=>({id:x.itemId,title:x.title,price:x.price?.value??null,currency:x.price?.currency??null,url:x.itemWebUrl??null,image:x.image?.imageUrl??null,listedAt:x.itemCreationDate??null,marketplace})),total:Number.isFinite(data.total)?data.total:null};
  }};
}
