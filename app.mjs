// SPDX-License-Identifier: GPL-3.0-or-later
import {validatePlan,previewVertices,decisionDocument,meshFrame,projectMesh} from './geometry.mjs';
import {parseInspectionText,validateInspection,inspectionMatches,inspectionStatus,witnessPoints} from './inspection.mjs';
const $=s=>document.querySelector(s), sides=['base','left','right','result'];
const readOnly=new URLSearchParams(location.search).get('readonly')==='1';
const managedMessage='Decisions are managed in Blender. This inspection snapshot cannot be changed here.';
const colors={base:'#929aa5',left:'#ff8976',right:'#55d6e8',same:'#c7ced9',conflict:'#f9d464'};
let plan=null,choices={},filter='all',selected=null,yaw=-.58,pitch=.46,zoom=1,wire=false,visibleLimit=100,frame=null;
let visibleInspection=null,isolate=false,importGeneration=0,edits=new Map();
let inspection=null,selectedPair=0,geometryVariant='merged',choiceRevision=0;
const notice=message=>{const el=$('#notice');el.textContent=message;el.hidden=!message;};
function fmt(value){return Array.isArray(value)?'['+value.map(v=>Number(v.toPrecision(6))).join(', ')+']':String(Number(value.toPrecision(6)));}
function node(tag,text,className){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;}
function renderSnapshotIdentity(){
  if(!readOnly)return;
  $('#snapshot-plan').textContent=plan?.id||'Unavailable';
  $('#snapshot-inspection').textContent=inspection?.id||'Unavailable';
}
if(readOnly){
  document.body.classList.add('readonly');
  $('#snapshot-mode').hidden=false;
  for(const id of ['open-plan','open-inspection','export-decisions'])$('#'+id).disabled=true;
  for(const label of document.querySelectorAll('.open-files .file-button')){label.setAttribute('aria-disabled','true');label.title=managedMessage;}
  $('#intro-description').textContent='Inspect the saved geometry and decisions from Blender. Return to Blender to change choices or create another inspection.';
  $('#status').textContent='Loading inspection snapshot';
  $('#export-summary').textContent=managedMessage;
  $('#export-decisions').textContent='Decisions managed in Blender';
  $('#help-toggle').textContent='Blender workflow';
  $('#workflow').replaceChildren(node('h2','Continue in Blender'),node('p','Choose whole values in the Polyweft panel, then inspect again to open a new snapshot. Apply in Blender to save and reopen-verify a fresh scene. This saved browser snapshot does not update when choices change in Blender. Geometry, filters and view controls here only change the display.'));
}
function setPlan(p){
  validatePlan(p);plan=p;choices={};selected=null;visibleLimit=100;
  edits=new Map(plan.changes.filter(c=>c.domain==='vertex').map(c=>[Number(c.key.slice(7)),c]));
  inspection=null;isolate=false;selectedPair=0;geometryVariant='merged';choiceRevision=0;$('#inspection').hidden=true;
  frame=meshFrame(['base','left','right'].flatMap(s=>p.snapshots[s].vertices));
  $('#mesh-name').textContent=p.snapshots.base.name||'Prepared target';
  $('#mesh-count').textContent=`${p.snapshots.base.vertices.length.toLocaleString()} vertices · ${p.snapshots.base.faces.length.toLocaleString()} faces · one prepared target`;
  $('#identity').textContent='Plan '+p.id.slice(0,16)+(readOnly?' · fixed snapshot':' · local review');
  renderSnapshotIdentity();
  for(const side of ['base','left','right']){
    const source=p.sources?.[side];$('#hash-'+side).textContent=source?.sha256?.slice(0,12)||'captured snapshot';
    $('#hash-'+side).title=source?.sha256||'';
  }
  const select=$('#uv-layer');select.replaceChildren();
  for(const name of Object.keys(p.snapshots.base.uv_layers||{})) {const opt=node('option',name);opt.value=name;select.append(opt);}
  $('.uv-section').hidden=!select.options.length;
  const excluded=p.observed_exclusions||[];$('#exclusions').hidden=!excluded.length;
  $('#exclusion-list').replaceChildren(...excluded.slice(0,100).map(x=>node('li',typeof x==='string'?x:JSON.stringify(x))));
  notice(p.blockers.length?'Native apply blocked:\n'+p.blockers.map(b=>b.message||b.code||String(b)).join('\n'):'');
  refresh();
}
function refresh(focusChoice){
  if(!plan)return;
  const conflicts=plan.changes.filter(c=>c.kind==='conflict'),unresolved=conflicts.filter(c=>!choices[c.key]);
  $('#status').textContent=readOnly?(usableInspection()?'Fixed inspection snapshot':'Inspection snapshot unavailable'):plan.blockers.length?'Refused native plan':unresolved.length?`${unresolved.length} choices remaining`:'Decisions ready for native apply';
  $('#change-count').textContent=`${plan.changes.length.toLocaleString()} payload edits`;
  $('#conflict-count').textContent=`${conflicts.length} competing values · ${conflicts.length-unresolved.length} resolved`;
  $('#preview-label').textContent=unresolved.length?'Unresolved values show right':'All choices reflected';
  $('#export-decisions').disabled=readOnly||!!plan.blockers.length||!!unresolved.length;
  $('#export-summary').textContent=readOnly?managedMessage:plan.blockers.length?'Resolve structural blockers in Blender before merging.':unresolved.length?`Choose an entire value for each of ${unresolved.length} remaining conflicts.`:'Export choices, then let Blender save and verify a fresh scene.';
  renderSnapshotIdentity();renderChanges(focusChoice);renderInspection();drawAll();
}
function usableInspection(){return inspection&&plan&&inspectionMatches(inspection,plan,choices);}
function setInspection(r){
  validateInspection(r,plan);
  inspection=r;isolate=false;selectedPair=0;geometryVariant='merged';
  if(choiceRevision===0)choices={...r.decisions.choices};
  refresh();
}
function choose(key,side,restore=false){
  if(readOnly){notice(managedMessage);return;}
  choices[key]=side;
  choiceRevision++;
  selected=key;
  geometryVariant='merged';
  refresh(restore?undefined:key);
  if(restore)$('#inspection-status').focus();
}
function changedChoice(key){
  return `${key} · recorded ${inspection.decisions.choices[key]} → current ${choices[key]||'unresolved'}`;
}
function renderDifferences(usable){
  const panel=$('#choice-differences');
  panel.replaceChildren();
  panel.hidden=usable;
  if(usable)return;
  const recorded=inspection.decisions.choices;
  const keys=Object.keys(recorded).filter(key=>recorded[key]!==choices[key]);
  const count=keys.length+' changed '+(keys.length===1?'choice':'choices');
  $('#status').textContent=count+' · inspection stale';
  $('#inspection-status').textContent='Inspection stale. '+count+'. Restore the recorded choices or export and inspect again.';
  $('#export-summary').textContent='The inspection covers different choices. Run polyweft inspect again with your new export.';
  // Keep the differences accessible independently of search and edit filters.
  const list=node('ul');
  panel.append(list);
  function append(start){
    let first;
    for(const key of keys.slice(start,start+20)){
      const row=node('li');
      const restore=node('button','Restore '+recorded[key]);
      restore.setAttribute('aria-label','Restore '+recorded[key]+' for '+key);
      restore.disabled=readOnly;
      restore.onclick=()=>choose(key,recorded[key],true);
      first??=restore;
      row.append(node('span',changedChoice(key)),restore);
      list.append(row);
    }
    if(start>0)first?.focus();
    if(start+20<keys.length){
      const next=node('button','Show more differences');
      next.onclick=()=>{next.remove();append(start+20);};
      panel.append(next);
    }
  }
  append(0);
  if(keys.length)$('#pair-history-summary').textContent=changedChoice(keys[0])+(keys.length>1?' · '+(keys.length-1)+' more changes':'');
}
function renderInspection(){
  const section=$('#inspection');section.hidden=!inspection;
  document.body.classList.toggle('has-inspection',!!inspection);
  for(const side of sides)$('#pair-state-'+side).textContent='';
  $('#pair-history-summary').textContent='';
  visibleInspection=usableInspection()?inspection:null;
  $('#pair-tools').hidden=!visibleInspection?.findings.length;
  if(!inspection)return;
  const usable=!!visibleInspection;section.classList.toggle('stale',!usable);
  if (usable && !readOnly && (inspection.findings.length || !inspection.complete)) {
    $('#status').textContent=inspection.complete
      ? inspection.findings.length+' interfering face pairs'
      : 'Partial inspection · coverage incomplete';
    $('#export-summary').textContent='Choices are complete. Review the recorded interference and coverage before saving in Blender.';
  }
  if(usable)$('#preview-label').textContent=geometryVariant==='merged'?'Inspected configured merge':geometryVariant+' branch alone · geometry comparison';
  if(usable)$('#inspection-status').textContent=inspectionStatus(inspection);
  renderDifferences(usable);
  $('#inspection-runtime').textContent=`Blender ${inspection.runtime.version} · ${inspection.id.slice(0,12)}`;
  $('#inspection-counts').replaceChildren();
  for(const side of ['base','left','right','merged']){
    const s=inspection.summaries[side],card=node('article',undefined,'inspection-count');
    card.append(node('small',side==='base'?'ANCESTOR':side==='merged'?'COMBINED':side.toUpperCase()),node('strong',usable?String(s.crossings+s.coplanar_overlaps):'—'),node('span',usable?`${s.crossings} crossing · ${s.coplanar_overlaps} overlap · ${s.contacts} contact`:'Recorded result is stale'));
    $('#inspection-counts').append(card);
  }
  $('#inspection-coverage').textContent=usable?`${inspection.summary_scope}. ${inspection.complete?'Complete within the declared represented-surface model.':'Incomplete coverage; zero counts do not establish separation.'} ${Object.values(inspection.summaries).reduce((n,s)=>n+s.unknown_faces.length,0)} state faces remain unknown.`:'Recorded face witnesses are disabled until choices match again.';
  $('#inspection-work').textContent=JSON.stringify({reasons:inspection.incomplete_reasons,limits:inspection.limits,work:inspection.work},null,2);
  const select=$('#inspection-pair'),previous=selectedPair;select.replaceChildren();
  inspection.findings.slice(0,1000).forEach((f,i)=>{const o=node('option',`Faces ${f.faces[0]} ↔ ${f.faces[1]} · ${f.classification}`);o.value=String(i);select.append(o);});
  selectedPair=Math.min(previous,Math.max(0,select.options.length-1));select.value=String(selectedPair);select.disabled=!usable||!inspection.findings.length;
  for(const b of document.querySelectorAll('[data-geometry]')){b.disabled=!usable;b.setAttribute('aria-pressed',String(b.dataset.geometry===geometryVariant));}
  const detail=$('#inspection-detail');detail.replaceChildren();
  if(!usable)return;
  if(!inspection.findings.length){detail.append(node('p','No retained interfering face pairs. Read the coverage limits before treating this as a negative result.'));return;}
  const f=inspection.findings[selectedPair];
  $('#pair-before').disabled=selectedPair===0;
  $('#pair-after').disabled=selectedPair===select.options.length-1;
  $('#isolate').setAttribute('aria-pressed',String(isolate));
  $('#isolate').textContent=isolate?'Show whole mesh':'Isolate pair';
  $('#pair-number').textContent=(selectedPair+1)+' / '+select.options.length;
  $('#pair-history-summary').textContent=`Pair ${selectedPair+1} · faces ${f.faces[0]} (yellow) / ${f.faces[1]} (violet) · ancestor ${f.history.base.kind} · left ${f.history.left.kind} · right ${f.history.right.kind} · combined ${f.history.merged.kind}. White marks show the recorded intersection.`;
  for(const side of sides){const kind=f.history[side==='result'?geometryVariant:side].kind;$('#pair-state-'+side).textContent=kind;$('#pair-state-'+side).dataset.kind=kind;}
  detail.append(node('h3',`Same faces, four states: ${f.faces.join(' ↔ ')}`));
  const history=node('div',undefined,'pair-history');
  for(const side of ['base','left','right','merged']){const p=node('p');p.append(node('b',side==='merged'?'Combined':side),node('span',f.history[side].kind));history.append(p);}detail.append(history);
  const points=f.history.merged.witnesses.find(w=>w.kind===f.history.merged.kind)?.points||[];
  if(points.length){detail.append(node('p','Exact coordinates of one native triangle witness:'));const pre=node('pre',points.map(p=>'('+p.join(', ')+')').join('\n'));detail.append(pre);}
  detail.append(node('h4','Accepted edits on these faces'));
  const list=node('ul');list.tabIndex=0;
  for(const edit of f.provenance.slice(0,30)){list.append(node('li',`${edit.key} · ${edit.selected}${edit.explicit_choice?' (explicit choice)':''} · ${fmt(edit.base)} → ${fmt(edit.value)} · source ${edit.source_sha256.slice(0,12)}`));}
  if(f.provenance.length>30)list.append(node('li',`${f.provenance.length-30} more edits retained in inspection.json.`));detail.append(list);
  detail.append(node('p','These are contributing accepted edits, not a minimal causal set. Left/right alone compares complete branch geometry for this same face pair.'));
}
function renderChanges(focusChoice){
  let chosen;
  const query=$('#search').value.toLocaleLowerCase();
  const matches=plan.changes.filter(c=>(filter==='all'||c.kind===filter||c.domain===filter)&&`${c.key} ${c.label||''}`.toLocaleLowerCase().includes(query));
  const list=$('#changes');list.replaceChildren();
  for(const c of matches.slice(0,visibleLimit)){
    const article=node('article',undefined,'change'),heading=node('div',undefined,'change-heading');
    const label=node('button',c.label||c.key);label.className='locate-edit';label.title='Locate this edit in the geometry preview';
    label.onclick=()=>{selected=c.key;if(isolate){isolate=false;renderInspection();}drawAll();};
    const changed=c.kind==='conflict' && inspection && inspection.decisions.choices[c.key]!==choices[c.key];
    const badge=node('span',changed?'CHANGED':c.kind==='same'?'SAME EDIT':c.kind==='conflict'?(choices[c.key]?'RESOLVED':'CHOOSE'):c.kind.toUpperCase(),`badge ${c.kind}`);
    heading.append(label,badge);article.append(heading);
    if(changed)article.append(node('p',changedChoice(c.key),'changed-choice'));
    const values=node('dl',undefined,'change-values');
    for(const side of ['base','left','right']){const dt=node('dt',side.toUpperCase(),side);const dd=node('dd',fmt(c[side]),side);values.append(dt,dd);}
    article.append(values);
    if(c.kind==='conflict'){
      const buttons=node('div',undefined,'choices');buttons.setAttribute('role','group');buttons.setAttribute('aria-label','Resolve '+(c.label||c.key));
      for(const side of ['base','left','right']) {
        const button=node('button',side==='base'?'Ancestor':side==='left'?'Keep left':'Keep right');
        button.setAttribute('aria-pressed',String(choices[c.key]===side));
        button.disabled=readOnly;
        if(readOnly)button.title=managedMessage;
        if(focusChoice===c.key && choices[c.key]===side)chosen=button;
        button.onclick=()=>choose(c.key,side);
        buttons.append(button);
      }
      article.append(buttons);
    }
    list.append(article);
  }
  chosen?.focus();
  if(!matches.length)list.append(node('p','No changes match this view.','empty'));
  if(matches.length>visibleLimit){const more=node('button',`Show next ${Math.min(100,matches.length-visibleLimit)} of ${matches.length.toLocaleString()}`);more.className='more-edits';more.onclick=()=>{visibleLimit+=100;renderChanges();};list.append(more);}
}
function setupCanvas(canvas){
  const rect=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
  const width=Math.max(1,rect.width),height=Math.max(1,rect.height);
  if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);}
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);return {ctx,width,height};
}
function drawMesh(side,finding,view){
  if(!$('#mesh-'+side).getBoundingClientRect().width)return;
  const canvas=$('#mesh-'+side),{ctx,width,height}=setupCanvas(canvas);
  ctx.strokeStyle='#30353e';ctx.lineWidth=.5;
  for(let x=20;x<width;x+=28){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke();}
  for(let y=20;y<height;y+=28){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}
  if(!plan){ctx.fillStyle='#a4acb8';ctx.font='11px ui-monospace,monospace';ctx.textAlign='center';ctx.fillText('NATIVE MESH SNAPSHOT',width/2,height/2);return;}
  const source=side==='result'?geometryVariant:side;
  const native=visibleInspection?.geometry[source];
  const snapshot=side==='result'?plan.snapshots.right:plan.snapshots[side];
  const vertices=native?native.vertices:side==='result'?previewVertices(plan,choices):snapshot.vertices;
  const projected=projectMesh(vertices,native?.faces||snapshot.faces,yaw,pitch,zoom,width,height,view,native?.triangles||null);
  for(const tri of projected.triangles){
    if(isolate && finding && !finding.faces.includes(tri.face))continue;
    const [a,b,c]=tri.points;const area=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
    const shade=area>0?44:30;
    let editColor=null;
    if(side!=='base')for(const id of tri.ids){const e=edits.get(id);if(!e)continue;const visible=side==='result'||e.kind==='same'||e.kind==='conflict'||e.kind===side;if(visible){editColor=colors[e.kind];if(e.kind==='conflict')break;}}
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.lineTo(c.x,c.y);ctx.closePath();
    const witnessIndex=finding?.faces.indexOf(tri.face)??-1;
    const faceColor=witnessIndex===0?'#ffe36d':witnessIndex===1?'#ad9dff':null;
    ctx.fillStyle=faceColor||editColor||`hsl(220 6% ${shade}%)`;ctx.globalAlpha=faceColor?(isolate?.73:.95):editColor?.86:1;ctx.fill();ctx.globalAlpha=1;
    ctx.strokeStyle=wire?'#101216cc':editColor?'#17191d88':'#b0b9c438';ctx.lineWidth=wire?.6:.35;ctx.stroke();
  }
  if(projected.omittedFaces){ctx.fillStyle='#f9d464';ctx.font='10px ui-monospace,monospace';ctx.textAlign='left';ctx.fillText(`${projected.omittedFaces} degenerate/complex faces omitted; inspect in Blender`,12,height-12);}
  if(native){ctx.fillStyle='#c7ced9';ctx.font='10px ui-monospace,monospace';ctx.textAlign='left';ctx.fillText(`Native triangles${side==='result'&&geometryVariant!=='merged'?' · '+geometryVariant+' branch alone':''}`,12,height-12);}
  if(selected?.startsWith('vertex:')){
    const v=projected.points.find(v=>v.id===Number(selected.slice(7)));
    if(v){ctx.beginPath();ctx.arc(v.x,v.y,6,0,2*Math.PI);ctx.strokeStyle='#ffe36d';ctx.lineWidth=2;ctx.stroke();ctx.fillStyle='#ffe36d';ctx.font='10px ui-monospace,monospace';ctx.fillText(selected,v.x+10,v.y-10);}
  }
  if(finding)paintWitness(ctx,finding.history[source],projected.project);
}
function drawUV(){
  const {ctx,width,height}=setupCanvas($('#uv-view'));const name=$('#uv-layer').value;
  if(!plan||!name){ctx.fillStyle='#b1bac6';ctx.font='11px ui-monospace,monospace';ctx.fillText('No UV layer captured.',16,30);return;}
  const layers=['base','left','right'].map(side=>plan.snapshots[side].uv_layers?.[name]||[]),all=layers.flat();
  let minU=0,maxU=1,minV=0,maxV=1;for(const c of all){minU=Math.min(minU,c.uv[0]);maxU=Math.max(maxU,c.uv[0]);minV=Math.min(minV,c.uv[1]);maxV=Math.max(maxV,c.uv[1]);}
  const scale=Math.min((width-40)/(maxU-minU||1),(height-30)/(maxV-minV||1));
  const x=u=>width/2+(u-(maxU+minU)/2)*scale,y=v=>height/2-(v-(maxV+minV)/2)*scale;
  ctx.strokeStyle='#46505f';ctx.strokeRect(x(0),y(1),scale,scale);
  layers.forEach((layer,i)=>{
    const side=['base','left','right'][i];ctx.strokeStyle=colors[side];ctx.lineWidth=i===0?.6:1;ctx.globalAlpha=i===0?.45:.7;
    let offset=0;
    for(const face of plan.snapshots[side].faces){
      const corners=layer.slice(offset,offset+face.length);offset+=face.length;if(corners.length!==face.length)break;
      ctx.beginPath();corners.forEach((c,j)=>j?ctx.lineTo(x(c.uv[0]),y(c.uv[1])):ctx.moveTo(x(c.uv[0]),y(c.uv[1])));ctx.closePath();ctx.stroke();
    }
    ctx.globalAlpha=1;
    if(selected?.startsWith('uv:'+encodeURIComponent(name)+':')){const id=Number(selected.split(':').at(-1)),c=layer.find(c=>c.id===id);if(c){ctx.fillStyle=colors[side];ctx.beginPath();ctx.arc(x(c.uv[0]),y(c.uv[1]),4,0,2*Math.PI);ctx.fill();}}
  });
}
function paintWitness(ctx,history,project) {
  const points=witnessPoints(history).map(project);
  if(!points.length || points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))return;
  // Report points are sorted lexicographically. A transverse intersection
  // is a segment. Coplanar polygon vertices do not have cyclic ordering.
  for(const [color,width,radius] of [['#14161a',6,5],['#fff',2.5,2.6]]) {
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=width;
    if (points.length>1 && history.kind!=='coplanar-overlap') {
      ctx.beginPath();ctx.moveTo(points[0].x,points[0].y);
      ctx.lineTo(points.at(-1).x,points.at(-1).y);ctx.stroke();
    }
    for(const p of points) {
      ctx.beginPath();ctx.arc(p.x,p.y,radius,0,Math.PI*2);ctx.fill();
    }
  }
}
function drawAll(){
  const finding=visibleInspection?.findings[selectedPair];
  let view=frame;
  if(finding && isolate) {
    const ids=new Set(finding.faces.flatMap(i=>visibleInspection.geometry.base.faces[i]));
    const points=Object.values(visibleInspection.geometry).flatMap(g=>g.vertices.filter(v=>ids.has(v.id)));
    view=meshFrame(points);
  }
  for(const side of sides)drawMesh(side,finding,view);
  drawUV();
}
function choosePair(index){
  if(!visibleInspection?.findings[index])return;
  selectedPair=index;selected=null;
  renderInspection();drawAll();
}
$('#inspection-pair').onchange=e=>choosePair(Number(e.target.value));
$('#pair-before').onclick=()=>choosePair(selectedPair-1);
$('#pair-after').onclick=()=>choosePair(selectedPair+1);
$('#isolate').onclick=()=>{
  if(!visibleInspection?.findings[selectedPair])return;
  isolate=!isolate;selected=null;
  renderInspection();drawAll();
};
function importFile(id,parse,apply){
  $('#'+id).onchange=async event=>{
    const input=event.target,file=input.files[0];
    input.value='';
    if(readOnly){notice(managedMessage);return;}
    if(!file)return;
    const ticket=++importGeneration, revision=choiceRevision;
    try{
      if(id==='open-inspection' && !plan)throw Error('Load the matching plan first.');
      if(file.size>32*1024*1024)throw Error('The studio accepts files up to 32 MiB.');
      const candidate=await parse(await file.text());
      if(ticket!==importGeneration)return;
      if(revision!==choiceRevision){
        notice('Choices changed during the import. Open the file again to replace this review.');
        return;
      }
      apply(candidate);
      if(!plan.blockers.length)notice('');
    }catch(error){
      if(ticket===importGeneration)notice(error.message);
    }
  };
}
importFile('open-plan',JSON.parse,setPlan);
importFile('open-inspection',parseInspectionText,setInspection);
function selectView(side){
  if(!sides.includes(side))return;
  for(const card of document.querySelectorAll('.mesh-card'))card.classList.toggle('selected-view',card.dataset.state===side);
  for(const b of document.querySelectorAll('[data-view]'))b.setAttribute('aria-pressed',String(b.dataset.view===side));
  drawAll();
}
for(const b of document.querySelectorAll('[data-view]'))b.onclick=()=>{
  if(b.dataset.view==='result'){geometryVariant='merged';renderInspection();}
  selectView(b.dataset.view);
};
for(const b of document.querySelectorAll('[data-geometry]'))b.onclick=()=>{geometryVariant=b.dataset.geometry;renderInspection();selectView('result');};
$('#help-toggle').onclick=()=>{const hidden=!$('#workflow').hidden;$('#workflow').hidden=hidden;$('#help-toggle').setAttribute('aria-expanded',String(!hidden));};
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=()=>{filter=b.dataset.filter;visibleLimit=100;for(const x of document.querySelectorAll('[data-filter]'))x.setAttribute('aria-pressed',String(x===b));if(plan)renderChanges();};
$('#search').oninput=()=>{visibleLimit=100;if(plan)renderChanges();};
$('#rotate-left').onclick=()=>{yaw-=.2;drawAll();};$('#rotate-right').onclick=()=>{yaw+=.2;drawAll();};
$('#reset-view').onclick=()=>{yaw=-.58;pitch=.46;zoom=1;$('#zoom').value=1;drawAll();};
$('#wireframe').onchange=e=>{wire=e.target.checked;drawAll();};$('#zoom').oninput=e=>{zoom=Number(e.target.value);drawAll();};$('#uv-layer').onchange=drawUV;
for(const side of sides){const canvas=$('#mesh-'+side);let drag=null;
  canvas.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();
    if(e.key==='ArrowLeft')yaw-=.2;
    if(e.key==='ArrowRight')yaw+=.2;
    if(e.key==='ArrowUp')pitch=Math.max(-1.4,pitch-.2);
    if(e.key==='ArrowDown')pitch=Math.min(1.4,pitch+.2);
    drawAll();
  };
  canvas.onpointerdown=e=>{drag=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId);};canvas.onpointermove=e=>{if(!drag)return;yaw+=(e.clientX-drag[0])*.008;pitch=Math.max(-1.4,Math.min(1.4,pitch+(e.clientY-drag[1])*.008));drag=[e.clientX,e.clientY];drawAll();};canvas.onpointerup=()=>{drag=null;};canvas.onpointercancel=()=>{drag=null;};}
