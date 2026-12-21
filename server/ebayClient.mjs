// Server-side eBay Browse API adapter. No credentials or tokens reach the browser.
// Bound the decompressed response, not just its (possibly compressed) wire size.
// Neither error messages nor logs include response bodies or authorization data.
const MAX_TOKEN_BYTES = 64 * 1024;
const MAX_BROWSE_BYTES = 4 * 1024 * 1024;
async function readBoundedJson(response, maxBytes) {
  if (!response.body) throw new Error('Missing eBay response body');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    const length = response.headers.get('content-length');
    if (length && /^\d+$/.test(length) && Number(length) > maxBytes) throw new Error('eBay response too large');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('eBay response too large');
      chunks.push(value);
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
    } catch { throw new Error('Invalid eBay JSON response'); }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}
export function createEbayClient({clientId, clientSecret, fetchImpl = fetch, now = Date.now, quota} = {}) {
  let token, expires = 0, pending;
  async function request(url, options) {
    await quota?.reserve();
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(10000) });
    if (quota && (response.status === 429 || response.status === 503)) {
      const retryAfter = response.headers.get('Retry-After');
      await response.body?.cancel().catch(() => {});
      throw await quota.defer({ status: response.status, retryAfter });
    }
    return response;
  }
  async function accessToken() {
    if (token && now() < expires) return token;
    if (!clientId || !clientSecret) throw new Error('eBay credentials not configured');
    if (!pending) pending = (async () => {
      const response = await request('https://api.ebay.com/identity/v1/oauth2/token', {
        method: 'POST', redirect: 'error',
        headers: {Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({grant_type:'client_credentials',scope:'https://api.ebay.com/oauth/api_scope'})
      });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error('eBay OAuth HTTP ' + response.status); }
      const data = await readBoundedJson(response, MAX_TOKEN_BYTES);
      if (!data || typeof data.access_token !== 'string' || !data.access_token.trim() || data.access_token.length > 16_384 || /[\r\n]/.test(data.access_token) || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new Error('Invalid eBay token response');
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
      filters.push('price:['+(minPrice??'')+(maxPrice===undefined?'':'..'+maxPrice)+']','priceCurrency:'+currency);
    }
    if(buyingOption!==undefined){
      if(!['FIXED_PRICE','AUCTION','ANY'].includes(buyingOption)) throw new Error('Invalid buying option');
      filters.push('buyingOptions:{'+(buyingOption==='ANY'?'FIXED_PRICE|AUCTION':buyingOption)+'}');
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
    const searchWith = bearer => request(url, {redirect:'error',headers:{Authorization:'Bearer '+bearer,'X-EBAY-C-MARKETPLACE-ID':marketplace}});
    const usedToken = await accessToken();
    let response = await searchWith(usedToken);
    if (response.status===401) {
      await response.body?.cancel().catch(() => {});
      // Concurrent requests rejected with the same old token share a refresh.
      if (token === usedToken) { token=undefined; expires=0; }
      response=await searchWith(await accessToken());
    }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error('eBay Browse HTTP '+response.status); }
    const data = await readBoundedJson(response, MAX_BROWSE_BYTES);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
      (data.itemSummaries === undefined ? data.total !== 0 : !Array.isArray(data.itemSummaries)) ||
      (data.total !== undefined && (!Number.isSafeInteger(data.total) || data.total < 0))) throw new Error('Invalid eBay search response');
    if (data.itemSummaries?.length > limit || (data.total === 0 && data.itemSummaries?.length)) throw new Error('Invalid eBay page size');
    if (Number.isSafeInteger(data.total) && (data.itemSummaries?.length ?? 0) < Math.min(limit, Math.max(0, data.total - offset))) throw new Error('Incomplete eBay result page');
    if (data.itemSummaries?.some(x => !x || typeof x.itemId !== 'string' || !x.itemId.length || x.itemId.length > 512 || typeof x.title !== 'string' || !x.title.trim() || x.title.length > 1000)) throw new Error('Incomplete eBay result');
    if (Array.isArray(data.errors) && data.errors.length) throw new Error('Invalid eBay search response');
    return {items:(data.itemSummaries ?? []).map(x=>({id:x.itemId,title:x.title,price:x.price?.value??null,currency:x.price?.currency??null,url:x.itemWebUrl??null,image:x.image?.imageUrl??null,listedAt:x.itemCreationDate??null,marketplace, buyingOptions:Array.isArray(x.buyingOptions)?x.buyingOptions:null, conditionId:x.conditionId??null, country:x.itemLocation?.country??null})),total:Number.isFinite(data.total)?data.total:null};
  }};
}
