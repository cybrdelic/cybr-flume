'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {performance}=require('node:perf_hooks');
const {FlipTank}=require('../dist/solver-worker.js');
const radius=.32;

function checkProtocol() {
  const responses=[];
  const context=vm.createContext({self:{postMessage(data,transfer){responses.push(structuredClone(data,{transfer}));}},
    ArrayBuffer,Float32Array,Uint8Array,Int32Array,performance,atob,WebAssembly});
  vm.runInContext(fs.readFileSync(require.resolve('../dist/solver-worker.js'),'utf8'),context);
  const send=data=>context.self.onmessage({data});
  send({type:'init',quality:'low',preset:'drop'});
  assert.equal(responses.pop().probe,null);
  send({type:'probe',active:true,x:-.9,y:.53,z:.12});
  send({type:'step',dt:1/30});const active=responses.pop();
  assert.equal(active.probe.active,true);assert.equal(active.probe.radius,radius);
  assert.equal(active.buffer.byteLength,active.count*16);
  send({type:'probe',active:false});send({type:'step',dt:1/30});
  assert.equal(responses.pop().probe.active,false);
  send({type:'reset',preset:'drop',quality:'low'});assert.equal(responses.pop().probe,null);
}

function wetColumnHeight(s,x,z) {
  const p=s.position;let sum=0;
  const cells=new Float32Array(32*18);
  for(let b=0;b<p.length;b+=4) {
    const i=Math.min(31,Math.max(0,Math.floor((p[b]+2.6)*32/5.2)));
    const k=Math.min(17,Math.max(0,Math.floor((p[b+2]+1.4)*18/2.8)));
    cells[i+k*32]=Math.max(cells[i+k*32],p[b+1]);
  }
  let count=0;
  for(let k=0;k<18;k++)for(let i=0;i<32;i++) {
    const dx=(i+.5)*5.2/32-2.6-x,dz=(k+.5)*2.8/18-1.4-z;
    if(dx*dx+dz*dz<.74**2){sum+=cells[i+k*32];count++;}
  }
  return sum/count;
}

function stats(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  return [sorted[Math.floor(sorted.length/2)],sorted[Math.floor(sorted.length*.95)]].map(x=>+x.toFixed(2));
}

function runScenario(quality) {
  const wet=new FlipTank('drop',quality),control=new FlipTank('drop',quality);
  const count=wet.count,dt=1/30,times=[[],[]];
  let minClearance=Infinity,maxSpeed=0,maxWallFluxError=0,maximumWakeSpeed=0,peakSurfaceDifference=0;
  let last=null,insertTime=0,releaseHeight=0,solidCells=0,numInsideControl=0,withdrawn=false;
  for(let step=0;step<238;step++){
    // The identical falling parcel has settled before the probe enters.
    if(step===75)wet.setProbe(true,-1.45,.52,-.20);
    if(step>=105 && step<=147)wet.setProbe(true,-1.45+(step-105)*.066,.52,-.20);
    if(step===190)wet.setProbe(false);
    for(let j=0;j<2;j++){
      const id=(j+step)&1,s=id===0?control:wet,t=performance.now();
      s.step(dt);
      if(step>=105 && step<190)times[id].push(performance.now()-t);
    }
    assert.equal(wet.count,count);
    const q=wet.getProbe(),p=wet.position;
    if(!q){if(step>190)withdrawn=true;last=null;continue;}
    if(last)maxSpeed=Math.max(maxSpeed,Math.hypot(q.x-last.x,q.y-last.y,q.z-last.z)/dt);
    if(step===75)insertTime=q.y;
    if(step>=190)releaseHeight=Math.max(releaseHeight,q.y);
    let air=Infinity,interior=0,energyDiff=0,volume=0;
    const c=control.position;
    for(let i=0,b=0;i<count;i++,b+=4){
      assert(Number.isFinite(p[b]) && p[b+1]>=0 && p[b+1]<=2.8 && Math.abs(p[b])<=2.6 && Math.abs(p[b+2])<=1.4);
      const dx=p[b]-q.x,dy=p[b+1]-q.y,dz=p[b+2]-q.z,dist2=dx*dx+dy*dy+dz*dz;
      air=Math.min(air,dist2);
      if((c[b]-q.x)**2+(c[b+1]-q.y)**2+(c[b+2]-q.z)**2<radius**2)interior++;
      // Take a trailing region outside the sphere to isolate its wake.
      if(dx<-.38 && dx>-.95 && Math.abs(dz)<.44 && Math.abs(dy)<.53){
        for(let a=0;a<3;a++)energyDiff+=(wet.velocity[a][i]-control.velocity[a][i])**2;
        volume++;
      }
    }
    minClearance=Math.min(minClearance,Math.sqrt(air));
    if(step>=110 && step<=147 && volume>0)maximumWakeSpeed=Math.max(maximumWakeSpeed,Math.sqrt(energyDiff/volume));
    if(step>=117 && step<=160){
      const delta=wetColumnHeight(wet,q.x-.55,q.z)-wetColumnHeight(control,q.x-.55,q.z);
      peakSurfaceDifference=Math.max(peakSurfaceDifference,Math.abs(delta));
    }
    if(step>=107 && step<=180){
      if(step>=160)numInsideControl=Math.max(numInsideControl,interior);
      const [u,v,w]=wet.grid,g=wet.probeGrid,sx=wet.sx,sz=wet.sz,body=wet.probe;
      solidCells=Math.max(solidCells,g.count);
      for(let i=0;i<g.count;i++){
        const a=g.ids[i];
        maxWallFluxError=Math.max(maxWallFluxError,Math.abs(u[a]-body.vx),Math.abs(u[a+1]-body.vx),
          Math.abs(v[a]-body.vy),Math.abs(v[a+sx]-body.vy),Math.abs(w[a]-body.vz),Math.abs(w[a+sz]-body.vz));
      }
    }
    last=q;
  }
  assert(insertTime>.60 && withdrawn && releaseHeight>2.95,'enter from air and withdraw above the tank');
  assert(minClearance>=radius-1e-6 && maxSpeed<=3.6001,'continuous collision and bounded stroke');
  assert(solidCells>5 && maxWallFluxError<.00001,'no flux relative to the held/moving grid wall');
  assert(maximumWakeSpeed>.25 && peakSurfaceDifference>.018 && numInsideControl>5,'exclusion and wake relative to an untouched tank');
  assert.equal(wet.probeGrid.count,0);
  assert.deepEqual(wet.wall,wet.probeGrid.staticWall);
  assert.deepEqual(wet.baseDiag,wet.probeGrid.staticDiag);
  console.log(quality,{markers:count,minMarkerDistanceM:+minClearance.toFixed(5),maxStrokeSpeedMps:+maxSpeed.toFixed(3),
    solidCells,maxRelativeWallFluxErrorMps:+maxWallFluxError.toExponential(2),unobstructedMarkersInsideSphere:numInsideControl,
    peakTrailingRmsVelocityDifferenceMps:+maximumWakeSpeed.toFixed(3),peakTrailingSurfaceDifferenceM:+peakSurfaceDifference.toFixed(3),
    freeSolverMsMedianP95:stats(times[0]),probeSolverMsMedianP95:stats(times[1])});
}

