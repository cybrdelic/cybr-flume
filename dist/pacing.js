// Measure the time between presented animation callbacks that actually submit
// a render. Skipped high-refresh callbacks are not counted as render frames.
export class FramePacer {
  constructor(target=60) {
    this.target=target;
    this.intervals=new Float32Array(120);
    this.renderScale=1;
    this.reset();
  }
  reset(){
    this.deadline=0;this.last=0;this.written=0;this.used=0;
    this.bad=0;this.good=0;this.sinceChange=0;this.gpuCost=0;
    this.slowSurface=false;
  }
  setTarget(target){const surface=this.slowSurface;this.target=target;this.reset();this.slowSurface=surface;}
  due(now){
    const period=1000/this.target;
    if(now+1.4<this.deadline)return false;
    const next=this.deadline+period;
    this.deadline=!this.deadline || next<now-1.4 ? now+period : next;
    return true;
  }
  observe(now){
    if(this.last){
      this.intervals[this.written]=now-this.last;
      this.written=(this.written+1)%this.intervals.length;
      this.used=Math.min(this.used+1,this.intervals.length);
    }
    this.last=now;
    if(!this.sinceChange)this.sinceChange=now;
  }
  clearIntervals(){this.last=0;this.used=0;this.written=0;}
  report(now,quality,gpuMs,paused){
    if(!this.used)return null;
    const sorted=this.intervals.slice(0,this.used).sort();
    const p=(q)=>sorted[Math.ceil(q*sorted.length)-1];
    const p50=p(.50),p95=p(.95),budget=1000/this.target;
    const missed=sorted.reduce((a,x)=>a+(x>budget*1.4?1:0),0)/sorted.length;
    const slow=gpuMs>budget*1.10 || p50>budget*1.32 || (missed>.18 && p95>budget*1.6);
    const clear=p95<budget*1.16 && (gpuMs>0?gpuMs<budget*.64:missed<.025);
    this.bad=slow?this.bad+1:0;this.good=clear?this.good+1:0;
    let changed=false;
    if(!paused && this.used>=12 && now-this.sinceChange>=1600 && this.bad>=2){
      const cost=gpuMs>0?Math.max(gpuMs,p50*.84):p50;
      const ratio=Math.max(.70,Math.min(.89,Math.sqrt(budget*.90/Math.max(cost,budget))));
      const scale=Math.max(.50,Math.floor(this.renderScale*ratio*16)/16);
      if(quality==='medium' && scale<=.75 && !this.slowSurface){
        this.slowSurface=true;changed=true;
      }else if(scale<this.renderScale){
        this.renderScale=scale;changed=true;
      }
    }else if(!paused && this.good>=10 && now-this.sinceChange>=11000 && this.renderScale<1){
      this.renderScale=Math.min(1,this.renderScale+.0625);changed=true;
    }
    if(changed){this.sinceChange=now;this.bad=0;this.good=0;this.clearIntervals();}
    return {p50,p95,missed,changed};
  }
}
