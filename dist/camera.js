const normalize = v => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return v.map(x => x / n);
};
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const clamp = (v, a, b) => Math.min(b,Math.max(a,v));

const shots = {
  tank: {yaw:.57, pitch:.285, zoom:.91, fov:35, aperture:.003, target:[0,.68,0]},
  waterline: {yaw:1.46, pitch:.15, zoom:.51, fov:29, aperture:.017, target:[-.19,.84,-.01]},
  overhead: {yaw:.03, pitch:1.24, zoom:.86, fov:32, aperture:.004, target:[0,.36,0]}
};
const homeYaw=shots.tank.yaw, homePitch=shots.tank.pitch;
const homeZ=[Math.sin(homeYaw)*Math.cos(homePitch),Math.sin(homePitch),Math.cos(homeYaw)*Math.cos(homePitch)];
const homeX=normalize(cross([0,1,0],homeZ));
const homeY=cross(homeZ,homeX);

export class OrbitCamera {
  constructor() {
    this.yaw = this.goalYaw = homeYaw;
    this.pitch = this.goalPitch = homePitch;
    this.zoom = this.goalZoom = shots.tank.zoom;
    this.target = [...shots.tank.target];
    this.aim=[...this.target];
    this.fov = this.goalFov = shots.tank.fov * Math.PI / 180;
    this.aperture = this.goalAperture = shots.tank.aperture;
  }
  setShot(name, instant=false) {
    const shot=shots[name]; if(!shot)return;
    const delta=shot.yaw-this.yaw;
    this.goalYaw=this.yaw+Math.atan2(Math.sin(delta),Math.cos(delta));
    this.goalFov=shot.fov*Math.PI/180;this.goalAperture=shot.aperture;
    this.goalPitch=shot.pitch;this.goalZoom=shot.zoom;this.aim=[...shot.target];
    if(instant){
      this.pitch=this.goalPitch;this.yaw=this.goalYaw;this.zoom=this.goalZoom;
      this.target=[...this.aim];this.fov=this.goalFov;this.aperture=this.goalAperture;
    }
  }
  orbit(dx,dy) {
    this.goalYaw -= dx*0.006;
    this.goalPitch = clamp(this.goalPitch+dy*0.005,0.065,1.39);
  }
  scale(factor) { this.goalZoom = clamp(this.goalZoom*factor,0.42,2.8); }
  update(width,height,dt=1) {
    const ease = 1 - Math.exp(-16*dt);
    this.yaw += (this.goalYaw-this.yaw)*ease;
    this.pitch += (this.goalPitch-this.pitch)*ease;
    this.zoom += (this.goalZoom-this.zoom)*ease;
    this.target=this.target.map((c,i)=>c+(this.aim[i]-c)*ease);
    this.fov+=(this.goalFov-this.fov)*ease;this.aperture+=(this.goalAperture-this.aperture)*ease;
    const aspect = width/Math.max(1,height);
    const tangent = Math.tan(this.fov/2);
    const forwardAxis = [Math.sin(this.yaw)*Math.cos(this.pitch),Math.sin(this.pitch),Math.cos(this.yaw)*Math.cos(this.pitch)];
    const x = normalize(cross([0,1,0],forwardAxis));
    const y = cross(forwardAxis,x), z = forwardAxis;
    // Fit the real vessel at the home angle. Keeping distance independent of
    // the current yaw preserves the feel of a physical orbit during inspection.
    let fit=0;
    for(const px of [-2.75,2.75])for(const py of [-.495,2.8])for(const pz of [-1.53,1.53]) {
      const corner=[px,py-shots.tank.target[1],pz], depth=dot(corner,homeZ);
      fit=Math.max(fit,depth+Math.abs(dot(corner,homeX))/(tangent*aspect*.905),
        depth+Math.abs(dot(corner,homeY))/(tangent*.91));
    }
    const eye=this.target.map((v,i)=>v+fit*this.zoom*forwardAxis[i]);
    const near=.1, far=60, a=1/(tangent*aspect), b=1/tangent;
    const c=-(far+near)/(far-near), d=-2*far*near/(far-near);
    const view = new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
    const invView = new Float32Array([...x,0,...y,0,...z,0,...eye,1]);
    const proj = new Float32Array([a,0,0,0,0,b,0,0,0,0,c,-1,0,0,d,0]);
    const invProj = new Float32Array([1/a,0,0,0,0,1/b,0,0,0,0,0,1/d,0,0,-1,c/d]);
    this.current = {eye,view,invView,proj,invProj,x,y,z,aspect,tangent,focusDepth:fit*this.zoom,lensRadius:this.aperture};
    return this.current;
  }
  get moving(){
    return Math.abs(this.yaw-this.goalYaw)+Math.abs(this.pitch-this.goalPitch)+Math.abs(this.zoom-this.goalZoom)+
      Math.abs(this.fov-this.goalFov)+this.target.reduce((d,c,i)=>d+Math.abs(c-this.aim[i]),0)>.00003;
  }
  pickPlane(nx,ny,height){
    if(!this.current)return null;
    const {eye,x,y,z,aspect,tangent}=this.current;
    const dir=z.map((k,i)=>-k+x[i]*nx*aspect*tangent+y[i]*ny*tangent);
    if(Math.abs(dir[1])<.0001)return null;
    const t=(height-eye[1])/dir[1];
    return t>0?eye.map((v,i)=>v+t*dir[i]):null;
  }
  hitWater(nx, ny, height=.7) {
    if(!this.current) return null;
    const {eye,x,y,z,aspect,tangent}=this.current;
    const dir=z.map((k,i)=>-k+x[i]*nx*aspect*tangent+y[i]*ny*tangent);
    // Intersect the liquid's approximate top or the two visible tank faces for low camera angles.
    const candidates=[];
    for (const [axis,plane] of [[1,height],[2,-1.4],[2,1.4],[0,-2.6],[0,2.6]]) {
      if(Math.abs(dir[axis])<0.00001) continue;
      const t=(plane-eye[axis])/dir[axis];
      if(t<=0)continue;
      const p=eye.map((v,i)=>v+t*dir[i]);
      if(Math.abs(p[0])<=2.605 && Math.abs(p[2])<=1.405 && p[1]>=0 && p[1]<=height+.01) candidates.push([t,p]);
    }
    candidates.sort((a,b)=>a[0]-b[0]);
    return candidates[0]?.[1]??null;
  }
}
