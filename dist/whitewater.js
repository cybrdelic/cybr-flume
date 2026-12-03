// One-way-coupled secondary air phase. Surface foam follows the FLIP free surface.
// Entrained parcels follow local 3D fluid velocity and rise relative to it. Their
// concentration also supplies the optical integrator with a volume of microbubbles.
const NX=36, NY=20, NZ=20, PLANE=NX*NY, CELLS=PLANE*NZ, COLS=NX*NZ;
const DX=5.2/NX, DY=2.8/NY, DZ=2.8/NZ;
const AX=2*NX, AY=2*NY, AZ=2*NZ, AIR_PLANE=AX*AY;
const MAX=6800, STRIDE=16;
const bound=(n,a,b)=>Math.max(a,Math.min(b,n));
const sat=n=>Math.max(0,Math.min(1,n));

const vert=`#version 300 es
precision highp float;
layout(location=0) in vec4 positionPhase;
layout(location=1) in vec4 previousRadius;
layout(location=2) in vec4 ribbon; // horizontal direction, slope x, slope z
layout(location=3) in vec4 optics; // aspect, coverage, cell packing seed, age fade
uniform mat4 viewMat,projection;
uniform vec2 outSize;
uniform float blendFrames;
out float eyeDepth,phase,coverage,seed,pixels,footprint,entryAge;
out vec4 inverseShape;
void main(){
 vec3 p=mix(previousRadius.xyz,positionPhase.xyz,blendFrames);
 vec4 eye=viewMat*vec4(p,1.),clip=projection*eye;
 gl_Position=clip;eyeDepth=-eye.z;phase=positionPhase.w;
 vec2 dir=ribbon.xy,side=vec2(-dir.y,dir.x);
 vec3 a=normalize(vec3(dir.x,dot(dir,ribbon.zw),dir.y));
 vec3 b=normalize(vec3(side.x,dot(side,ribbon.zw),side.y));
 vec2 ndc=clip.xy/clip.w;
 float scale=previousRadius.w;
 vec4 ca=projection*vec4(mat3(viewMat)*a,0.)*scale,cb=projection*vec4(mat3(viewMat)*b,0.)*scale*optics.x;
 vec2 pa=(ca.xy-ndc*ca.w)*outSize*.5/clip.w,pb=(cb.xy-ndc*cb.w)*outSize*.5/clip.w;
 if(phase<.5){pa=vec2(scale*projection[1][1]*outSize.y*.5/clip.w,0);pb=vec2(0,pa.x);}
 // Widen edge-on films just enough for analytical subpixel area integration.
 float area=abs(pa.x*pb.y-pa.y*pb.x);
 float sideLength=length(pa); vec2 tangent=pa/max(sideLength,.0001);
 vec2 normal=vec2(-tangent.y,tangent.x);
 float crossSign=dot(pb,normal)<0.?-1.:1.;
 pa=tangent*max(.63,sideLength);
 pb=tangent*dot(pb,tangent)+normal*crossSign*max(.63,abs(dot(pb,normal)));
 float det=pa.x*pb.y-pa.y*pb.x;
 inverseShape=vec4(pb.y,-pb.x,-pa.y,pa.x)/(sign(det)*max(.00001,abs(det)));
 coverage=optics.y*min(1.,area/max(.00001,abs(det)));
 seed=optics.z;entryAge=optics.w;
 footprint=sqrt(area);pixels=clamp(2.*(max(abs(pa.x)+abs(pb.x),abs(pa.y)+abs(pb.y))+.85),2.,64.);
 gl_PointSize=pixels;
}`;

