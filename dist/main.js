import {FramePacer} from './pacing.js';
import {EffectsPipeline} from './effects-worker.js';
import {OrbitCamera} from './camera.js';
import {StudioScene} from './scene.js';
import {FluidRenderer} from './fluid.js';
import {WaterLighting} from './caustics.js';
import {Whitewater} from './whitewater.js';
import {FastFront} from './fast-front.js';
import {FilmResolve} from './film.js';
import {BreakerSpray} from './spray.js';
import {clearPhotographicEnvironment} from './environment-map.js';

const $=s=>document.querySelector(s);
const canvas=$('#water'), status=$('#status');
const camera=new OrbitCamera();
const pacing=new FramePacer(60);
const metrics=Object.fromEntries(['particles','rate','fps','stepMs','tailTime','gpuTime','renderMethod'].map(k=>[k,$('#'+k)]));
const state={tool:'orbit',preset:'surge',quality:'medium',lightMode:0,paused:false,speed:1};
const names={surge:'Wave tank',drop:'Plunge',cross:'Cross swell'};
const number=new Intl.NumberFormat();
let gl,effects,studio,water,lighting,spray,foam,film,fastVolume,worker,latest=null,previous=null;
let raf=0,failed=false,inFlight=false,frameReceived=0,segmentMs=32,lastTick=0,lastSent=0,solverTimer=0;
let telemetryStart=0,rendered=0,stepAverage=0,measuredTime=0;
let timer=null,gpuQuery=null,gpuActive=false,timerFrames=0,gpuMs=0;
let canFence=false;const submittedFences=[];
let idleFrames=0,probeDirty=false,probeDrag=false;
let probeGoal={active:false,x:-.7,y:.68,z:.05};
let canvasWidth=canvas.clientWidth,canvasHeight=canvas.clientHeight;
function invalidate(){idleFrames=10;}
if(typeof ResizeObserver!=='undefined'){
  new ResizeObserver(entries=>{
    const rect=entries[0].contentRect;
    canvasWidth=rect.width;canvasHeight=rect.height;invalidate();
  }).observe(canvas);
}
const pointers=new Map();
let tap=null,pinchSpan=0;