$('#export-decisions').onclick=()=>{
  if(readOnly){notice(managedMessage);return;}
  try{const data=decisionDocument(plan,choices),blob=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download='decisions.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('Decisions exported. No Blender file has been written. Run the native apply command to save and verify the result.');}catch(error){notice(error.message);}
};
new ResizeObserver(()=>drawAll()).observe($('#workspace'));
async function loadInitial(){
  const ticket=importGeneration;
  for (const [name,parse,apply] of [['plan',JSON.parse,setPlan],['inspection',parseInspectionText,setInspection]]) {
    try{
      const response=await fetch('./'+name+'.json',{cache:'no-store'});
      if(ticket!==importGeneration)return;
      if(!response.ok){
        if(readOnly || response.status!==404)notice(readOnly
          ? 'Inspection snapshot unavailable. Return to Blender and inspect again.'
          : 'Could not load '+name+'.json. Open a local review to try again.');
        return;
      }
      const text=await response.text();
      if(text.length>32*1024*1024)throw Error('The studio accepts files up to 32 MiB.');
      const candidate=await parse(text);
      if(ticket!==importGeneration)return;
      apply(candidate);
    }catch(error){
      if(ticket===importGeneration)notice('Could not open '+name+'.json. '+error.message);
      return;
    }
  }
}
await loadInitial();
if(readOnly&&!usableInspection()){
  $('#status').textContent='Inspection snapshot unavailable';
  $('#preview-label').textContent='Uninspected preview only';
  if(!$('#notice').textContent)notice('Inspection snapshot unavailable. Return to Blender and inspect again.');
}
renderSnapshotIdentity();
drawAll();
