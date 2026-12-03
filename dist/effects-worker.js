import {WaterLighting} from './caustics.js';
import {Whitewater} from './whitewater.js';
import {SprayDynamics} from './spray-dynamics.js';

// The solver owns marker positions; this worker derives only display quantities.
// One transferable contains all GPU uploads. Its views describe the used prefix
// of each vertex range and stay valid only until the client recycles the slab.
function snapshot(light,foam,spray,time,recycled) {
  const size=light.rgba.byteLength+light.volume.byteLength+foam.encoded.byteLength+foam.vertices.byteLength+spray.payload.byteLength;
  const buffer=recycled?.byteLength===size?recycled:new ArrayBuffer(size);
  let offset=0;
  function copy(source,count=source.length) {
    const dest=new source.constructor(buffer,offset,count);
    dest.set(count===source.length?source:source.subarray(0,count));
    offset+=source.byteLength;
    return dest;
  }
  return {
    buffer,time,lightTime:light.previousTime,lightMode:light.lightMode,stepDt:foam.stepDt,
    foamCount:foam.count,sprayCount:spray.count,totalFoam:foam.totalFoam,totalBubbles:foam.totalBubbles,
    caustic:copy(light.rgba),volume:copy(light.volume),air:copy(foam.encoded),
    foamVertices:copy(foam.vertices,foam.count*16),sprayVertices:copy(spray.payload,spray.count*8)
  };
}

export function installEffectsWorker(post) {
  const light=new WaterLighting(),foam=new Whitewater(),spray=new SprayDynamics();
  foam.coupleSpray(spray);
  let epoch=-1,last=null,lastTime=0,bridge=[null,null];

  function evaluate(p,old,n,r,time) {
    spray.update(p,old,n,r,time);
    foam.update(p,old,n,r,time);
  }
  function advance(packet,count,radius,returned) {
    const p=new Float32Array(packet.buffer,0,count*4),time=packet.time;
    if(!last){
      if(packet.prerollFrames?.length)foam.preroll(packet.prerollFrames,p,count,radius);
      else foam.update(p,p,count,radius,time);
      spray.update(p,p,count,radius,time);
    } else if(time>lastTime+1e-7){
      // Keep the identity and full displacement of each FLIP marker. Normally
      // there is exactly one step. After a delayed job a real interior keyframe
      // and a bounded temporal subdivision preserve entrainment and advection.
      const dt=time-lastTime,steps=Math.min(5,Math.ceil(dt/.076));
      let previous=last;
      for(let k=1;k<=steps;k++){
        let now=p;
        if(k!==steps){
          const slot=k%2;
          if(bridge[slot]?.length!==p.length)bridge[slot]=new Float32Array(p.length);
          now=bridge[slot];const alpha=k/steps;
          for(let i=0;i<p.length;i++)now[i]=last[i]+alpha*(p[i]-last[i]);
        }
        evaluate(now,previous,count,radius,lastTime+dt*k/steps);previous=now;
      }
    }
    if(last)returned.push(last.buffer);
    last=p;lastTime=time;
  }
  return function receive(msg){
    if(msg.type!=='frame')return;
    const returned=[];
    try {
      const start=performance.now();
      if(msg.epoch!==epoch){
        if(last)returned.push(last.buffer);last=null;epoch=msg.epoch;
        light.reset();foam.reset();spray.reset();
      }
      if(msg.checkpoint)advance(msg.checkpoint,msg.count,msg.radius,returned);
      advance(msg,msg.count,msg.radius,returned);
      light.update(last,msg.count,msg.time,msg.lightMode);
      const state=snapshot(light,foam,spray,msg.time,msg.recycled);
      post({type:'snapshot',epoch,workerMs:performance.now()-start,state,returned},[state.buffer,...returned]);
    } catch(error){
      post({type:'error',epoch:msg.epoch,message:error?.message||String(error)},[]);
    }
  };
}

if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope){
  const receive=installEffectsWorker((data,transfers)=>self.postMessage(data,transfers));
  self.onmessage=event=>receive(event.data);
}