function checkDeterministic() {
  const a=new FlipTank('drop','low'),b=new FlipTank('drop','low');
  for(const s of [a,b]){
    s.setProbe(true,-.9,.44,.16);for(let i=0;i<16;i++)s.step(1/45);
    s.setProbe(true,.55,.55,-.42);for(let i=0;i<26;i++)s.step(1/45);
    s.setProbe(false);for(let i=0;i<14;i++)s.step(1/45);
    // Re-engage while retracting without moving the physical center instantly.
    const before=s.getProbe();s.setProbe(true,-1.1,.51,.42);
    assert.equal(s.getProbe().x,before.x);assert.equal(s.getProbe().y,before.y);
    for(let i=0;i<10;i++)s.step(1/45);
  }
  assert.deepEqual(a.position,b.position);assert.deepEqual(a.getProbe(),b.getProbe());
}

function checkSweptCollision() {
  // Endpoints on opposing sides alone would both pass a discrete distance test.
  // The swept relative trajectory must stop at the first physical contact.
  const dt=1/30;
  function oneParticle(probe,position,transport) {
    const s=Object.create(FlipTank.prototype);
    Object.assign(s,{count:1,spacing:.082,probe,position:new Float32Array([...position,0]),
      velocity:transport.map(v=>new Float32Array([v])),transport:transport.map(v=>new Float32Array([v]))});
    s.collideProbe(dt);return s;
  }
  const still={x:0,y:1,z:0,px:0,py:1,pz:0,vx:0,vy:0,vz:0};
  const into=oneParticle(still,[.6,1,0],[1.2/dt,0,0]);
  assert(into.position[0]<-radius && into.velocity[0][0]<.00001);
  const translating={...still,x:.65,px:-.65,vx:1.30/dt};
  const swept=oneParticle(translating,[0,1,0],[0,0,0]);
  assert(swept.position[0]>translating.x+radius);
  const lid={...still,y:2.73,py:2.73};
  const cap=oneParticle(lid,[0,2.763,0],[0,0,0]);
  assert(cap.position[1]<=2.8 && Math.hypot(cap.position[0],cap.position[1]-lid.y,cap.position[2])>radius);
}

checkProtocol();
checkSweptCollision();
checkDeterministic();
runScenario('low');
runScenario('medium');
if(process.argv.includes('--high'))runScenario('high');
