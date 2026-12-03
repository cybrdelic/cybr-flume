import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {BreakerSpray} from '../dist/spray.js';

const {FlipTank}=createRequire(import.meta.url)('../dist/solver-worker.js');
for(const preset of ['surge','cross','drop']){
  const tank=new FlipTank(preset,'low'),spray=new BreakerSpray(),duplicate=new BreakerSpray();
  const previous=new Float32Array(tank.position);
  const dt=1/30;
  for(const sys of [spray,duplicate])sys.update(tank.position,previous,tank.count,tank.radius,0);
  let peak=0,liveTotal=0,ms=0;
  const counts=[];
  for(let i=1;i<=240;i++){
    previous.set(tank.position);tank.step(dt);
    const start=performance.now();
    spray.update(tank.position,previous,tank.count,tank.radius,tank.time);
    ms+=performance.now()-start;
    if(i<=60){
      duplicate.update(tank.position,previous,tank.count,tank.radius,tank.time);
      assert.equal(spray.count,duplicate.count);
      assert.deepEqual(spray.payload,duplicate.payload);
    }
    peak=Math.max(peak,spray.count);liveTotal+=spray.count;
    if(i%30===0)counts.push(spray.count);
  }
  assert(peak>0 && peak<=400);
  if(preset==='drop')assert(Math.max(...counts.slice(4))<5);
  const total=spray.totalEmitted;
  // Use distinct arrays with identical particle positions. A quiescent field must
  // emit zero droplets through the actual velocity-based gate.
  previous.set(tank.position);
  for(let i=1;i<=60;i++)spray.update(tank.position,previous,tank.count,tank.radius,tank.time+i*dt);
  assert.equal(spray.totalEmitted,total);assert.equal(spray.count,0);
  spray.update(tank.position,previous,tank.count,tank.radius,0);
  assert.equal(spray.count,0);assert.equal(spray.totalEmitted,0);
  console.log(preset,{peak,total,averageLive:+(liveTotal/240).toFixed(1),updateMs:+(ms/240).toFixed(2),perSecondCounts:counts,quiescentBirths:0});
}