// Presentation-side backpressure. A busy worker never accumulates a message
// queue. The dynamic input is copied once into a recycled transferable only
// when the worker can consume it; the display keeps its two interpolation frames.
export class EffectsPipeline {
  constructor(worker,onError=()=>{}){
    this.worker=worker;this.onError=onError;this.epoch=0;this.busy=false;this.stopped=false;
    this.inputPool=[];this.outputPool=[];this.ready=false;this.sampleTime=-1;this.workerMs=0;
    this.pending=null;this.checkpoint=null;this.latest=null;this.sentTime=-1;this.sentEpoch=-1;
    worker.onmessage=event=>this.receive(event.data);
    worker.onerror=event=>this.fail(event.message||'Effects worker failed.');
    worker.onmessageerror=()=>this.fail('Unable to read an effects worker response.');
  }
  reset(){
    this.epoch++;this.ready=false;this.sampleTime=-1;this.workerMs=0;this.pending=null;
    if(this.latest){this.returnOutput(this.latest.buffer);this.latest=null;}
    if(this.checkpoint){this.returnInput(this.checkpoint.buffer);this.checkpoint=null;}
  }
  fail(message){if(this.stopped)return;this.dispose();this.onError(message);}
  returnInput(b){
    if(!b?.byteLength)return;
    if(this.inputPool.length===5){
      const obsolete=this.inputPool.findIndex(v=>v.byteLength!==b.byteLength);
      if(obsolete===-1)return;
      this.inputPool.splice(obsolete,1);
    }
    this.inputPool.push(b);
  }
  returnOutput(b){if(b?.byteLength && this.outputPool.length<2)this.outputPool.push(b);}
  copyInput(view){
    const i=this.inputPool.findIndex(b=>b.byteLength===view.byteLength);
    const buffer=i<0?new ArrayBuffer(view.byteLength):this.inputPool.splice(i,1)[0];
    new Float32Array(buffer).set(view);return buffer;
  }
  submit(positions,count,radius,time,lightMode=0,prerollFrames=null){
    if(this.stopped || !positions || !count)return;
    if(this.busy && this.pending){
      const old=this.pending;
      // Pin at most one true intermediate snapshot when lag exceeds a display
      // interval. Ignore replaced near-duplicates; never retain a solver-owned
      // view beyond submit of the next frame which supersedes it.
      const checkpointNeeded=!this.checkpoint && (old.prerollFrames?.length || this.sentEpoch!==this.epoch || old.time-this.sentTime>=.060);
      const midpoint=(time+this.sentTime)*.5;
      const betterMidpoint=this.checkpoint && !this.checkpoint.prerollFrames?.length
        && Math.abs(old.time-midpoint)+.055<Math.abs(this.checkpoint.time-midpoint);
      if(checkpointNeeded || betterMidpoint){
        if(this.checkpoint)this.returnInput(this.checkpoint.buffer);
        this.checkpoint={buffer:this.copyInput(old.positions),time:old.time,prerollFrames:old.prerollFrames};
      }
    }
    this.pending={positions,count,radius,time,lightMode,prerollFrames};this.pump();
  }
  pump(){
    if(this.stopped || this.busy || !this.pending)return;
    const {positions,count,radius,time,lightMode,prerollFrames}=this.pending;
    this.pending=null;this.busy=true;this.sentTime=time;this.sentEpoch=this.epoch;
    const buffer=this.copyInput(positions),checkpoint=this.checkpoint;this.checkpoint=null;
    const recycled=this.outputPool.pop(),transfers=[buffer];
    if(recycled)transfers.push(recycled);
    if(checkpoint)transfers.push(checkpoint.buffer);
    for(const frames of [prerollFrames,checkpoint?.prerollFrames])if(frames)for(const f of frames)transfers.push(f.buffer);
    try {this.worker.postMessage({type:'frame',epoch:this.epoch,count,radius,time,lightMode,buffer,checkpoint,prerollFrames,recycled},transfers);}
    catch(error){this.fail(error?.message||String(error));}
  }
  receive(msg){
    if(this.stopped)return;
    if(msg.type==='error'){
      if(msg.epoch===this.epoch)this.fail(msg.message);
      else{this.busy=false;this.pump();}
      return;
    }
    if(msg.type!=='snapshot')return;
    this.busy=false;
    for(const b of msg.returned)this.returnInput(b);
    if(msg.epoch===this.epoch){
      if(this.latest)this.returnOutput(this.latest.buffer);
      this.latest=msg.state;this.workerMs=msg.workerMs;
    }else this.returnOutput(msg.state.buffer);
    this.pump();
  }
  apply(lighting,foam,spray){
    if(!this.latest)return false;
    const state=this.latest;this.latest=null;
    // GL copies WebGL client data at upload. No draw retains a typed view of
    // the transfer slab and it may safely be recycled on the next job.
    lighting.applySnapshot(state);foam.applySnapshot(state);spray.applySnapshot(state);
    this.ready=true;this.sampleTime=state.time;this.returnOutput(state.buffer);
    return true;
  }
  dispose(){this.stopped=true;this.worker.terminate();this.latest=null;this.pending=null;this.checkpoint=null;this.inputPool.length=0;this.outputPool.length=0;}
}
