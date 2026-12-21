from playwright.sync_api import sync_playwright
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from pathlib import Path
import os, json, time
# Run from a temporary, isolated store. No eBay credentials or live API calls.
temporary = TemporaryDirectory(prefix='pinged-browser-')
root = Path(__file__).resolve().parents[1]
env = {**os.environ, 'PINGED_BROWSER_QA_STORE': str(Path(temporary.name) / 'state.json')}
server = Popen(['node', '--input-type=module', '-e',
  "import {createApiServer} from './server/api.mjs'; import {createPingService} from './server/service.mjs'; import {FilePollStore} from './server/polling.mjs'; import {EbayDeferredError} from './server/ebayQuota.mjs'; const store=new FilePollStore(process.env.PINGED_BROWSER_QA_STORE); const service=createPingService({store,ebayOnly:true,ebayConfigured:false,checker:async(_source,_keyword,options)=>{if(options.ebayCriteria.maxPrice===350)throw new EbayDeferredError('provider-rate-limit',Date.now()+3600000);return {status:'ok',matches:[],scan:{pages:1,scanned:2,totalReported:2,truncated:false,olderSkipped:2}};}}); const samples=[['All','Mock Pikachu card','2026-12-19T10:00:00Z',false],['Watches','Mock Seiko watch','2026-12-20T10:00:00Z',true],['Collectibles','Mock Sericho slice','2026-12-18T10:00:00Z',false]]; for(const [folder,title,discoveredAt,saved] of samples){const ping=await service.create({request:'QA fixture '+title,keyword:title,sourceIds:['ebay'],folder});await service.setEnabled(ping.id,false);await store.transaction(state=>{state.pings.find(p=>p.id===ping.id).inbox=[{id:'mock-'+folder,title,link:'https://www.ebay.com/itm/123',sourceId:'ebay',summary:'50 USD',discoveredAt,saved,feedback:null,matchedKeyword:title,listingEvidence:{buyingOptions:['FIXED_PRICE'],country:'JP',conditionId:3000}},...(folder==='Collectibles'?Array.from({length:30},(_,i)=>({id:'mock-extra-'+i,title:'Mock extra '+i,link:'https://www.ebay.com/itm/123',sourceId:'ebay',summary:'10 USD',discoveredAt:'2026-12-17T10:00:00Z',saved:false,feedback:null})):[])];});} const api=createApiServer({service}); setInterval(()=>void service.runDue().catch(()=>{}),100).unref(); api.listen(0,'127.0.0.1',()=>console.log(api.address().port));"
], stdout=PIPE, text=True, cwd=root, env=env)
try:
 port = int(server.stdout.readline().strip())
 with sync_playwright() as p:
  executable = os.environ.get('PINGED_CHROMIUM_EXECUTABLE')
  options = ({'executable_path': executable, 'args': ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--single-process','--no-zygote']} if executable else {})
  b=p.chromium.launch(headless=True, **options)
  page=b.new_page(viewport={'width':1280,'height':900})
  page.set_default_timeout(8000)
  errors=[]
  page.on('pageerror',lambda err:errors.append(str(err)))
  page.goto(f'http://127.0.0.1:{port}/')
  page.get_by_text('eBay API credentials are not configured',exact=False).wait_for()
  page.get_by_text('Free to use',exact=True).wait_for()
  page.get_by_text('0 of 3 active Pings',exact=True).wait_for()
  assert page.get_by_role('heading',name='Find it on eBay.').is_visible()
  assert not page.locator('#alert-request').is_visible()
  # Primary direct search: no assistant step required.
  page.get_by_label('eBay search keywords').fill('1996 Japanese Pikachu PSA 10')
  page.get_by_label('Maximum price (USD)').fill('350')
  page.get_by_label('Buying option').select_option('FIXED_PRICE')
  page.get_by_label('Item location (country code)').fill('JP')
  page.get_by_role('button',name='More filters',exact=False).click()
  page.get_by_label('Folder').fill('Collectibles')
  page.get_by_label('eBay condition IDs (optional)').fill('3000')
  page.get_by_label('Title must include (optional)').fill('PSA 10, 1996')
  page.get_by_label('Title must exclude (optional)').fill('proxy, reprint')
  page.get_by_role('button',name='Save search',exact=True).click()
  page.get_by_text('Search saved on this device. Monitoring has not started.',exact=True).wait_for()
  page.reload()
  page.locator('article.alert-card').filter(has_text='1996 Japanese Pikachu PSA 10').get_by_role('button',name='Set up monitoring').click()
  assert page.get_by_label('eBay search keywords').input_value()=='1996 Japanese Pikachu PSA 10'
  assert page.get_by_label('Maximum price (USD)').input_value()=='350'
  assert page.get_by_label('Buying option').input_value()=='FIXED_PRICE'
  assert page.get_by_label('Item location (country code)').input_value()=='JP'
  assert page.get_by_label('Folder').input_value()=='Collectibles'
  assert page.get_by_label('eBay condition IDs (optional)').input_value()=='3000'
  assert page.get_by_label('Title must include (optional)').input_value()=='1996, psa 10'
  assert page.get_by_label('Title must exclude (optional)').input_value()=='proxy, reprint'
  page.get_by_role('button',name='Start Ping').click()
  card=page.locator('.live-pings .alert-card').first
  card.get_by_text('Up to 350 USD',exact=False).wait_for()
  card.get_by_text('Title requires: 1996, psa 10',exact=False).wait_for()
  page.get_by_text('1 of 3 active Pings',exact=True).wait_for()
  # The fixture never calls eBay; it emits a controlled simulated 429.
  for _ in range(80):
   state = json.loads(Path(env['PINGED_BROWSER_QA_STORE']).read_text())
   if state['pings'][0].get('checks', {}).get('ebay', {}).get('status') == 'deferred':
    break
   time.sleep(0.05)
  else:
   raise AssertionError('mock provider deferral was not persisted')
  page.reload()
  card.get_by_text('eBay rate limited · next check',exact=False).wait_for()
  card.get_by_role('button',name='Edit').click()
  assert page.get_by_label('Maximum price (USD)').input_value()=='350'
  page.get_by_label('Maximum price (USD)').fill('250')
  page.get_by_label('Title must exclude (optional)').fill('proxy, replica')
  page.get_by_role('button',name='Save changes').click()
  card.get_by_text('Up to 250 USD',exact=False).wait_for()
  card.get_by_text('Title excludes: proxy, replica',exact=False).wait_for()
  for _ in range(80):
   state = json.loads(Path(env['PINGED_BROWSER_QA_STORE']).read_text())
   if state['pings'][0].get('checks', {}).get('ebay', {}).get('lastSuccessfulScan'):
    break
   time.sleep(0.05)
  else:
   raise AssertionError('mock successful baseline was not persisted')
  page.reload()
  card.get_by_text('Baseline established',exact=False).wait_for()
  card.get_by_text('2 listings scanned',exact=False).wait_for()
  card.get_by_text('Last success',exact=True).wait_for()
  card.get_by_text('Up to 250 USD',exact=False).wait_for()
  card.get_by_role('button',name='Pause').click()
  card.get_by_role('button',name='Resume').wait_for()
  card.get_by_role('button',name='Resume').click()
  card.get_by_role('button',name='Pause').wait_for()
  page.set_viewport_size({'width':390,'height':844})
  page.evaluate('window.scrollTo(0,0)')
  page.get_by_role('button',name='More filters',exact=False).click()
  assert page.get_by_label('Title must include (optional)').is_visible()
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'title filters mobile overflow'
  page.get_by_role('button',name='More filters',exact=False).click()
  page.get_by_role('button',name='Describe a search instead',exact=False).click()
  page.locator('#alert-request').fill('Find Sericho meteorite under $100')
  page.get_by_role('button',name='Review alert').click()
  page.get_by_role('button',name='Save draft').wait_for()
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'mobile horizontal overflow'
  page.get_by_role('button',name='Save draft').click()
  page.get_by_text('Idea saved on this device.',exact=False).wait_for()
  # Collector checks: neither population nor landed budget becomes price.
  page.locator('#alert-request').fill('Find Pikachu PSA 10 population below 100 under $350 including shipping to Korea')
  page.get_by_role('button',name='Review alert').click()
  page.get_by_text('Not part of automatic matching',exact=True).wait_for()
  page.get_by_text('No price bound was inferred',exact=False).wait_for()
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
  page.locator('.review-panel').get_by_role('button',name='Set up monitoring').click()
  assert page.get_by_label('eBay search keywords').input_value()=='Pikachu PSA 10'
  assert page.get_by_label('Maximum price (USD)').input_value()==''
  assert page.get_by_label('Item location (country code)').input_value()==''
  start=page.get_by_role('button',name='Start Ping')
  assert start.is_disabled()
  page.get_by_label('Maximum price (USD)').fill('300')
  assert start.is_disabled()
  page.get_by_role('checkbox',name='I understand.',exact=False).check()
  assert start.is_enabled()
  start.click()
  page.get_by_text('2 of 3 active Pings',exact=True).wait_for()
  advanced=page.locator('.live-pings .alert-card').filter(has_text='population below 100')
  advanced.get_by_text('Not verified:',exact=False).wait_for()
  page.reload()
  advanced.get_by_text('Not verified:',exact=False).wait_for()
  advanced.get_by_role('button',name='Edit').click()
  assert page.get_by_role('button',name='Save changes').is_disabled()
  assert not page.get_by_role('checkbox',name='I understand.',exact=False).is_checked()
  page.get_by_role('button',name='Cancel editing').click()
  # Actual app inbox UI with explicitly seeded simulated discoveries.
  page.set_viewport_size({'width':1280,'height':900})
  page.get_by_role('button',name='Inbox',exact=True).click()
  page.get_by_text('33 of 33 discoveries · showing 30',exact=True).wait_for()
  page.get_by_role('button',name='Show more discoveries').click()
  assert page.locator('.live-pings article.alert-card').count()==33
  page.get_by_label('Search discoveries').fill('pikachu')
  page.get_by_text('1 of 33 discoveries',exact=True).wait_for()
  assert page.locator('.live-pings article.alert-card').count()==1
  page.get_by_text('Item location: JP · Condition ID: 3000 · Buy It Now',exact=False).wait_for()
  page.get_by_label('Search discoveries').fill('not-a-match')
  page.get_by_text('No discoveries match these filters',exact=True).wait_for()
  page.get_by_role('button',name='Clear filters').click()
  page.get_by_label('Folder').select_option('All')
  page.get_by_text('1 of 33 discoveries',exact=True).wait_for()
  page.get_by_role('button',name='Save',exact=True).click()
  page.get_by_role('button',name='Unsave',exact=True).wait_for()
  page.get_by_role('button',name='Clear filters').click()
  page.get_by_label('Saved only').check()
  page.get_by_text('2 of 33 discoveries',exact=True).wait_for()
  page.get_by_label('Sort by').select_option('oldest')
  assert page.locator('.live-pings article.alert-card').first.get_by_role('heading').inner_text()=='Mock Pikachu card'
  page.set_viewport_size({'width':390,'height':844})
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'inbox mobile overflow'
  page.get_by_role('button',name='Clear filters').click()
  page.get_by_label('Search discoveries').fill('Sericho')
  page.get_by_text('1 of 33 discoveries',exact=True).wait_for()
  page.reload()
  page.get_by_role('button',name='Inbox',exact=True).click()
  page.get_by_label('Saved only').check()
  page.get_by_text('2 of 33 discoveries',exact=True).wait_for()
  assert not errors, errors
  print('PASS desktop/mobile Chromium: direct and title filters -> save/reload draft -> create -> edit -> reload -> simulated rate-limit status -> successful scan coverage -> pause/resume -> save draft -> complex collector review and confirmation -> inbox search, sorting, folder selection, save persistence and show more; no page errors or horizontal overflow')
  b.close()
finally:
 server.terminate();server.wait();temporary.cleanup()
