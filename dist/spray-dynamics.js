// Fine, one-way-coupled spray entrained from fast, emerging liquid markers.
// The bulk solver retains each of its mass-carrying FLIP particles.
const NX=33, NZ=18, NY=18, COLUMNS=NX*NZ, LIMIT=400;
const SX=NX/5.2, SY=NY/2.8, SZ=NZ/2.8;
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));

export class SprayDynamics {
  constructor() {
    this.payload=new Float32Array(LIMIT*8);
    this.hits=new Uint8Array(COLUMNS*NY);
    this.tops=new Float32Array(COLUMNS*NY);
    this.surface=new Float32Array(COLUMNS);
    this.emitted=new Float32Array(COLUMNS);
    this.reset();
  }

  reset() {
    this.count=0;this.previousTime=-1;this.sourceCount=-1;this.totalEmitted=0;
    this.emitted.fill(-5);this.sequence=0x76c73a21;this.dirty=true;
  }

  random() {
    let x=this.sequence;x^=x<<13;x^=x>>>17;x^=x<<5;this.sequence=x;
    return (x>>>0)/4294967296;
  }

  recordSurface(p,n,r) {
    const hits=this.hits,tops=this.tops,surface=this.surface;
    hits.fill(0);tops.fill(0);
    for(let i=0,b=0;i<n;i++,b+=4) {
      const x=clamp(((p[b]+2.6)*SX)|0,0,NX-1), z=clamp(((p[b+2]+1.4)*SZ)|0,0,NZ-1);
      const y=clamp((p[b+1]*SY)|0,0,NY-1), cell=(x+z*NX)*NY+y;
      if(hits[cell]<255)hits[cell]++;
      tops[cell]=Math.max(tops[cell],p[b+1]);
    }
    const spacing=r/.83;
    const support=Math.max(1,Math.round(.22/(SX*SY*SZ*spacing*spacing*spacing)));
    for(let col=0;col<COLUMNS;col++) {
      let peak=0,gaps=0;
      for(let j=0,a=col*NY;j<NY;j++,a++) {
        if(hits[a]>=support){peak=tops[a];gaps=0;}
        else if(++gaps>1)break;
      }
      surface[col]=peak;
    }
  }

  heightAt(x,z) {
    const gx=clamp((x+2.6)*SX-.5,0,NX-1),gz=clamp((z+1.4)*SZ-.5,0,NZ-1);
    const i=gx|0,k=gz|0,fx=gx-i,fz=gz-k,s=this.surface;
    const a=i+k*NX,b=Math.min(i+1,NX-1)+k*NX;
    const off=k+1<NZ?NX:0;
    return (s[a]+fx*(s[b]-s[a]))*(1-fz)+(s[a+off]+fx*(s[b+off]-s[a+off]))*fz;
  }

  cull(time) {
    const q=this.payload;
    for(let i=0;i<this.count;) {
      const a=i*8,age=time-q[a+7],k=age/(1+.25*age);
      const x=q[a]+q[a+4]*k,y=q[a+1]+q[a+5]*age-4.905*age*age,z=q[a+2]+q[a+6]*k;
      const outside=age>1.08 || Math.abs(x)>2.59 || Math.abs(z)>1.39 || y>2.79;
      const surface=outside?0:this.heightAt(x,z),reentered=!outside && y<surface+q[a+3]*.3;
      if(outside || reentered) {
        if(reentered && this.onReentry && age>.045){
          // Intersect the descending ballistic trajectory with the just-sampled
          // surface to localize air capture between solver arrivals.
          const releaseY=q[a+5],disc=releaseY*releaseY+19.62*(q[a+1]-surface);
          if(disc>=0 && releaseY-9.81*age<-.28){
            const t=clamp((releaseY+Math.sqrt(disc))/9.81,Math.max(0,this.previousTime-q[a+7]),age);
            const drag=1+.25*t,flight=t/drag;
            const rx=q[a]+q[a+4]*flight,rz=q[a+2]+q[a+6]*flight;
            this.onReentry(rx,this.heightAt(rx,rz),rz,q[a+4]/(drag*drag),releaseY-9.81*t,q[a+6]/(drag*drag),q[a+3]);
          }
        }
        this.count--;q.copyWithin(a,this.count*8,this.count*8+8);this.dirty=true;
      } else i++;
    }
  }

  update(p,old,n,r,time) {
    if(!p || !n)return;
    if(time<this.previousTime || n!==this.sourceCount){this.reset();this.sourceCount=n;}
    const dt=time-this.previousTime;
    if(dt<1e-5)return;
    this.recordSurface(p,n,r);
    this.cull(time);
    const first=this.previousTime<0;
    this.previousTime=time;
    if(first || !old || old===p || dt>.15 || this.count>=LIMIT)return;
    // Sample an equal budget in each quality setting, with an independent phase per frame.
    const stride=Math.max(1,Math.floor(n/4500)), start=Math.floor(this.random()*stride);
    const maxBirths=Math.max(2,Math.ceil(290*dt)), spacing=r/.83,q=this.payload;
    let births=0;
    for(let i=start;i<n && births<maxBirths && this.count<LIMIT;i+=stride) {
      const b=i*4,x=p[b],y=p[b+1],z=p[b+2];
      if(y<.68 || y>2.68 || Math.abs(x)>2.55 || Math.abs(z)>1.35)continue;
      const vy=(y-old[b+1])/dt;
      if(vy<.58 || vy>7.0)continue; // Exclude a deliberately repositioned drop parcel.
      const vx=(x-old[b])/dt,vz=(z-old[b+2])/dt,speed2=vx*vx+vy*vy+vz*vz;
      if(speed2<2.3 || speed2>85)continue;
      const cx=clamp(((x+2.6)*SX)|0,0,NX-1),cz=clamp(((z+1.4)*SZ)|0,0,NZ-1),col=cx+cz*NX;
      const peak=this.surface[col];
      if(y<peak-.8*spacing || y>peak+2.6*spacing || time-this.emitted[col]<.049)continue;
      const left=this.surface[cx>0?col-1:col],right=this.surface[cx+1<NX?col+1:col];
      const near=this.surface[cz>0?col-NX:col],far=this.surface[cz+1<NZ?col+NX:col];
      const relief=Math.max(0,peak-Math.min(left,right,near,far));
      const strength=clamp(.22*Math.max(0,vy-.52)+.15*Math.max(0,Math.sqrt(speed2)-1.65)+.85*p[b+3]+1.6*relief,0,1.65);
      if((relief<.048 && p[b+3]<.1) || this.random()>Math.min(.68,dt*strength*7.8))continue;
      const j=this.count*8;
      const spread=.32+.12*Math.sqrt(speed2);
      q[j]=x+(this.random()-.5)*spacing*.52;
      q[j+2]=z+(this.random()-.5)*spacing*.52;
      q[j+1]=Math.max(y+spacing*.52,this.heightAt(q[j],q[j+2])+.014);
      q[j+3]=.0035+.0075*this.random()**1.65;
      q[j+4]=vx*(.70+.30*this.random())+(this.random()-.5)*spread;
      q[j+5]=Math.min(5.6,vy*(.84+.23*this.random())+strength*(.26+.69*this.random()));
      q[j+6]=vz*(.70+.30*this.random())+(this.random()-.5)*spread;
      q[j+7]=time;
      this.count++;births++;this.totalEmitted++;this.emitted[col]=time;this.dirty=true;
    }
  }

}
