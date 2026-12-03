'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { FlipTank } = require('../dist/solver-worker.js');
const path = require('node:path');

function divergenceRms(solver) {
  const [u, v, w] = solver.grid;
  let sum = 0;
  for (let i=0; i<solver.activeCount; i++) {
    const a = solver.active[i];
    const div = (u[a+1]-u[a])*solver.ix + (v[a+solver.sx]-v[a])*solver.iy +
       (w[a+solver.sz]-w[a])*solver.iz;
    sum += div*div;
  }
  return Math.sqrt(sum/solver.activeCount);
}

function checkProjection(quality) {
  const tank=new FlipTank('surge',quality),dt=1/60;
  const sums=arrays=>arrays.map(a=>a.reduce((sum,v)=>sum+v,0));
  for(let i=0;i<3;i++)tank.transfer(i,false);
  const mass=sums(tank.mass),markerMomentum=sums(tank.velocity);
  for(let axis=0;axis<3;axis++){
    let gridMomentum=0,absoluteMomentum=0;
    for(let i=0;i<tank.cells;i++)gridMomentum+=tank.mass[axis][i]*tank.grid[axis][i];
    for(const value of tank.velocity[axis])absoluteMomentum+=Math.abs(value);
    assert(Math.abs(mass[axis]/tank.count-1)<3e-6,'P2G mass partition');
    assert(Math.abs(gridMomentum-markerMomentum[axis])<Math.max(1,absoluteMomentum)*3e-6,'P2G momentum transfer');
  }
  const [u,v,w]=tank.grid;
  const divergence=a=>(u[a+1]-u[a])*tank.ix+(v[a+tank.sx]-v[a])*tank.iy+(w[a+tank.sz]-w[a])*tank.iz;
  for(let i=0;i<v.length;i++)if(tank.mass[1][i]>1e-8)v[i]-=9.81*dt;
  tank.applyBoundary();
  const before=divergenceRms(tank);
  const original=new Float64Array(tank.activeCount);
  for(let i=0;i<original.length;i++)original[i]=divergence(tank.active[i]);
  for(let a=0;a<3;a++)tank.transfer(a,false);
  tank.project(dt);
  const after=divergenceRms(tank);
  let residualSq=0;
  for(let i=0;i<original.length;i++){
    const a=tank.active[i],target=tank.rhs[a]+original[i];
    residualSq+=(divergence(a)-target)**2;
  }
  const residual=Math.sqrt(residualSq/original.length);
  assert(residual<before*.095,'pressure constraint residual');
  return {before:+before.toFixed(4),after:+after.toFixed(4),densityTargetResidual:+residual.toFixed(4)};
}

function inspect(solver, initialCount) {
  assert.equal(solver.count, initialCount);
  let minY = Infinity, maxY=0;
  const p=solver.position;
  for(let i=0; i<p.length; i+=4) {
    assert(p[i]>=-2.6 && p[i]<=2.6);
    assert(p[i+1]>=0 && p[i+1]<=2.8);
    assert(p[i+2]>=-1.4 && p[i+2]<=1.4);
    assert(p[i+3]>=0 && p[i+3]<=1);
    minY=Math.min(minY,p[i+1]);
    maxY=Math.max(maxY,p[i+1]);
  }
  assert(Number.isFinite(solver.maxSpeed));
  return {minY,maxY};
}

function checkDynamics() {
  for(const preset of ['surge','cross','drop']) {
    const tank=new FlipTank(preset,'low'), initial=tank.count;
    const first=inspect(tank,initial);
    const copy=new FlipTank(preset,'low');
    assert.deepEqual(tank.position,copy.position);
    const sampleHeights=[];
    for(let i=1; i<=210; i++) {
      if(i===95) tank.action('wave',0,0);
      if(i===120) tank.action('drop',.74,-.38);
      if(i===145) tank.action('stir',-.33,.17);
      tank.step(1/30);
      if(i<=8) {copy.step(1/30);assert.deepEqual(tank.position,copy.position);}
      if(i%15===0) sampleHeights.push(inspect(tank,initial).maxY);
    }
    assert(Math.max(...sampleHeights)-Math.min(...sampleHeights)>.35);
    assert(Math.abs(tank.time-7)<1e-9);
    const prevTime=tank.time;
    tank.step(8);
    assert(tank.time-prevTime<=.0850000001);
    tank.step(-2);
    assert.equal(tank.lastSubsteps,0);
    console.log(preset, {initial, initialTopMetres:+first.maxY.toFixed(3), peakSampledTopMetres:+Math.max(...sampleHeights).toFixed(3), realSecondsSimulated:7});
  }
}

