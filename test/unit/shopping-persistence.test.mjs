import assert from 'node:assert/strict';
import test from 'node:test';
const {shoppingGiveUpProblem}=await import('../../src/main/shopping-persistence.ts');
const {providerOrder,providerTarget,parseProviderResults,looksBlocked,parseSearchProvider}
  =await import('../../src/main/search-providers.ts');

test('owner screenshot: blocked search + apology retailer list is sent back',()=>{
  const receipts=[
    {name:'web_search',ok:false,summary:'DuckDuckGo blocked'},
    {name:'web_search',ok:false,summary:'DuckDuckGo blocked'},
    {name:'web_compare_prices',ok:false,summary:'no results'},
  ];
  const draft="I apologize, but I'm unable to access online stores due to temporary blocks on DuckDuckGo. Try again later. Visit these popular retailers directly: Amazon.com, Foot Locker.";
  assert.match(shoppingGiveUpProblem(draft,receipts),/untried routes remain/);
});
test('successful browse or honest progress is not sent back',()=>{
  assert.equal(shoppingGiveUpProblem('Found size 7 sneakers, verified on detail page.',
    [{name:'web_lookup',ok:true,summary:'walmart'}]),null);
  assert.equal(shoppingGiveUpProblem('Still checking candidates.',
    [{name:'web_search',ok:false,summary:'blocked'}]),null);
});
test('provider rotation: visible google first, background excludes google',()=>{
  assert.deepEqual(providerOrder('auto',true),['google','bing','duckduckgo','brave']);
  assert.deepEqual(providerOrder('auto',false),['bing','brave','duckduckgo','mojeek']);
  assert.equal(providerOrder('brave',true)[0],'brave');
  assert.equal(parseSearchProvider('nope'),'auto');
  assert.match(providerTarget('google','boy shoes size 7'),/google\.com\/search\?q=boy%20shoes/);
});
test('provider parsers and block detection',()=>{
  const bing='<h2><a href="https://www.walmart.com/ip/1">Boys Sneakers Size 7</a></h2>';
  assert.equal(parseProviderResults('bing',bing)[0].url,'https://www.walmart.com/ip/1');
  const google='<a href="/url?q=https://www.target.com/p/1&sa=U">Target Shoes</a>';
  assert.equal(parseProviderResults('google',google)[0].url,'https://www.target.com/p/1');
  assert.equal(looksBlocked('Please complete the CAPTCHA'),true);
  assert.equal(looksBlocked(bing),false);
});