const frag=`#version 300 es
precision highp float;
precision highp int;
in float eyeDepth,phase,coverage,seed,pixels,footprint,entryAge;
in vec4 inverseShape;
uniform vec2 outSize;
uniform mat4 projection;
uniform sampler2D waterDepth,sceneDepth;
uniform float depthOrigin;
uniform int floatDepth,lightMode;
out vec4 color;
vec2 hashCell(vec2 p){return fract(sin(vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3))))*43758.5453);}
void main(){
 vec2 dp=(gl_PointCoord-.5)*vec2(pixels,-pixels);
 vec2 uv=vec2(dot(inverseShape.xy,dp),dot(inverseShape.zw,dp));
 float r2=dot(uv,uv);if(r2>1.14)discard;
 vec2 screen=gl_FragCoord.xy/outSize;
 float opaque=projection[3][2]/(2.*texture(sceneDepth,screen).r-1.+projection[2][2]);
 if(eyeDepth>opaque+.018)discard;
 ivec2 sz=textureSize(waterDepth,0),ij=clamp(ivec2(screen*vec2(sz)),ivec2(0),sz-1);
 vec4 wd=texelFetch(waterDepth,ij,0);if(wd.a<.18)discard;
 float front=depthOrigin+(floatDepth==1?wd.r:dot(wd.rg,vec2(15.9375,.062255859375)))/max(.0001,wd.a);
 float depth=eyeDepth-front;
 float msaa=max(.035,min(.58,fwidth(r2)));
 float mask=1.-smoothstep(1.-msaa,1.+msaa,r2);
 vec3 scatter;
 float alpha;
 if(phase<.5){
   // An air inclusion submerged in water: a reflective critical-angle rim and
   // a darker transmitted centre. Unresolved bubbles integrate to soft scatter.
   float rim=smoothstep(.38,.78,r2)*(1.-smoothstep(.86,1.1,r2));
   float facing=max(0.,1.-dot(uv+vec2(.30,-.38),uv+vec2(.30,-.38))*2.6);
   float gain=mix(.54,.22+.70*rim+.29*facing,clamp((footprint-.75)*.85,0.,1.));
   float immersed=smoothstep(-.07,.034,depth);
   alpha=mask*coverage*gain*immersed*exp(-max(depth,0.)*2.0);
   scatter=mix(vec3(.88,.96,.95),vec3(.45,.70,.70),smoothstep(.025,.59,depth));
 } else {
   // A translucent raft of capillary bubbles. Sample irregular soap-film
   // lamellae only when they cover multiple pixels; integrate them otherwise.
   vec2 domain=uv*vec2(3.4,1.5)+vec2(seed*.73,seed*.21);
   float best=9.,second=9.;vec2 cell=floor(domain),f=fract(domain);
   if(footprint>1.5){
     for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
       vec2 g=vec2(i,j),d=g+.16+.68*hashCell(cell+g)-f;float m=dot(d,d);
       if(m<best){second=best;best=m;}else{second=min(second,m);}
     }
   }
   float edge=sqrt(second)-sqrt(best);
   float line=1.-smoothstep(.025,.125+min(.24,.24/max(footprint,1.)),edge);
   float resolved=smoothstep(1.5,4.4,footprint);
   float lace=mix(.59,.13+.87*line,resolved);
   // Air concentrates in thin interconnected rafts. A sparse, splitting band
   // leaves open water through larger patches and avoids the appearance of a
   // circular paint stamp. Below a pixel use integrated area coverage instead.
   float axis=.24*sin(uv.x*3.1+seed)+.12*sin(uv.x*6.0+seed*1.53);
   float branch=axis+.48*sin(uv.x*1.9+seed*.94);
   float dist=min(abs(uv.y-axis),.12+abs(uv.y-branch));
   float widthAA=clamp(fwidth(dist),.035,.48);
   float band=1.-smoothstep(.17-widthAA*.35,.23+widthAA*.6,dist);
   float packing=mix(.53,.13+.87*band,smoothstep(.82,2.65,footprint));
   float taper=1.-smoothstep(.48,1.065,r2);
   float visibility=exp(-max(depth-.024,0.)*7.2)*(1.-smoothstep(.060,.14,-depth));
   alpha=coverage*visibility*mask*taper*lace*packing;
   scatter=mix(vec3(.94,.975,.94),vec3(.67,.81,.80),smoothstep(.01,.32,depth));
 }
 alpha*=entryAge*smoothstep(.18,.60,wd.a);
 if(alpha<.006)discard;
 if(lightMode==1)scatter*=vec3(.62,.73,.78);
 if(lightMode==2)scatter*=vec3(1.,.95,.79);
 color=vec4(scatter,min(.86,alpha));
}`;

function program(gl){
 const p=gl.createProgram();const shaders=[];
 for(const [type,source] of [[gl.VERTEX_SHADER,vert],[gl.FRAGMENT_SHADER,frag]]){
   let s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);
   if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));
   shaders.push(s);gl.attachShader(p,s);
 }
 gl.linkProgram(p);for(const s of shaders)gl.deleteShader(s);
 if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;
}