function inform(message) { status.hidden=false; status.textContent=message; }
function issue(message) {
  failed=true; inFlight=false; clearTimeout(solverTimer); cancelAnimationFrame(raf); worker?.terminate(); worker=null;effects?.dispose();effects=null;
  inform(message); console.error(message);
}
function select(name,value) {
  for(const item of document.querySelectorAll(`[data-${name}]`)) item.setAttribute('aria-pressed',String(item.dataset[name]===String(value)));
}
function setPaused(value) {
  state.paused=value; $('#pause').setAttribute('aria-pressed',String(value)); $('#pauseLabel').textContent=value?'Play':'Pause';
  invalidate();freshClock();clearTimeout(solverTimer);if(!value)scheduleSolver();
  if(value){metrics.fps.textContent='—';metrics.rate.textContent='0.00';metrics.tailTime.textContent='Paused';}
}
function resetSimulation() {
  clearTimeout(solverTimer);worker?.terminate(); previous=null; latest=null; inFlight=true; lastSent=0; frameReceived=0;
  freshClock();invalidate();metrics.rate.textContent='—';metrics.fps.textContent='—';metrics.tailTime.textContent='';
  stepAverage=0;studio?.invalidateDynamic?.();lighting?.reset?.();spray?.reset();foam?.reset();film?.reset();effects.reset();
  probeDirty=probeGoal.active;
  metrics.particles.textContent='—';metrics.stepMs.textContent='—';
  inform('Initializing water…');
  const fresh=new Worker(new URL('./solver-worker.js',import.meta.url));
  worker=fresh;
  fresh.onerror=e=>{ if(worker===fresh) issue('Water solver stopped. '+e.message); };
  fresh.onmessage=({data})=>{
    if(worker!==fresh)return;
    if(data.type==='error'){issue('Water solver stopped. '+(data.message||'Initialization failed.'));return;}
    if(data.type!=='frame')return;
    inFlight=false;
    if(!data.count || !(data.buffer instanceof ArrayBuffer) || data.buffer.byteLength<data.count*16){issue('The solver returned an incomplete particle frame.');return;}
    const t=performance.now();
    if(previous?.positions && previous.positions!==latest?.positions){const buffer=previous.positions.buffer;fresh.postMessage({type:'recycle',buffer},[buffer]);}
    previous=latest;
    latest={positions:new Float32Array(data.buffer,0,data.count*4),count:data.count,radius:data.radius,time:data.time,probe:data.probe||null};
    if(!previous || latest.count!==previous.count)previous=latest;
    if(frameReceived){ const nominal=Math.max(10,(latest.time-previous.time)*1000); segmentMs=Math.min(120,Math.max(nominal,Math.min(t-frameReceived,90))); }
    effects.submit(latest.positions,latest.count,latest.radius,latest.time,state.lightMode,data.prerollFrames);
    invalidate();
    frameReceived=t;
    if(data.stepMs>0)stepAverage=stepAverage?stepAverage*.83+data.stepMs*.17:data.stepMs;
    const countText=number.format(data.count);if(metrics.particles.textContent!==countText)metrics.particles.textContent=countText;
    scheduleSolver();
  };
  fresh.postMessage({type:'init',preset:state.preset,quality:state.quality});
}
function action(kind,x,z) {
  if(!worker || failed)return;
  if(state.paused)setPaused(false);
  const msg={type:'action',action:kind};
  if(Number.isFinite(x)&&Number.isFinite(z)){msg.x=x;msg.z=z;}
  worker.postMessage(msg);
}
function scheduleSolver() {
  clearTimeout(solverTimer);
  if(state.paused || document.hidden || inFlight || !latest || !worker || failed)return;
  const interval=1000/(state.quality==='low'?30:40);
  const now=performance.now();
  if(!lastSent)lastSent=now;
  const wait=lastSent+interval-now;
  if(wait>.7){solverTimer=setTimeout(scheduleSolver,wait);return;}
  // The timestep follows elapsed time even when the graphics device misses a frame.
  // Bound catch-up after a stall; the solver separately substeps to satisfy its CFL limit.
  const elapsed=Math.min(.075,Math.max(.004,(now-lastSent)*.001))*state.speed;
  lastSent=now;inFlight=true;
  if(probeDirty){worker.postMessage({type:'probe',...probeGoal});probeDirty=false;}
  worker.postMessage({type:'step',dt:elapsed});
}
function resolution(){
  const cw=Math.max(2,canvasWidth),ch=Math.max(2,canvasHeight);
  const caps={low:530000,medium:1050000,high:2250000};
  const pixelRatio=Math.min(devicePixelRatio||1,state.quality==='high'?2:1.5,Math.sqrt(caps[state.quality]/(cw*ch)))*pacing.renderScale;
  const w=Math.max(2,Math.round(cw*pixelRatio/2)*2),h=Math.max(2,Math.round(ch*pixelRatio/2)*2);
  if(canvas.width!==w || canvas.height!==h){ canvas.width=w;canvas.height=h; }
  return [w,h];
}
// Nonblocking GPU measurement. A completed query samples the actual GPU queue
// and lets pixel resolution respond independently of worker step time.
function maySubmit(){
  if(!canFence || submittedFences.length<2)return true;
  // Keep input and the two workers alive while an overloaded GPU drains.
  // A zero timeout polls completion without waiting on the UI thread.
  const fence=submittedFences[0],state=gl.clientWaitSync(fence,0,0);
  if(state===gl.TIMEOUT_EXPIRED)return false;
  gl.deleteSync(submittedFences.shift());
  if(state===gl.WAIT_FAILED){
    canFence=false;
    for(const f of submittedFences)gl.deleteSync(f);
    submittedFences.length=0;
  }
  return true;
}
function markSubmitted(){
  if(!canFence)return;
  const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
  if(fence)submittedFences.push(fence);
}
function beginGpuSample() {
  if(!timer)return;
  if(gpuQuery && gl.getQueryParameter(gpuQuery,gl.QUERY_RESULT_AVAILABLE)){
    const disjoint=gl.getParameter(timer.GPU_DISJOINT_EXT);
    const sample=gl.getQueryParameter(gpuQuery,gl.QUERY_RESULT)*1e-6;
    if(!disjoint && sample>0)gpuMs=gpuMs?gpuMs*.72+sample*.28:sample;
    gl.deleteQuery(gpuQuery);gpuQuery=null;
  }
  if(!gpuQuery && ++timerFrames%12===0){
    gpuQuery=gl.createQuery();if(!gpuQuery)return;
    gl.beginQuery(timer.TIME_ELAPSED_EXT,gpuQuery);gpuActive=true;
  }
}
function endGpuSample(){
  if(gpuActive){gl.endQuery(timer.TIME_ELAPSED_EXT);gpuActive=false;}
}
function draw(t) {
  if(failed || document.hidden)return;
  raf=requestAnimationFrame(draw);
  if(!latest || !pacing.due(t))return;
  try {
    if(!maySubmit())return;
    const effectsChanged=effects.apply(lighting,foam,spray);
    if(!effects.ready)return;
    if(effectsChanged)invalidate();
    if(state.paused && idleFrames===0 && !camera.moving)return;
    const elapsed=lastTick?Math.min(.16,(t-lastTick)*.001):1/60;lastTick=t;
    if(!state.paused)pacing.observe(t);
    {
      const [width,height]=resolution();
      beginGpuSample();
      const view=camera.update(width,height,elapsed);
      const blend=state.paused?1:Math.max(0,Math.min(1,(t-frameReceived)/Math.max(segmentMs,1)));
      const time=previous.time+(latest.time-previous.time)*blend;
      const a=previous.probe,b=latest.probe;
      let probe=b;
      if(a && b)probe={...b,x:a.x+(b.x-a.x)*blend,y:a.y+(b.y-a.y)*blend,z:a.z+(b.z-a.z)*blend};
      else if(!b && blend<1)probe=a;
      const params=film.begin({...view,stableView:view.view,stableInvView:view.invView,width,height,time,probe,
        lightMode:state.lightMode,quality:state.quality,causticTime:lighting.previousTime,causticTexture:lighting.texture,
        volumeTexture:lighting.volumeTexture,entrainmentTexture:foam.entrainmentTexture});
      const background=studio.render(params);
      const useVolume=state.quality==='low'||(state.quality==='medium'&&pacing.slowSurface);
      const fastFront=useVolume?fastVolume.render(params):null;
      const liquidDepth=water.render({...params,...background,fastFront,sceneViewWidth:width,sceneViewHeight:height,positions:latest.positions,previousPositions:previous.positions,count:latest.count,radius:latest.radius,blend:Math.max(0,blend)});
      foam.render({...params,...background,...liquidDepth});
      spray.render({...params,...background,...liquidDepth});
      film.present({...params,...background,...liquidDepth});
      endGpuSample();markSubmitted();
      if(!status.hidden)status.hidden=true;
      if(state.paused){if(camera.moving)invalidate();else idleFrames=Math.max(0,idleFrames-1);return;}
      rendered++;
      if(!telemetryStart){telemetryStart=t;measuredTime=time;rendered=0;}
      if(t-telemetryStart>900){
        const span=t-telemetryStart;
        metrics.fps.textContent=String(Math.round(rendered*1000/span));
        metrics.stepMs.textContent=stepAverage?stepAverage.toFixed(1):'—';
        if(gpuMs){metrics.gpuTime.hidden=false;metrics.gpuTime.textContent=gpuMs.toFixed(1)+' ms GPU';}
        metrics.rate.textContent=(Math.max(0,time-measuredTime)*1000/span).toFixed(2);measuredTime=time;
        const tail=pacing.report(t,state.quality,gpuMs,false);
        if(tail){metrics.tailTime.textContent=tail.p95.toFixed(1)+' ms p95';if(tail.changed)film.reset();}
        metrics.renderMethod.hidden=!(pacing.slowSurface&&state.quality==='medium');
        rendered=0;telemetryStart=t;
      }
    }
  }catch(e){issue('Rendering stopped. '+e.message);}
}
function freshClock(){lastTick=0;lastSent=0;telemetryStart=0;rendered=0;pacing.deadline=0;pacing.clearIntervals();}
function start(){
  failed=false;
  try{
    gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,stencil:false,powerPreference:'high-performance',preserveDrawingBuffer:false});
    if(!gl){issue('This water renderer requires WebGL 2. Open it in a browser with hardware acceleration enabled.');return;}
    submittedFences.length=0;canFence=typeof WebGL2RenderingContext!=='undefined' && gl instanceof WebGL2RenderingContext;
    timer=gl.getExtension('EXT_disjoint_timer_query_webgl2');gpuQuery=null;gpuActive=false;gpuMs=0;
    studio=new StudioScene(gl); water=new FluidRenderer(gl); lighting=new WaterLighting(gl);spray=new BreakerSpray(gl);foam=new Whitewater(gl);film=new FilmResolve(gl);fastVolume=new FastFront(gl,water.floatDepth);
    effects=new EffectsPipeline(new Worker(new URL('./effects-worker.js',import.meta.url),{type:'module'}),msg=>issue(msg));
    pacing.reset();pacing.renderScale=1;freshClock();resetSimulation();cancelAnimationFrame(raf);raf=requestAnimationFrame(draw);
  }catch(e){issue('Unable to start the renderer. '+e.message);}
}

