import test from 'node:test';
import assert from 'node:assert/strict';
import { filterDiscoveries, describeListingEvidence } from '../src/inboxView.js';
const items=[
 {title:'Japanese Pikachu PSA 10',folder:'All',saved:false,discoveredAt:'2026-12-19T10:00:00Z',matchedKeyword:'1996 card'},
 {title:'Seiko automatic',folder:'Watches',saved:true,discoveredAt:'2026-12-20T10:00:00Z'},
 {title:'Sericho slice',folder:'Collectibles',saved:true,discoveredAt:'2026-12-18T10:00:00Z',matchedRequest:'Pallasite meteorite'}
];
test('local inbox browsing supports normalized multi-term search with original request and keyword',()=>{
 assert.deepEqual(filterDiscoveries(items,{query:'ＰＳＡ 1996'}).map(x=>x.title),[items[0].title]);
 assert.deepEqual(filterDiscoveries(items,{query:'meteorite slice'}).map(x=>x.title),[items[2].title]);
 assert.deepEqual(filterDiscoveries(items,{query:'unmatched'}),[]);
});
test('folder named All is not the all-folders sentinel; saved filter and chronology compose',()=>{
 assert.deepEqual(filterDiscoveries(items,{folder:'All'}),[items[0]]);
 assert.deepEqual(filterDiscoveries(items,{savedOnly:true,order:'oldest'}),[items[2],items[1]]);
 assert.deepEqual(filterDiscoveries(items),[items[1],items[0],items[2]]);
 assert.equal(items[0].folder,'All');
});
test('listing evidence describes only reported fields, not invented claims',()=>{
 assert.equal(describeListingEvidence(null),'');
 assert.equal(describeListingEvidence({buyingOptions:[],country:null,conditionId:null}),'');
 assert.equal(describeListingEvidence({buyingOptions:['FIXED_PRICE','AUCTION','unknown'],country:'JP',conditionId:3000}),'Item location: JP · Condition ID: 3000 · Buy It Now / Auction');
});