// Independent control-volume estimate. CIC deposits each marker's rest volume
// into a 3-D voxel grid, followed by a compact filter and a half-density surface.
// A vertical gap measures space under a sheet, including sideways-open cavities.
function shapeMetrics(tank) {
  const nx=49,ny=27,nz=27,slice=nx*ny;
  const dx=5.2/nx,dy=2.8/ny,dz=2.8/nz,voxel=dx*dy*dz;
  const volumePerMarker=tank.hx*tank.hy*tank.hz/tank.restNumber;
  const rho=new Float32Array(nx*ny*nz),smooth=new Float32Array(rho.length),p=tank.position;
  const bound=(n,cap)=>Math.min(cap-1,Math.max(0,n));
  for(let b=0;b<p.length;b+=4){
    const x=(p[b]+2.6)/dx-.5,y=p[b+1]/dy-.5,z=(p[b+2]+1.4)/dz-.5;
    const ix=Math.floor(x),iy=Math.floor(y),iz=Math.floor(z),fx=x-ix,fy=y-iy,fz=z-iz;
    for(let k=0;k<2;k++)for(let j=0;j<2;j++)for(let i=0;i<2;i++){
      const a=bound(ix+i,nx)+nx*bound(iy+j,ny)+slice*bound(iz+k,nz);
      rho[a]+=(i?fx:1-fx)*(j?fy:1-fy)*(k?fz:1-fz)*volumePerMarker/voxel;
    }
  }
  let volume=0,gapVolume=0,foldedColumns=0;
  for(let k=0;k<nz;k++)for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const a=i+j*nx+k*slice;
    const r=.4*rho[a]+.1*(rho[i?a-1:a]+rho[i+1<nx?a+1:a]+rho[j?a-nx:a]+rho[j+1<ny?a+nx:a]+rho[k?a-slice:a]+rho[k+1<nz?a+slice:a]);
    smooth[a]=r;
    const q=Math.min(1,Math.max(0,(r-.35)/.30));
    volume+=q*q*(3-2*q)*voxel;
  }
  for(let k=1;k<nz-1;k++)for(let i=0;i<nx;i++){
    let seenLiquid=false,gap=0,greatest=0;
    for(let j=0;j<ny;j++){
      if(smooth[i+j*nx+k*slice]>.47){
        if(seenLiquid)greatest=Math.max(greatest,gap);
        gap=0;seenLiquid=true;
      } else if(seenLiquid)gap++;
    }
    if(greatest>=2){foldedColumns++;gapVolume+=greatest*voxel;}
  }
  return {volume,foldedColumns,gapVolume,markerVolume:volumePerMarker*tank.count};
}

function checkBreaker() {
  const source=shapeMetrics(new FlipTank('surge','medium',false));
  const tank=new FlipTank('surge','medium'),opening=shapeMetrics(tank),samples=[opening];
  assert.equal(source.foldedColumns,0);
  assert(opening.foldedColumns>60 && opening.gapVolume>.3);
  for(let i=1;i<=180;i++){tank.step(1/30);if(i%15===0)samples.push(shapeMetrics(tank));}
  assert(samples[1].gapVolume<opening.gapVolume*.35,'overturning sheet impacts the pool');
  const minVolume=Math.min(...samples.map(x=>x.volume)),maxVolume=Math.max(...samples.map(x=>x.volume));
  assert(minVolume>source.markerVolume*.91 && maxVolume<source.markerVolume*1.09,'six-second coarse free-surface volume range');
  assert(samples.every(x=>x.markerVolume===source.markerVolume),'constant transported marker volume');
  console.log('breaker',{preroll:tank.prerollSeconds,rawFoldedColumns:source.foldedColumns,
    evolvedFoldedColumns:opening.foldedColumns,underSheetCubicMetres:+opening.gapVolume.toFixed(3),
    afterImpactCubicMetres:+samples[1].gapVolume.toFixed(3),markerCubicMetres:+source.markerVolume.toFixed(3),
    sixSecondSurfaceVolumeRange:[+minVolume.toFixed(3),+maxVolume.toFixed(3)]});
}