export class Whitewater {
 constructor(gl=null){
   this.gl=gl;
   this.vertices=new Float32Array(MAX*STRIDE);
   this.age=new Float32Array(MAX);this.life=new Float32Array(MAX);this.buoyancy=new Float32Array(MAX);this.airMass=new Float32Array(MAX);
   this.counts=new Uint16Array(CELLS);this.peak=new Float32Array(CELLS);this.air=new Float32Array(CELLS);
   this.fieldX=new Float32Array(CELLS);this.fieldY=new Float32Array(CELLS);this.fieldZ=new Float32Array(CELLS);
   this.surface=new Float32Array(COLS);this.h=new Float32Array(COLS);this.u=new Float32Array(COLS);this.v=new Float32Array(COLS);this.w=new Float32Array(COLS);
   this.seedAir=new Float32Array(COLS);this.ridge=new Float32Array(COLS);this.debt=new Float32Array(COLS);
   this.cloud=new Float32Array(AX*AY*AZ);this.encoded=new Uint8Array(this.cloud.length);
   this.reset();
   if(!gl)return;
   this.airTexture=gl.createTexture();gl.bindTexture(gl.TEXTURE_3D,this.airTexture);
   for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_3D,k,gl.LINEAR);
   for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(gl.TEXTURE_3D,k,gl.CLAMP_TO_EDGE);
   gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,AX,AY,AZ,0,gl.RED,gl.UNSIGNED_BYTE,this.encoded);
   this.shader=program(gl);this.vao=gl.createVertexArray();this.buffer=gl.createBuffer();
   gl.bindVertexArray(this.vao);gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferData(gl.ARRAY_BUFFER,this.vertices.byteLength,gl.DYNAMIC_DRAW);
   for(let i=0;i<4;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,STRIDE*4,i*16);}
   gl.bindVertexArray(null);this.uniforms={};
   for(const k of ['viewMat','projection','outSize','blendFrames','waterDepth','sceneDepth','depthOrigin','floatDepth','lightMode'])this.uniforms[k]=gl.getUniformLocation(this.shader,k);
   gl.useProgram(this.shader);gl.uniform1i(this.uniforms.waterDepth,0);gl.uniform1i(this.uniforms.sceneDepth,1);
 }
 reset(){
   this.count=0;this.sourceCount=-1;this.previousTime=-1;this.stepDt=.025;this.state=0x97485aac;
   // Stratified emission phase keeps separate source cells from releasing a
   // synchronized burst when the first incident crest crosses the threshold.
   for(let j=0;j<COLS;j++)this.debt[j]=this.random();
   this.encoded.fill(0);this.dirty=true;this.textureDirty=true;this.totalFoam=0;this.totalBubbles=0;
 }
 random(){let x=this.state;x^=x<<13;x^=x>>>17;x^=x<<5;this.state=x;return(x>>>0)/4294967296;}
 get entrainmentTexture(){
   if(this.gl && this.textureDirty){const gl=this.gl;gl.bindTexture(gl.TEXTURE_3D,this.airTexture);gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,0,AX,AY,AZ,gl.RED,gl.UNSIGNED_BYTE,this.encoded);this.textureDirty=false;}
   return this.airTexture;
 }
 coupleSpray(spray){
   spray.onReentry=(x,y,z,vx,vy,vz,r)=>this.captureSpray(x,y,z,vx,vy,vz,r);
 }
 captureSpray(x,y,z,vx,vy,vz,r){
   // Only sufficiently energetic reentry traps a fine bubble. The normal
   // impact Weber number compares inertia with water's surface tension.
   const weber=1000*vy*vy*(2*r)/.072;
   if(weber<75 || vy>=0 || this.count>=MAX)return;
   const strength=sat((weber-75)/700),speed=Math.hypot(vx,vz);
   const dirX=speed>.01?vx/speed:1,dirZ=speed>.01?vz/speed:0;
   const phase=this.count;
   this.add(x,Math.max(.015,y-r*(.9+strength)),z,false,dirX,dirZ,strength,.04+.14*strength);
   this.vertices[phase*STRIDE+7]=r*(.20+.11*strength);
   this.life[phase]=.32+.70*strength;
   if(strength>.45 && this.count<MAX){
     const i=this.count;this.add(x,y+.002,z,true,dirX,dirZ,strength,.03);
     this.vertices[i*STRIDE+7]=r*(1.3+.7*strength);
     this.vertices[i*STRIDE+13]=.38;this.life[i]=.23+.40*strength;
   }
 }
 applySnapshot(snapshot){
   this.count=snapshot.foamCount;this.previousTime=snapshot.time;this.stepDt=snapshot.stepDt;
   this.totalFoam=snapshot.totalFoam;this.totalBubbles=snapshot.totalBubbles;
   const gl=this.gl;
   if(!gl){this.encoded.set(snapshot.air);this.vertices.set(snapshot.foamVertices);return;}
   gl.bindTexture(gl.TEXTURE_3D,this.airTexture);
   gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,0,AX,AY,AZ,gl.RED,gl.UNSIGNED_BYTE,snapshot.air);
   if(this.count){gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,snapshot.foamVertices);}
   this.textureDirty=false;this.dirty=false;
 }
 buildField(p,old,n,r,dt){
   const counts=this.counts,u=this.fieldX,v=this.fieldY,w=this.fieldZ,peak=this.peak,air=this.air;
   counts.fill(0);u.fill(0);v.fill(0);w.fill(0);peak.fill(0);air.fill(0);
   const idt=dt>0 && old && old!==p?1/dt:0;
   for(let i=0;i<n*4;i+=4){
     const x=p[i],y=p[i+1],z=p[i+2],cx=bound(((x+2.6)/DX)|0,0,NX-1),cy=bound((y/DY)|0,0,NY-1),cz=bound(((z+1.4)/DZ)|0,0,NZ-1),j=cx+cy*NX+cz*PLANE;
     counts[j]++;peak[j]=Math.max(peak[j],y);air[j]=Math.max(air[j],p[i+3]);
     if(idt){const a=(x-old[i])*idt,b=(y-old[i+1])*idt,c=(z-old[i+2])*idt;if(a*a+b*b+c*c<90){u[j]+=a;v[j]+=b;w[j]+=c;}}
   }
   const minMass=Math.max(1,Math.round(.16*DX*DY*DZ/(r/.83)**3));
   for(let j=0;j<CELLS;j++)if(counts[j]){const inv=1/counts[j];u[j]*=inv;v[j]*=inv;w[j]*=inv;}
   for(let z=0;z<NZ;z++)for(let x=0;x<NX;x++){
     const col=x+z*NX,base=x+z*PLANE;let top=0,gap=0;
     for(let y=0;y<NY;y++){
       if(counts[base+y*NX]>=minMass){top=y;gap=0;}else if(++gap>1)break;
     }
     const j=base+top*NX,below=Math.max(base,j-NX),above=Math.min(base+(NY-1)*NX,j+NX);
     this.surface[col]=peak[j]+r*.49;
     this.u[col]=u[j]*.70+u[below]*.30;this.w[col]=w[j]*.70+w[below]*.30;
     this.v[col]=Math.min(v[j],counts[above]?v[above]:v[j]);
     this.seedAir[col]=Math.max(air[j],.60*air[below],.68*air[above]);
   }
   const s=this.surface;
   for(let z=0;z<NZ;z++)for(let x=0;x<NX;x++){
     const j=x+z*NX,left=x?j-1:j,right=x+1<NX?j+1:j,back=z?j-NX:j,front=z+1<NZ?j+NX:j;
     this.h[j]=s[j]*.57+.1075*(s[left]+s[right]+s[back]+s[front]);
     this.ridge[j]=Math.max(0,s[j]-.25*(s[left]+s[right]+s[back]+s[front]));
   }
 }
 add(x,y,z,foam,dirX,dirZ,power,airLoad,initial=false){
   if(this.count>=MAX)return;
   const i=this.count++,j=i*STRIDE,q=this.vertices;
   q[j]=q[j+4]=x;q[j+1]=q[j+5]=y;q[j+2]=q[j+6]=z;q[j+3]=foam?1:0;
   const t=this.random();q[j+7]=foam?(.012+.037*t*t)*(.84+.26*power):.0021+.0058*t*t;
   const len=Math.sqrt(dirX*dirX+dirZ*dirZ)||1;q[j+8]=dirX/len;q[j+9]=dirZ/len;q[j+10]=q[j+11]=0;
   q[j+12]=foam?.23+.44*this.random():1;q[j+13]=foam?.50+.41*this.random():.45+.45*this.random();
   q[j+14]=this.random()*57.3;q[j+15]=initial?.71:0;
   this.life[i]=foam?.8+2.10*this.random():.56+1.50*this.random();this.age[i]=initial?this.life[i]*(.12+.29*this.random()):0;
   this.buoyancy[i]=.065+.19*t;this.airMass[i]=airLoad;
   if(foam)this.totalFoam++;else this.totalBubbles++;
 }
 remove(i){const k=--this.count;if(k===i)return;this.vertices.copyWithin(i*STRIDE,k*STRIDE,(k+1)*STRIDE);this.life[i]=this.life[k];this.age[i]=this.age[k];this.buoyancy[i]=this.buoyancy[k];this.airMass[i]=this.airMass[k];}
 seedSources(dt,initial){
   const h=this.h,u=this.u,w=this.w;
   for(let z=0;z<NZ;z++)for(let x=0;x<NX;x++){
     const j=x+z*NX,l=x?j-1:j,r=x+1<NX?j+1:j,b=z?j-NX:j,f=z+1<NZ?j+NX:j;
     const sx=(h[r]-h[l])*.5/DX,sz=(h[f]-h[b])*.5/DZ;
     const ux=u[j],uz=w[j],vx=(u[r]-u[l])*.5/DX,vz=(w[f]-w[b])*.5/DZ;
     const speed=Math.sqrt(ux*ux+uz*uz),compression=Math.max(0,-vx-vz);
     const slope=Math.sqrt(sx*sx+sz*sz),down=Math.max(0,-this.v[j]);
     const downFace=Math.max(0,-ux*sx-uz*sz);
     const contact=sat(compression*.31+this.ridge[j]*3.4+downFace*.27);
     const impact=sat((down-.50)*.80)*sat((speed+down-1.05)*.77)*(.22+.78*contact);
     const breakage=sat((slope-.23)*.99)*sat((speed-.59)*.83)*(.17+.83*contact)*(.19+.81*sat(downFace*1.12));
     const aerated=this.seedAir[j];
     const source=initial?sat((aerated-.16)*2.85):sat(impact+breakage+sat((aerated-.19)*2.55)*(.17+.83*sat(speed*.56+compression*.14))-.085);
     if(!source)continue;
     // Emit correlated strips along a crest or impact front. A strip releases
     // independent packets subsequently stretched and dispersed by the liquid.
     const rate=initial?source*2.25:source*dt*8.3;
     this.debt[j]+=rate;
     let groups=Math.floor(this.debt[j]);this.debt[j]-=groups;
     for(let g=0;g<groups;g++){
       const px=(x+.16+.68*this.random())*DX-2.6,pz=(z+.16+.68*this.random())*DZ-1.4;
       const t=this.random()*6.28,normal=Math.max(.001,slope);
       let ax=-sz/normal,az=sx/normal;
       if(slope<.099){ax=Math.cos(t);az=Math.sin(t);}
       // Stretch toward the local strain axis, with intersecting lamellae rather than parallel brushstrokes.
       const steer=(this.random()-.50)*1.15,tc=Math.cos(steer),ts=Math.sin(steer),dx=ax*tc-az*ts,dz=ax*ts+az*tc;
       const length=.090+.190*this.random(),amount=3+Math.floor(4.0*source+this.random()*2);
       for(let k=0;k<amount;k++){
         const along=(this.random()-.5)*length,side=(this.random()-.5)*.032;
         const fx=bound(px+along*dx-side*dz,-2.57,2.57),fz=bound(pz+along*dz+side*dx,-1.37,1.37);
         const fy=h[j]+bound(sx*(fx-(x+.5)*DX+2.6)+sz*(fz-(z+.5)*DZ+1.4),-.12,.12);
         // Crest tearing produces mostly floating bubbles. Large air volumes
         // require downward impingement; a steep rising face alone cannot dye
         // the water column white.
         const foam=this.random()<(.85-.56*impact-.11*contact*sat(down-.4));
         const entrainedDepth=.018+(.032+.34*impact+.025*source)*this.random()**1.35;
         const airLoad=.10+.90*impact;
         this.add(fx,Math.max(.032,fy+(foam?.003:-entrainedDepth)),fz,foam,dx,dz,source,airLoad,initial);
       }
     }
   }
 }
 transport(dt){
   const q=this.vertices,h=this.h,u=this.u,w=this.w,cloud=this.cloud;cloud.fill(0);
   for(let i=0;i<this.count;){
     const j=i*STRIDE;let x=q[j],y=q[j+1],z=q[j+2],foam=q[j+3]>.5;
     this.age[i]+=dt;
     if(this.age[i]>this.life[i]){this.remove(i);continue;}
     q[j+4]=x;q[j+5]=y;q[j+6]=z;
     const px=bound((x+2.6)/DX-.5,0,NX-1.00001),pz=bound((z+1.4)/DZ-.5,0,NZ-1.00001),cx=px|0,cz=pz|0;
     const fx=px-cx,fz=pz-cz,col=cx+cz*NX;
     const a=(1-fx)*(1-fz),b=fx*(1-fz),c=(1-fx)*fz,d=fx*fz;
     const surface=h[col]*a+h[col+1]*b+h[col+NX]*c+h[col+NX+1]*d;
     const hx=((1-fz)*(h[col+1]-h[col])+fz*(h[col+NX+1]-h[col+NX]))/DX;
     const hz=((1-fx)*(h[col+NX]-h[col])+fx*(h[col+NX+1]-h[col+1]))/DZ;
     const us=u[col]*a+u[col+1]*b+u[col+NX]*c+u[col+NX+1]*d;
     const ws=w[col]*a+w[col+1]*b+w[col+NX]*c+w[col+NX+1]*d;
     const down=this.v[col]*a+this.v[col+1]*b+this.v[col+NX]*c+this.v[col+NX+1]*d;
     // A plunging front can carry an existing foam patch beneath the interface.
     if(foam && dt && surface-y>.12 && down<-.48 && this.random()<.52){
       foam=false;q[j+3]=0;q[j+7]=.0027+.0043*this.random();q[j+12]=1;this.age[i]=0;this.life[i]=.85+.95*this.random();this.airMass[i]=.4+.35*sat(-down-1.1);this.totalBubbles++;
     }
     if(foam){
       const dx=us*dt,dz=ws*dt;
       x+=dx;z+=dz;y=surface+bound(hx*dx+hz*dz,-.11,.11)+.006;
       // Evolve the material tangent under the local 2D velocity gradient.
       const ax=q[j+8],az=q[j+9];
       let tx=ax+dt*(ax*(u[col+1]-u[col])/DX+az*(u[col+NX]-u[col])/DZ);
       let tz=az+dt*(ax*(w[col+1]-w[col])/DX+az*(w[col+NX]-w[col])/DZ);
       const len=Math.max(.0001,Math.sqrt(tx*tx+tz*tz));q[j+8]=tx/len;q[j+9]=tz/len;
       q[j+10]=bound(hx,-3,3);q[j+11]=bound(hz,-3,3);
       q[j+12]=bound(q[j+12]/Math.max(.90,Math.min(1.11,len)),.19,.85);
     }else{
       const py=bound(y/DY-.5,0,NY-1.00001),cy=py|0,fy=py-cy,cell=cx+cy*NX+cz*PLANE;
       let vx=0,vy=0,vz=0,weight=0;
       for(let k=0;k<2;k++)for(let l=0;l<2;l++)for(let n=0;n<2;n++){
         const m=cell+k*PLANE+l*NX+n;
         if(!this.counts[m])continue;
         const s=(k?fz:1-fz)*(l?fy:1-fy)*(n?fx:1-fx);
         vx+=s*this.fieldX[m];vy+=s*this.fieldY[m];vz+=s*this.fieldZ[m];weight+=s;
       }
       const iw=1/Math.max(.001,weight);
       x+=dt*(weight>.025?vx*iw:us);z+=dt*(weight>.025?vz*iw:ws);y+=dt*((weight>.025?vy*iw:0)+this.buoyancy[i]);
       if(dt && y>surface-.012){
         if(y-surface>.26 || this.random()<.29){this.remove(i);continue;}
         q[j+3]=1;q[j+7]=.009+.018*this.random();q[j+12]=.30+.33*this.random();this.age[i]=.05;this.life[i]=.48+1.1*this.random();y=surface+.004;this.totalFoam++;
       }else{
         // Deposit this parcel's unresolved bubble population into the same
         // volume sampled by the refracted light rays. Trilinear splats conserve
         // concentration when the fluid carries a parcel across voxel faces.
         const v=Math.max(0,.30*this.airMass[i]*(1-Math.max(0,this.age[i]/this.life[i]-.70)*2.8));
         // The fine grid retains narrow curtains and the clear channels
         // between them, even when both structures share a velocity voxel.
         const ax=bound((x+2.6)*(2/DX)-.5,0,AX-1.0001),ay=bound(y*(2/DY)-.5,0,AY-1.0001),az=bound((z+1.4)*(2/DZ)-.5,0,AZ-1.0001);
         const ix=ax|0,iy=ay|0,iz=az|0,base=ix+iy*AX+iz*AIR_PLANE;
         const sx=ax-ix,sy=ay-iy,sz=az-iz;
         const l=v*(1-sx)*(1-sz),m=v*sx*(1-sz),n=v*(1-sx)*sz,o=v*sx*sz;
         cloud[base]+=l*(1-sy);cloud[base+1]+=m*(1-sy);cloud[base+AX]+=l*sy;cloud[base+AX+1]+=m*sy;
         cloud[base+AIR_PLANE]+=n*(1-sy);cloud[base+AIR_PLANE+1]+=o*(1-sy);cloud[base+AIR_PLANE+AX]+=n*sy;cloud[base+AIR_PLANE+AX+1]+=o*sy;
       }
     }
     q[j]=bound(x,-2.582,2.582);q[j+1]=bound(y,.017,2.78);q[j+2]=bound(z,-1.382,1.382);
     q[j+15]=Math.min(1,.16+this.age[i]*9.0,Math.max(0,(this.life[i]-this.age[i])*3.6));i++;
   }
   const encoded=this.encoded;
   for(let k=0;k<cloud.length;k++)encoded[k]=cloud[k]>.001?Math.round(255*(1-1/(1+cloud[k]))):0;
 }
 update(p,old,n,r,time){
   if(!n||!p)return;
   if(time<this.previousTime || this.sourceCount!==n){this.reset();this.sourceCount=n;}
   const initial=this.previousTime<0;
   const dt=initial?0:time-this.previousTime;if(!initial && dt<1e-6)return;
   this.stepDt=dt||1/40;this.previousTime=time;
   this.buildField(p,old,n,r,dt);
   this.seedSources(Math.min(.085,dt),initial);
   this.transport(Math.min(.085,dt));
   this.dirty=true;this.textureDirty=true;
 }
 preroll(frames,current,n,r){
   this.reset();
   if(!frames?.length){this.update(current,current,n,r,0);return;}
   const origin=frames[0].time;let previous=null;
   for(const frame of frames){
     const p=frame.positions || (frame.buffer instanceof Float32Array?frame.buffer:new Float32Array(frame.buffer));
     if(p.length!==n*4)continue;
     this.update(p,previous||p,n,r,frame.time-origin);previous=p;
   }
   this.update(current,previous||current,n,r,-origin);
   this.previousTime=0;
   // At first presentation the actual preroll is already complete. Subsequent
   // output snapshots interpolate from their previous positions as usual.
   for(let i=0;i<this.count*STRIDE;i+=STRIDE){this.vertices[i+4]=this.vertices[i];this.vertices[i+5]=this.vertices[i+1];this.vertices[i+6]=this.vertices[i+2];}
 }
 render({width,height,view,proj,time,waterDepth,waterDepthOrigin=0,waterDepthFloat=false,sceneDepth,lightMode=0,outputFramebuffer=null}){
   const gl=this.gl;if(!gl||!waterDepth||!sceneDepth||!this.count)return;
   gl.bindFramebuffer(gl.FRAMEBUFFER,outputFramebuffer);gl.viewport(0,0,width,height);gl.useProgram(this.shader);gl.bindVertexArray(this.vao);
   if(this.dirty){gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,this.vertices,0,this.count*STRIDE);this.dirty=false;}
   const u=this.uniforms;gl.uniform2f(u.outSize,width,height);gl.uniformMatrix4fv(u.viewMat,false,view);gl.uniformMatrix4fv(u.projection,false,proj);
   gl.uniform1f(u.blendFrames,sat(1+(time-this.previousTime)/Math.max(.0001,this.stepDt)));gl.uniform1f(u.depthOrigin,waterDepthOrigin);
   gl.uniform1i(u.floatDepth,waterDepthFloat?1:0);gl.uniform1i(u.lightMode,lightMode);
   gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,waterDepth);gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,sceneDepth);
   gl.disable(gl.DEPTH_TEST);gl.depthMask(false);gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
   gl.drawArrays(gl.POINTS,0,this.count);
   gl.disable(gl.BLEND);gl.depthMask(true);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
 }
 dispose(){const gl=this.gl;if(!gl)return;gl.deleteTexture(this.airTexture);gl.deleteProgram(this.shader);gl.deleteBuffer(this.buffer);gl.deleteVertexArray(this.vao);}
}
