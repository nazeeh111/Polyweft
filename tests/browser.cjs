// Real captured Blender fixtures built in the native job, served as static files.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
const axe = require('axe-core');

async function audit(page,width){
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  await page.evaluate(axe.source);
  const faults=await page.evaluate(async()=>{
    const result=await window.axe.run({runOnly:{
      type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'],
    }});
    return result.violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])]);
  });
  assert.deepEqual(faults,[]);
}
async function check(browser,width){
  const page=await browser.newPage({viewport:{width,height:960},reducedMotion:'reduce'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const url='http://127.0.0.1:4482/';
  const first=await page.goto(url+'crossing/');
  assert.equal(first.status(),200);
  assert.equal(await first.text(),fs.readFileSync('native-interference/demo/index.html','utf8'));
  const byId=id=>page.locator('#'+id);
  await page.locator('#pair-tools:visible').waitFor();
  assert.equal(await byId('pair-number').textContent(),'1 / 20');
  assert.match(await byId('status').textContent(),/20 interfering/);
  await audit(page,width);
  await byId('pair-after').press('Enter');
  assert.equal(await byId('pair-number').textContent(),'2 / 20');
  await byId('isolate').press('Enter');
  assert.equal(await byId('isolate').getAttribute('aria-pressed'),'true');
  await page.locator('[data-geometry=left]').press('Enter');
  assert.equal(await byId('pair-state-result').textContent(),'separated');
  await page.locator('[data-geometry=merged]').press('Enter');
  assert.equal(await byId('pair-state-result').textContent(),'crossing');
  await byId('mesh-result').press('ArrowRight');
  assert.equal(await page.locator('#mesh-result:focus').count(),1);
  const white=await byId('mesh-result').evaluate(canvas=>{
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let marks=0;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]===255&&pixels[i+1]===255&&pixels[i+2]===255)marks++;
    return marks;
  });
  assert(white>=4,'missing white intersection marks');
  await page.screenshot({path:'work/screens/'+width+'-pair.png',fullPage:true});
  await page.locator('.inspection-evidence summary').first().press('Enter');
  assert.match(await byId('inspection-detail').textContent(),/Exact coordinates/);
  await audit(page,width);

  if(width===1440 || width===320) {
    await page.goto(url+'crossing/?readonly=1');
    await page.locator('#pair-tools:visible').waitFor();
    assert(await byId('export-decisions').isDisabled());
    assert(await byId('open-plan').isDisabled());
    await audit(page,width);

    await page.goto(url+'edits/');
    await page.locator('[data-filter=conflict]').press('Enter');
    const choices=page.getByRole('button',{name:'Keep left',exact:true});
    await choices.first().waitFor();
    for(let i=0;i<await choices.count();i++) {
      await choices.nth(i).press('Enter');
      assert.equal(await page.locator('.choices button:focus').count(),1);
    }
    const [exported]=await Promise.all([page.waitForEvent('download'),byId('export-decisions').press('Enter')]);
    const saved=JSON.parse(fs.readFileSync(await exported.path(),'utf8'));
    const plan=JSON.parse(fs.readFileSync('native-example/demo/plan.json','utf8'));
    assert.equal(saved.plan_id,plan.id);
    assert.deepEqual(saved.choices,Object.fromEntries(plan.changes.filter(c=>c.kind==='conflict').map(c=>[c.key,'left'])));

    // The second Tide view comes from a native four-state inspection
    // using the captured decisions. Change one field and filter it away.
    await page.goto(url+'tide/');
    await page.locator('#inspection:visible').waitFor();
    await page.locator('[data-filter=conflict]').press('Enter');
    const conflicts=plan.changes.filter(c=>c.kind==='conflict');
    assert(conflicts.length>1);
    const index=conflicts.findIndex(c=>c.domain==='vertex');
    assert(index>=0);
    const key=conflicts[index].key;
    await page.locator('.choices').nth(index).getByRole('button',{name:'Keep right'}).press('Enter');
    await byId('search').fill('unrelated-filter');
    assert.equal(await page.locator('.change').count(),0);
    const differences=byId('choice-differences');
    assert.equal(await differences.locator('li').count(),1);
    assert.equal(await differences.locator('li span').textContent(),key+' · recorded left → current right');
    assert(await byId('inspection-pair').isDisabled());
    await differences.scrollIntoViewIfNeeded();
    await page.screenshot({path:'work/screens/'+width+'-choice.png',fullPage:true});
    await audit(page,width);
    await differences.getByRole('button',{name:'Restore left for '+key,exact:true}).press('Enter');
    assert(await differences.isHidden());
    assert.equal(await page.locator('#inspection-status:focus').count(),1);
    assert.doesNotMatch(await byId('inspection-status').textContent(),/stale/);
    assert.equal(await byId('search').inputValue(),'unrelated-filter');
  }
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Checked native face witnesses, camera, choices and accessibility at '+width+'px');
}
(async()=>{
  fs.mkdirSync('work/screens',{recursive:true});
  const browser=await chromium.launch({channel:'chrome'});
  try{for(const width of [320,390,768,1440])await check(browser,width);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