for(const b of document.querySelectorAll('[data-camera]')) b.onclick=()=>{
  invalidate();camera.setShot(b.dataset.camera);select('camera',b.dataset.camera);film?.reset();
};
for(const b of document.querySelectorAll('[data-preset]')) b.onclick=()=>{
  if(failed)return;state.preset=b.dataset.preset;select('preset',state.preset);$('#sceneName').textContent=names[state.preset];
  setPaused(false);resetSimulation();
};
for(const b of document.querySelectorAll('[data-quality]')) b.onclick=()=>{
  if(failed || b.dataset.quality===state.quality)return;state.quality=b.dataset.quality;pacing.reset();pacing.renderScale=1;metrics.renderMethod.hidden=true;select('quality',state.quality);resetSimulation();
};
for(const b of document.querySelectorAll('[data-light]')) b.onclick=()=>{state.lightMode=Number(b.dataset.light);select('light',state.lightMode);document.body.dataset.light=state.lightMode;invalidate();film?.reset();if(latest)effects.submit(latest.positions,latest.count,latest.radius,latest.time,state.lightMode);};
for(const b of document.querySelectorAll('[data-action]')) b.onclick=()=>{action(b.dataset.action);b.animate?.([{transform:'scale(.94)'},{transform:'scale(1)'}],{duration:170});};
for(const b of document.querySelectorAll('[data-target]'))b.onclick=()=>{
  const target=Number(b.dataset.target);pacing.setTarget(target);freshClock();invalidate();select('target',target);
};
function requestProbe(changes){
  if(failed || !worker)return;
  Object.assign(probeGoal,changes);probeDirty=true;invalidate();
  if(state.paused)setPaused(false);
}
function probePoint(e){
  const r=canvas.getBoundingClientRect(),nx=2*(e.clientX-r.left)/r.width-1,ny=1-2*(e.clientY-r.top)/r.height;
  const p=camera.pickPlane(nx,ny,probeGoal.y);
  if(p && (probeDrag || Math.abs(p[0])<2.85 && Math.abs(p[2])<1.65))return p;
  // At waterline angles, a raised tool plane can pass behind the eye.
  return camera.hitWater(nx,ny,.79);
}
function moveProbe(p){
  requestProbe({active:true,x:Math.min(2.27,Math.max(-2.27,p[0])),z:Math.min(1.07,Math.max(-1.07,p[2]))});
}
function setTool(tool){
  state.tool=tool;select('tool',tool);
  const probe=tool==='probe';
  $('#probeControls').hidden=!probe;canvas.classList.toggle('probing',probe);
  $('#dragHint').textContent=probe?'Drag to move':'Drag to orbit';
  $('#tapHint').textContent=probe?'Adjust height to plunge':'Tap to disturb';
  canvas.setAttribute('aria-label',probe?'Displacer. Drag or use the arrow keys to move the sphere. Page Up and Page Down adjust its height.':'Water tank. Drag to orbit, pinch or scroll to zoom, tap to disturb.');
  if(probe)requestProbe({active:true});
}
function heightChanged(y){
  const h=Math.min(2.2,Math.max(.33,y));if(!Number.isFinite(h))return;
  $('#probeHeight').value=h.toFixed(2);$('#probeHeightValue').textContent=h.toFixed(2)+' m';
  requestProbe({active:true,y:h});
}
for(const b of document.querySelectorAll('[data-tool]'))b.onclick=()=>setTool(b.dataset.tool);
$('#probeHeight').oninput=e=>heightChanged(Number(e.target.value));
$('#liftProbe').onclick=()=>requestProbe({active:false});
$('#pause').onclick=()=>{if(!failed)setPaused(!state.paused);};
$('#speed').onclick=()=>{
  state.speed=state.speed === 1 ? .25 : 1;
  $('#speed').textContent=state.speed===1?'1×':'¼×';
  $('#speed').setAttribute('aria-pressed',String(state.speed<1));
};
$('#reset').onclick=()=>{if(failed){location.reload();return;}resetSimulation();};
function setFocus(v){document.body.classList.toggle('focus-mode',v);$('#focus').setAttribute('aria-pressed',String(v));}
$('#focus').onclick=()=>setFocus(!document.body.classList.contains('focus-mode'));
canvas.tabIndex=0;
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{
  if(e.button!==0 && e.pointerType==='mouse')return;
  canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,[e.clientX,e.clientY]);
  if(pointers.size===1){
    tap=[e.clientX,e.clientY];probeDrag=false;
    if(state.tool==='probe'){
      const p=probePoint(e);
      if(p&&Math.abs(p[0])<2.85&&Math.abs(p[2])<1.65){probeDrag=true;if(e.pointerType!=='touch')moveProbe(p);}
    }
  }else{probeDrag=false;tap=null; const [a,b]=Array.from(pointers.values());pinchSpan=Math.hypot(a[0]-b[0],a[1]-b[1]);}
});
canvas.addEventListener('pointermove',e=>{
  const old=pointers.get(e.pointerId);if(!old)return;
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
  if(pointers.size===2){const [a,b]=Array.from(pointers.values());const span=Math.hypot(a[0]-b[0],a[1]-b[1]);if(span>5 && pinchSpan>5)camera.scale(pinchSpan/span);pinchSpan=span;return;}
  if(tap && Math.hypot(e.clientX-tap[0],e.clientY-tap[1])>5)tap=null;
  if(state.tool==='probe'){
    if(probeDrag && (e.pointerType!=='touch' || !tap)){const p=probePoint(e);if(p)moveProbe(p);}
    return;
  }
  if(!tap){camera.orbit(e.clientX-old[0],e.clientY-old[1]);select('camera','custom');}
});
canvas.addEventListener('pointerup',e=>{
  if(state.tool==='probe' && probeDrag && tap && pointers.size===1 && e.pointerType==='touch'){const p=probePoint(e);if(p)moveProbe(p);}
  if(state.tool==='orbit' && tap && pointers.size===1){ const r=canvas.getBoundingClientRect();const hit=camera.hitWater((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);if(hit)action('stir',hit[0],hit[2]); }
  pointers.delete(e.pointerId);tap=null;probeDrag=false;
});
canvas.addEventListener('lostpointercapture',e=>{pointers.delete(e.pointerId);tap=null;probeDrag=false;});
canvas.addEventListener('wheel',e=>{e.preventDefault();camera.scale(Math.exp(Math.max(-280,Math.min(280,e.deltaY*(e.deltaMode===1?15:1)))*.00115));},{passive:false});
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'){setFocus(false);return;}
  if(e.target!==canvas && e.target!==document.body)return;
  const keys={ArrowLeft:[16,0],ArrowRight:[-16,0],ArrowUp:[0,12],ArrowDown:[0,-12]};
  if(state.tool==='probe' && keys[e.key]){
    e.preventDefault();const v={ArrowLeft:[-.12,0],ArrowRight:[.12,0],ArrowUp:[0,-.12],ArrowDown:[0,.12]}[e.key];
    moveProbe([probeGoal.x+v[0],probeGoal.y,probeGoal.z+v[1]]);
  }else if(keys[e.key]){e.preventDefault();camera.orbit(...keys[e.key]);}
  if(state.tool==='probe' && (e.key==='PageUp'||e.key==='PageDown')){
    e.preventDefault();heightChanged(probeGoal.y+(e.key==='PageUp'?.08:-.08));
  }
  if(e.key==='+'||e.key==='=')camera.scale(.9);
  if(e.key==='-')camera.scale(1/.9);
  if(e.code==='Space'){e.preventDefault();setPaused(!state.paused);}
  if(e.key==='Enter' && e.target===canvas)action('stir');
});
document.addEventListener('visibilitychange',()=>{cancelAnimationFrame(raf);clearTimeout(solverTimer);freshClock();if(!document.hidden&&!failed){scheduleSolver();raf=requestAnimationFrame(draw);}});
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();issue('Graphics context interrupted. Waiting for the graphics device…');});
canvas.addEventListener('webglcontextrestored',()=>{clearPhotographicEnvironment(gl);start();});
start();