function checkTransferAgreement() {
  const wasm=new FlipTank('cross','medium'),js=new FlipTank('cross','medium');
  if(!wasm.kernels)return;
  js.kernels=null;
  for(let t=0;t<12;t++){wasm.step(1/90);js.step(1/90);}
  let squared=0;
  for(let i=0;i<js.position.length;i+=4)for(let k=0;k<3;k++)squared+=(wasm.position[i+k]-js.position[i+k])**2;
  const rms=Math.sqrt(squared/(wasm.count*3));
  assert(rms<.0002,'WebAssembly / JS position agreement over twelve substeps');
  console.log('WebAssembly and JS transfer RMS metres',rms);
}

// Optional: provide the previous solver-worker.js (CommonJS copy). Both engines
// receive bit-identical Cross swell states, substep rules stay native to each,
// and measurements alternate engine order to reduce warmup and scheduling bias.
function matchedBench(previousFile) {
  const Previous=require(path.resolve(previousFile)).FlipTank;
  for(const quality of ['medium','high']){
    const engines=[new Previous('cross',quality),new FlipTank('cross',quality)];
    assert.deepEqual(engines[0].position,engines[1].position);
    const times=[[],[]],cpu=[[],[]],substeps=[0,0];
    for(let i=0;i<135;i++)for(let order=0;order<2;order++){
      const j=(order+i)&1,t=performance.now(),c=process.cpuUsage();
      engines[j].step(1/30);
      const wall=performance.now()-t,use=process.cpuUsage(c);
      if(i>=30){times[j].push(wall);cpu[j].push((use.user+use.system)/1000);substeps[j]+=engines[j].lastSubsteps;}
    }
    const distribution=a=>{a.sort((x,y)=>x-y);return [a[52],a[99]].map(x=>+x.toFixed(2));};
    console.log('matched',quality,{particles:engines[0].count,previousWallMs:distribution(times[0]),
      updatedWallMs:distribution(times[1]),previousCpuMs:distribution(cpu[0]),updatedCpuMs:distribution(cpu[1]),substeps});
  }
}

function bench() {
  for(const quality of ['low','medium','high']) {
    const tank=new FlipTank('surge',quality), times = [];
    for(let i=0; i<120; i++) {
      const start=performance.now();
      tank.step(1/30);
      if(i>=20)times.push(performance.now()-start);
    }
    const mean=times.reduce((a,b)=>a+b,0)/times.length;
    times.sort((a,b)=>a-b);
    console.log(quality, {particles:tank.count, pressureDivRmsBeforeAfter:checkProjection(quality), meanSolverMs:+mean.toFixed(2), medianSolverMs:+times[50].toFixed(2), p95SolverMs:+times[94].toFixed(2)});
  }
}

function checkWorker() {
  const frames=[];
  const context=vm.createContext({
    self: {postMessage(object,transfer){frames.push(structuredClone(object,{transfer}));}},
    ArrayBuffer, Float32Array, Uint8Array, Int32Array, performance, atob, WebAssembly
  });
  vm.runInContext(fs.readFileSync(require.resolve('../dist/solver-worker.js'),'utf8'),context);
  const send=data=>context.self.onmessage({data});
  send({type:'init',preset:'surge',quality:'low'});
  const f=frames.shift();
  assert.equal(f.count*16,f.buffer.byteLength);
  assert.deepEqual(Array.from(f.prerollFrames,h=>h.time),[-13/60,-9/60,-5/60]);
  for(const h of f.prerollFrames)assert.equal(h.buffer.byteLength,f.buffer.byteLength);
  send({type:'recycle',buffer:f.buffer});
  send({type:'action',action:'wave',x:1,z:0});
  send({type:'step',dt:1/60});
  const f2=frames.shift();assert.equal(f2.prerollFrames,undefined);
  assert.equal(f2.count,f.count); assert(f2.time>0 && f2.stepMs>0);
  assert.equal(f.buffer.byteLength,0);
  send({type:'reset',preset:'drop',quality:'medium'});
  const f3=frames.shift();
  assert.equal(f3.time,0); assert.equal(f3.quality,'medium');assert.equal(f3.preset,'drop');
  assert.equal(f3.count*16,f3.buffer.byteLength);
}

checkWorker();
checkTransferAgreement();
checkDynamics();
checkBreaker();
bench();
if(process.argv[2])matchedBench(process.argv[2]);
