import { environmentGLSL, glazingGLSL, studioBedGLSL } from './scene.js';
import { bindPhotographicEnvironment } from './environment-map.js';

// Float targets carry pre-multiplied depth, foam, and coverage. The baseline
// WebGL2 path decodes each fixed-point neighbor *before* interpolation. Linear
// filtering of packed bytes rounds the high digit and creates contour bands.
const depthCodec = `
uniform float fOrigin;
#ifdef FL_FLOAT_DEPTH
vec4 flEncode(float z, float foam) { return vec4(z-fOrigin,foam,0,1); }
vec3 flSample(highp sampler2D tex, vec2 uv) {
  vec4 s=texture(tex,uv);
  return vec3(fOrigin+s.r/max(s.a,.0001),s.g/max(s.a,.0001),s.a);
}
#else
vec4 flEncode(float z, float foam) {
  float q=clamp(floor((z-fOrigin)*4096.+.5),1.,65535.);
  return vec4(floor(q/256.)/255.,mod(q,256.)/255.,foam,1.);
}
vec3 flUnpack(vec4 s) {return vec3(dot(s.rg,vec2(15.9375,.062255859375)),s.b,s.a);}
vec3 flSample(highp sampler2D tex,vec2 uv) {
  ivec2 size=textureSize(tex,0), hi=size-1;
  vec2 tc=clamp(uv*vec2(size)-.5,vec2(0),vec2(hi));
  ivec2 a=ivec2(tc), b=min(a+1,hi); vec2 f=fract(tc);
  vec3 p=mix(flUnpack(texelFetch(tex,a,0)), flUnpack(texelFetch(tex,ivec2(b.x,a.y),0)),f.x);
  vec3 q=mix(flUnpack(texelFetch(tex,ivec2(a.x,b.y),0)),flUnpack(texelFetch(tex,b,0)),f.x);
  vec3 s=mix(p,q,f.y);
  return vec3(fOrigin+s.r/max(s.b,.0001),s.g/max(s.b,.0001),s.b);
}
#endif
`;

const fullscreenVert = `#version 300 es
precision highp float;
out vec2 fUv;
void main() {
  vec2 t = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  fUv = t;
  gl_Position = vec4(t * 2.0 - 1.0, 0.0, 1.0);
}`;

// A contiguous covariance atlas avoids one tiny primitive per particle. Every
// pixel reads exactly one marker, keeping adjacent fragment lanes productive.
// Results are reused between simulation ticks as the camera or blend changes.
const shapeFrag=`#version 300 es
precision highp float;
precision highp int;
uniform highp sampler3D fLiquid;
uniform bool fHasLiquid;
uniform float fSpacing;
uniform highp sampler2D fPositions;
layout(location=0) out vec4 shapeA;
layout(location=1) out vec4 shapeB;
layout(location=2) out vec4 centerShift;
const mat3 ident=mat3(1.);
void main(){
  vec3 shapeCenter=texelFetch(fPositions,ivec2(gl_FragCoord.xy),0).xyz;
  vec3 centerCorrection=vec3(0.);mat3 form=ident*1.18;float wet=1.,frontMarker=1.;
  if(fHasLiquid){
    vec3 domain=vec3(5.2,2.8,2.8), uv=(shapeCenter+vec3(2.6,0.,1.4))/domain;
    float span=max(fSpacing*1.56,1.08*domain.y/float(textureSize(fLiquid,0).y));
    float mass=0.,lowest=1.;vec3 moment=vec3(0.);mat3 second=mat3(0.);
    // Centred first and second density moments in a 3-D Gaussian window.
    // Clamping against a tank wall extends the fluid across that wall, so
    // only a genuine free surface changes the particle kernel there.
    for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
      vec3 q=vec3(x,y,z);
      float density=texture(fLiquid,uv+q*span/domain).r;
      lowest=min(lowest,density);
      float w=density*exp(-.63*dot(q,q));
      mass+=w;moment+=w*q;second+=w*outerProduct(q,q);
    }
    wet=mass/8.807;
    vec3 wallDist=vec3(2.6-abs(shapeCenter.x),min(shapeCenter.y,2.8-shapeCenter.y),1.4-abs(shapeCenter.z));
    if(min(wallDist.x,min(wallDist.y,wallDist.z))>1.70*fSpacing && wet>.80 && lowest>.40)frontMarker=0.;
    vec3 mu=moment/max(.0001,mass);
    mat3 C=(second/max(.0001,mass)-outerProduct(mu,mu))*1.938;
    // Closed-form extreme eigenvalues of symmetric C; use its positive
    // spectral polynomial to transport the *full* orientation tensor. No
    // eigenvector sign choices are shared between particles or timesteps.
    float q=(C[0][0]+C[1][1]+C[2][2])/3.;
    mat3 traceless=C-ident*q;
    float p=sqrt(max(0.,(dot(traceless[0],traceless[0])+dot(traceless[1],traceless[1])+dot(traceless[2],traceless[2]))/6.));
    float angle=acos(clamp(.5*determinant(traceless/max(p,.00001)),-1.,1.))/3.;
    float lmax=max(q+2.*p*cos(angle),.001), lmin=max(q+2.*p*cos(angle+2.0943951),0.);
    float anis=1.-clamp(lmin/lmax,0.,1.);
    float isolated=(1.-smoothstep(.08,.30,wet))*(1.-smoothstep(.47,.86,lmax));
    float radius=mix(1.16,1.67,smoothstep(.12,.70,anis));
    mat3 Cn=C/lmax, squared=Cn*Cn;
    form=radius*radius*(ident*.060+squared*squared*.940);
    // Pinhead droplets keep a round compact kernel, cords retain a long axis,
    // and two large in-plane eigenvalues produce a thin sheet.
    form=form*(1.-isolated)+ident*(.43*.43*isolated);
    centerCorrection=mu*(span/fSpacing)*mix(.18,.44,anis)*(1.-isolated);
    centerCorrection=clamp(centerCorrection,vec3(-.58),vec3(.58));
  }
  // Storage also works with core RGBA8 attachments. The SPD regularizer
  // exceeds maximum roundoff after decoding the six tensor components.
  shapeA=vec4(form[0][0],form[1][1],form[2][2],0.)*.25;
  shapeB=vec4(vec3(form[0][1],form[0][2],form[1][2])*.23+.5,wet);
  centerShift=vec4(.5+.65*centerCorrection,frontMarker);
}`;

const particleVert = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D fPrevious,fPositions;
uniform highp sampler2D fShapeA,fShapeB,fShift;
uniform mat4 fView, fProj;
uniform float fRadius, fBlend;
uniform bool fFrontOnly, fPointMode;
uniform vec2 fRasterSize;
flat out vec3 fCenter, fMetricDiagonal, fMetricCross;
flat out float fSpray, fInvAxesProduct;
void main() {
  int id=fPointMode?gl_VertexID:gl_InstanceID;
  int atlasW=textureSize(fShapeA,0).x;
  ivec2 ix=ivec2(id%atlasW,id/atlasW);
  vec4 p=mix(texelFetch(fPrevious,ix,0),texelFetch(fPositions,ix,0),fBlend);
  vec4 shift=texelFetch(fShift,ix,0);
  if(fFrontOnly && shift.w<.5){gl_Position=vec4(3.,3.,3.,1.);return;}
  vec3 s=texelFetch(fShapeA,ix,0).xyz*4.;
  vec3 v=(texelFetch(fShapeB,ix,0).xyz-.5)/.23;
  float spacing=fRadius/.83;
  p.xyz+=(shift.xyz-.5)*(spacing/.65);
  mat3 worldForm=mat3(s.x,v.x,v.y, v.x,s.y,v.z, v.y,v.z,s.z);
  mat3 basis=mat3(fView);
  mat3 form=(basis*worldForm*transpose(basis))*(spacing*spacing);
  mat3 metric=inverse(form);
  fMetricDiagonal=vec3(metric[0][0],metric[1][1],metric[2][2]);
  fMetricCross=vec3(metric[0][1],metric[0][2],metric[1][2]);
  fInvAxesProduct=inversesqrt(max(determinant(form),1e-16));
  vec3 c=(fView*vec4(p.xyz,1.)).xyz;
  fCenter=c;fSpray=clamp(p.w,0.,1.);
  // Exact extrema of the projected quadric: a plane through the eye tangent
  // to the ellipsoid gives one root for each end of its projected interval.
  // Clamping the footprint to the viewport also preserves partially visible
  // splats whose original centres lie outside the frustum.
  float z=-c.z,zz=form[2][2],den=z*z-zz;
  vec2 lo=vec2(-1.),hi=vec2(1.);
  if(z+sqrt(max(0.,zz))<.1){gl_Position=vec4(3.,3.,3.,1.);return;}
  if(den>.0001 && z>.1){
    vec2 cz=vec2(form[0][2],form[1][2]);
    vec2 centre=(c.xy*z+cz)/den;
    vec2 axis=sqrt(max(vec2(0.),den*vec2(form[0][0],form[1][1])+c.xy*c.xy*zz+2.*z*c.xy*cz+cz*cz))/den;
    vec2 focal=vec2(fProj[0][0],fProj[1][1]), jitter=vec2(fProj[2][0],fProj[2][1]);
    lo=max(vec2(-1.),(centre-axis)*focal-jitter-vec2(.00001));
    hi=min(vec2(1.),(centre+axis)*focal-jitter+vec2(.00001));
  }
  if(any(lessThan(hi,lo))){gl_Position=vec4(3.,3.,3.,1.);return;}
  if(fPointMode){
    vec2 extent=(hi-lo)*fRasterSize*.5;
    gl_PointSize=ceil(max(extent.x,extent.y))+1.;
    gl_Position=vec4((lo+hi)*.5,0.,1.);
  }else{
    vec2 corner=vec2(float(gl_VertexID&1),float(gl_VertexID>>1));
    gl_Position=vec4(mix(lo,hi,corner),0.,1.);
  }
}`;
const ellipsoidFn=`
flat in vec3 fCenter, fMetricDiagonal, fMetricCross;
flat in float fSpray, fInvAxesProduct;
uniform vec4 fRasterRay;
#define fRay vec3(gl_FragCoord.xy*fRasterRay.xy+fRasterRay.zw,-1.)
vec3 flMetric(vec3 v){
  return fMetricDiagonal*v+vec3(dot(fMetricCross.xy,v.yz),dot(fMetricCross.xz,v.xz),dot(fMetricCross.yz,v.xy));
}
vec3 flIntersect(){
  vec3 md=flMetric(fRay);
  float a=dot(fRay,md),mid=dot(fCenter,md)/a;
  vec3 closest=fCenter-mid*fRay;
  float h2=1.-dot(closest,flMetric(closest));
  if(h2<=0.)discard;
  float h=sqrt(h2/a);
  return vec3(mid-h,mid+h,h2);
}`;

const frontFrag = `#version 300 es
precision highp float;
${ellipsoidFn}
${depthCodec}
uniform mat4 fInvView, fProj;
uniform vec3 fEye;
out vec4 outDepth;
void main() {
  vec3 it = flIntersect();
  vec3 ray = mat3(fInvView) * fRay;
  vec3 invRay = sign(ray + vec3(1e-14))/max(abs(ray),vec3(1e-7));
  vec3 t0 = (vec3(-2.6,0.0,-1.4) - fEye) * invRay;
  vec3 t1 = (vec3(2.6,2.8,1.4) - fEye) * invRay;
  vec3 tLo = min(t0,t1), tHi = max(t0,t1);
  float entry = max(it.x,max(tLo.x,max(tLo.y,tLo.z)));
  if (entry >= min(it.y,min(tHi.x,min(tHi.y,tHi.z))) || entry < 0.1) discard;
  gl_FragDepth = 0.5 - 0.5 * fProj[2][2] + 0.5 * fProj[3][2] / entry;
  outDepth = flEncode(entry,fSpray);
}`;

const densityFrag = `#version 300 es
precision highp float;
${ellipsoidFn}
uniform float fVolume;
out vec4 outDensity;
void main() {
  vec3 it = flIntersect();
  // Line integral of a normalized, compact 3D Epanechnikov kernel. Each
  // particle contributes its rest volume, independent of reconstruction radius.
  float opticalLength=(1.25/3.14159265)*fVolume*fInvAxesProduct*(it.y-it.x)*length(fRay)*it.z;
  outDensity = vec4(opticalLength * 0.23, 0.0, 0.0, 0.0);
}`;

const smoothFrag = `#version 300 es
precision highp float;
in vec2 fUv;
uniform highp sampler2D fDepthTex, fThickness;
uniform vec2 fSize, fDirection;
uniform float fRadius, fFocalPixels, fSpan;
${depthCodec}
out vec4 outDepth;
void main() {
  vec3 c = flSample(fDepthTex,fUv);
  if (c.z < 0.5) { outDepth = vec4(0); return; }
  float th = texture(fThickness,fUv).r * 4.347826;
  float radiusPx = fRadius * fFocalPixels / c.x;
  float span = clamp(radiusPx * fSpan * mix(0.35, 1.0, smoothstep(0.02,0.32,th)), 0.65, 34.0);
  float rangeInv=1./(fRadius*mix(.93,1.78,smoothstep(.045,.32,th)));
  // Reconstruct fluctuations around a one-sided-limited tangent estimate.
  // This preserves the plane of a steep sheet where half a filter footprint
  // falls outside its silhouette, instead of eroding its front edge backward.
  vec2 stepUv=fDirection/fSize;
  vec3 lo=flSample(fDepthTex,fUv-stepUv), hi=flSample(fDepthTex,fUv+stepUv);
  float a=c.x-lo.x,b=hi.x-c.x;
  float slope=sign(a)*min(abs(a),abs(b))*step(0.,a*b);
  if(lo.z<.45)slope=b*step(.45,hi.z);
  if(hi.z<.45)slope=a*step(.45,lo.z);
  slope=clamp(slope,-fRadius*.28,fRadius*.28);
  vec2 stride = fDirection / fSize * (span / 5.0);
  float sumW = 1.0;
  vec2 sum = vec2(c.x,c.y);
  for(int i=-5; i<=5; i++) {
    if(i==0) continue;
    vec3 d = flSample(fDepthTex,fUv+float(i)*stride);
    float delta=d.x-c.x-slope*float(i)*span*.2;
    float range=delta*rangeInv;
    float w = exp2(-3.0*range*range - 0.098*float(i*i)) * smoothstep(0.02,0.9,d.z);
    sum += vec2(c.x+delta,d.y)*w;
    sumW += w;
  }
  outDepth = flEncode(sum.x/sumW, sum.y/sumW);
}`;

const volumeGLSL=`
uniform highp sampler3D fLiquid, fEntrained;
uniform bool fTraceVolume, fHasAir;
float flOccupancy(vec3 world) {
  return texture(fLiquid,(world+vec3(2.6,0.,1.4))/vec3(5.2,2.8,2.8)).r;
}
vec3 flInward(vec3 p,vec3 ray) {
  vec3 d=vec3(0.073,0,0);
  vec3 grad=vec3(flOccupancy(p+d.xyy)-flOccupancy(p-d.xyy),flOccupancy(p+d.yxy)-flOccupancy(p-d.yxy),flOccupancy(p+d.yyx)-flOccupancy(p-d.yyx));
  vec3 n=dot(grad,grad)>.0001?normalize(grad):-ray;
  return dot(n,ray)>0.?-n:n;
}
// Find the first inside-to-outside crossing, retaining the rear wall if all
// samples up to the tank boundary are wet. Hysteresis ignores sparse spray
// and tiny subcell particle-density fluctuations. Thin unresolved sheets use
// the optical kernel integral instead of collapsing to empty space.
bool flTrace(vec3 p,vec3 ray,float limit,out float distance,out bool wall) {
  float stepSize=max(.045,limit/27.5);
  float lastAt=0.,lastQ=flOccupancy(p);
  bool wet=lastQ>.43;
  for(int i=1;i<=28;i++) {
    float at=min(float(i)*stepSize,limit);
    float q=flOccupancy(p+ray*at);
    if(wet && q<.30 && lastQ>=.30) {
      float lo=lastAt, hi=at;
      // Bracketed refinement of the trilinearly reconstructed rear surface.
      for(int j=0;j<3;j++) {float m=.5*(lo+hi); if(flOccupancy(p+ray*m)>.30)lo=m; else hi=m;}
      distance=.5*(lo+hi);wall=false;return true;
    }
    wet=wet || q>.43;
    if(at>=limit-.0001)break;
    if(!wet && at>.30)break;
    lastAt=at;lastQ=q;
  }
  distance=limit;wall=true;return wet;
}
vec3 flBounds(vec3 p, vec3 t) {
  vec3 sg=sign(t+vec3(1e-15));
  vec3 edges=vec3(sg.x*2.6, t.y<0.0 ? 0.008 : 2.8, sg.z*1.4);
  return max(vec3(.001),(edges-p)*sg/max(abs(t),vec3(.0000001)));
}
vec3 flWallIn(vec3 bounds,vec3 dir) {
  if(bounds.y<=min(bounds.x,bounds.z))return vec3(0.,-sign(dir.y),0.);
  return bounds.x<bounds.z?vec3(-sign(dir.x),0,0):vec3(0,0,-sign(dir.z));
}`;

const finalFrag = `#version 300 es
precision highp float;
precision highp int;
in vec2 fUv;
uniform highp sampler2D fDepthTex,fThickness,fScene,fSceneZ,fCaustic;
uniform bool fHaveCaustic;
uniform vec2 fSize;
uniform mat4 fInvView, fProj, fView;
uniform vec3 fEye;
uniform float fRadius, fTime;
uniform int fLight;
uniform vec4 fGlassRect;
${depthCodec}
${environmentGLSL}
${studioBedGLSL}
${glazingGLSL}
${volumeGLSL}
out vec4 outColor;
vec3 flShadeProbe(vec3 at,vec3 incoming){
  return flumeProbeRadiance(at,normalize(at-uFlumeProbe.xyz),-incoming,fLight);
}
vec3 flLook(vec2 uv) { return vec3((uv*2.-1.+vec2(fProj[2][0],fProj[2][1]))/vec2(fProj[0][0],fProj[1][1]),-1.); }
vec2 flScreen(vec3 p) { vec4 q=fProj*fView*vec4(p,1); return q.xy/max(q.w,0.001)*0.5+0.5; }
float flEyeDepth(vec2 uv) { return fProj[3][2] / (texture(fSceneZ,uv).r * 2.0 - 1.0 + fProj[2][2]); }
vec3 flAces(vec3 c) { return pow(clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.0,1.0),vec3(1./2.2)); }
vec3 flUnmap(vec3 rgb) {
  vec3 y=pow(min(rgb,vec3(0.994)),vec3(2.2));
  vec3 a=2.51-2.43*y, b=0.03-0.59*y;
  return (-b + sqrt(b*b + 0.56*a*y))/(2.0*a);
}
// Reproject a finite point along the transmitted or reflected ray onto the
// opaque pass, rejecting samples in front of the optical interface. At room
// boundaries, blend to the continuous off-screen studio environment.
vec3 flLookup(vec3 target, vec3 d, vec3 p) {
  vec2 bedUv=(target.xz+vec2(2.6,1.4))/vec2(5.2,2.8);
  if(abs(target.y-.008)<.035 && min(bedUv.x,bedUv.y)>=-.0001 && max(bedUv.x,bedUv.y)<=1.0001){
    vec3 photon=fHaveCaustic?texture(fCaustic,clamp(bedUv,.001,.999)).rgb:vec3(.25,.28,1.);
    return flumeBedRadiance(target,-d,fLight,photon);
  }
  vec2 uv=flScreen(target),edge=min(uv,1.-uv);
  float visible=smoothstep(.001,.035,min(edge.x,edge.y));
  float sceneZ=flEyeDepth(clamp(uv,0.,1.));
  float targetZ=-(fView*vec4(target,1.)).z;
  float error=abs(sceneZ-targetZ);
  visible*=1.-smoothstep(.018+.003*targetZ,.13+.015*targetZ,error);
  vec3 receiver=flUnmap(texture(fScene,clamp(uv,0.,1.)).rgb);
  return mix(studioRadiance(p,d,fLight,1.35),receiver,visible);
}
// Resolve the optical slope below a marker spacing with three band-limited
// capillary-gravity modes. The coarse surface and its silhouette still come
// entirely from the FLIP markers. Angular frequencies use deep-water dispersion.
vec2 flShortWaves(vec2 p,float t,float radius,float steepness) {
  float footprint=max(length(dFdx(p)),length(dFdy(p)));
  vec2 d1=vec2(.885,.465), d2=vec2(-.515,.857), d3=vec2(.268,-.963);
  float swell=sin(dot(p,vec2(2.5,-1.4))-.9*t)*.60;
  float y=sin(dot(p,vec2(.7,3.8))+.5*t)*.72;
  float a=cos(dot(p,d1)*24.3-15.48*t+swell), b=cos(dot(p,d2)*36.9-19.13*t+y), c=cos(dot(p,d3)*51.1-22.61*t+swell-y);
  vec2 slopes=d1*(.022*a)*(1.-smoothstep(.70,2.65,footprint*24.3))
             +d2*(.019*b)*(1.-smoothstep(.70,2.65,footprint*36.9))
             +d3*(.011*c)*(1.-smoothstep(.70,2.65,footprint*51.1));
  return slopes * (.48+steepness*.78);
}
vec3 flPosition(vec2 uv, float z) { return flLook(uv)*z; }
vec3 flDerivative(vec2 uv, vec2 delta, vec3 p, float z) {
  vec3 lo=flSample(fDepthTex,uv-delta), hi=flSample(fDepthTex,uv+delta);
  vec3 a = p - flPosition(uv-delta,lo.x);
  vec3 b = flPosition(uv+delta,hi.x)-p;
  float e0 = abs(lo.x-z) + (1.0-lo.z)*3.0;
  float e1 = abs(hi.x-z) + (1.0-hi.z)*3.0;
  // Centered derivatives on a continuous sheet; one-sided at silhouettes.
  float average=1.-smoothstep(fRadius*.16,fRadius*.95,abs(e0-e1));
  vec3 deriv = mix(e0<e1?a:b, 0.5*(a+b), average);
  if(min(e0,e1)>fRadius*2.8) deriv = flPosition(uv+delta,z)-p;
  return deriv;
}
void main() {
  vec3 opaque=texture(fScene,fUv).rgb;
  if(any(lessThan(fUv,fGlassRect.xy))||any(greaterThan(fUv,fGlassRect.zw))){outColor=vec4(opaque,1.);return;}
  vec3 sd=flSample(fDepthTex,fUv);
  float opaqueDepth=flEyeDepth(fUv);
  if(sd.z<0.10 || sd.x>opaqueDepth+0.006) {
    vec3 d=mat3(fInvView)*flLook(fUv);
    vec3 glass=flumeGlazing(flUnmap(opaque),fEye,normalize(d),opaqueDepth*length(d),fLight);
    outColor=vec4(flAces(glass),1);return;
  }
  vec3 pv=flPosition(fUv,sd.x);
  vec3 p=(fInvView*vec4(pv,1)).xyz;
  float th=texture(fThickness,fUv).r*4.347826;
  float normalStep=1.25;
  vec3 dx=flDerivative(fUv,vec2(normalStep/fSize.x,0),pv,sd.x);
  vec3 dy=flDerivative(fUv,vec2(0,normalStep/fSize.y),pv,sd.x);
  vec2 dn=vec2(normalStep)/fSize;
  vec3 cornerA=flDerivative(fUv,dn,pv,sd.x),cornerB=flDerivative(fUv,vec2(dn.x,-dn.y),pv,sd.x);
  vec3 area=cross(dx,dy), diagonal=.5*cross(cornerB,cornerA);
  float orientationVariance=1.-clamp(dot(normalize(area),normalize(diagonal)),0.,1.);
  vec3 n=normalize(mat3(fInvView)*(area+diagonal));
  vec3 incident=normalize(p-fEye);
  if(dot(n,incident)>0.0)n=-n;
  if(fTraceVolume){
    // Filter high-frequency normal estimates across glancing folds using the
    // spatially continuous density normal only where it has a stable gradient.
    vec3 eps=vec3(.060,0,0);
    vec3 outward=vec3(flOccupancy(p-eps.xyy)-flOccupancy(p+eps.xyy),flOccupancy(p-eps.yxy)-flOccupancy(p+eps.yxy),flOccupancy(p-eps.yyx)-flOccupancy(p+eps.yyx));
    float strength=length(outward);outward/=max(strength,.00001);
    float confidence=smoothstep(.12,.43,strength)*smoothstep(.04,.62,dot(outward,-incident))*smoothstep(-.14,.72,dot(n,outward));
    n=normalize(mix(n,outward,confidence*(.12+.33*sqrt(orientationVariance))));
  }
  // The glass meniscus terminates at a plane. Resolve its normal analytically
  // since an almost-coplanar particle layer cannot encode it accurately.
  vec2 walls=vec2(2.6,1.4)-abs(p.xz);
  vec3 wall=walls.x<walls.y?vec3(sign(p.x),0,0):vec3(0,0,sign(p.z));
  float seal=(1.-smoothstep(fRadius*0.035, fRadius*0.34, min(walls.x,walls.y))) * smoothstep(0.05,0.55,dot(wall,-incident));
  n=normalize(mix(n,wall,seal*0.98));
  vec2 shortWaves=flShortWaves(p.xz+p.y*vec2(.15,-.10),fTime,fRadius,1.-abs(n.y));
  vec3 deltaN=vec3(shortWaves.x,0.,shortWaves.y);
  n=normalize(n-(deltaN-n*dot(n,deltaN))*(1.-seal)*smoothstep(.05,.3,th));
  float nv=clamp(dot(n,-incident),0.001,1.0);
  vec3 r=reflect(incident,n), t=refract(incident,n,1./1.333);
  // Unpolarized dielectric Fresnel for the air-water boundary, including the
  // steep grazing-angle rise and different s/p-polarized contributions.
  float cost=-dot(t,n);
  float rs=(nv-1.333*cost)/(nv+1.333*cost);
  float rp=(1.333*nv-cost)/(1.333*nv+cost);
  float fres=0.5*(rs*rs+rp*rp);
  float specFootprint=max(length(dFdx(r)),length(dFdy(r)));
  float footprint=max(specFootprint,sqrt(orientationVariance)*.58);
  float reflectionLod=clamp(log2(max(1.,footprint*81.5)),1.08,5.2);
  vec3 reflected=studioRadiance(p,r,fLight,reflectionLod);
  float reflectedLimit=1e15;
  if(r.y < -0.012) {
    float travel=max((0.008-p.y)/r.y,0.0);
    vec3 q=p+r*travel;
    float inTank=(1.-smoothstep(2.55,2.67,abs(q.x)))*(1.-smoothstep(1.36,1.48,abs(q.z)));
    if(inTank>.5)reflectedLimit=travel;
    vec3 reflectedBed=flLookup(q,r,p)*exp(-vec3(.70,.27,.18)*travel);
    reflected=mix(reflected,reflectedBed,inTank*smoothstep(0.03,.24,-r.y));
  }
  if(uFlumeProbe.w>0.){
    float hit=flumeProbeHit(p,r);
    if(hit<reflectedLimit)reflected=flShadeProbe(p+r*hit,r);
  }
  vec3 bounds=flBounds(p,t);
  float boundary=max(.009,min(bounds.x,min(bounds.y,bounds.z)));
  float thinPath=max(th*nv/max(cost,.25), 0.008);
  float dense=smoothstep(0.12,0.55,th);
  float path=clamp(mix(min(boundary,thinPath*1.13),min(boundary,thinPath*1.30+0.17),dense),.008,5.4);
  bool reachedWall=boundary<path+.14;
  bool tracked=false;
  if(fTraceVolume) {
    float z;bool wall;
    tracked=flTrace(p,t,boundary,z,wall);
    if(tracked){path=z;reachedWall=wall;}
  }
  // The simulation excludes markers from inside the rigid probe. The finite
  // density grid therefore places its liquid isosurface slightly ahead of
  // the solid. Bridge at most one voxel of this unresolved contact layer.
  float probeT=flumeProbeHit(p,t);
  float contactTolerance=min(.115,.045+fRadius*.8);
  bool hitsProbe=probeT<min(boundary+.003,path+contactTolerance);
  if(hitsProbe)path=probeT;
  vec3 exitP=p+t*path;
  bool hitsBed=reachedWall && bounds.y<=min(bounds.x,bounds.z) && t.y<0.;
  vec3 exitDir=t;
  float internal=0.;
  vec3 interiorReflection=vec3(0.);
  if (!hitsProbe && !hitsBed && (tracked || reachedWall)) {
    vec3 exitN=reachedWall?flWallIn(bounds,t):flInward(exitP,t);
    float cosIn=clamp(-dot(t,exitN),0.0,1.0);
    vec3 reflectedIn=reflect(t,exitN);
    exitDir=refract(t,exitN,1.333);
    if(dot(exitDir,exitDir)<.01)internal=1.;
    else{
      // Exact glass-side Fresnel tends continuously to one at the critical
      // angle. Schlick in the incident cosine leaves a visible intensity jump.
      float cosOut=clamp(-dot(exitDir,exitN),.00001,1.);
      vec2 terms=vec2(1.333*cosIn-cosOut,cosIn-1.333*cosOut)/vec2(1.333*cosIn+cosOut,cosIn+1.333*cosOut);
      internal=.5*dot(terms,terms);
    }
    // One interior reflection. Intersect the tank walls and resolve one more
    // free surface for total internal reflection; partially reflected energy
    // uses the room and the enamel floor as its finite receivers.
    if(internal>.001) {
      vec3 start=clamp(exitP+reflectedIn*.013,vec3(-2.598,.011,-1.398),vec3(2.598,2.795,1.398));
      vec3 b2=flBounds(start,reflectedIn);
      float d2=min(b2.x,min(b2.y,b2.z));bool secondWall=true;
      if(fTraceVolume && internal>.075){float travel; bool wall2;if(flTrace(start,reflectedIn,d2,travel,wall2)){d2=travel;secondWall=wall2;}}
      float secondProbe=flumeProbeHit(start,reflectedIn);
      bool hitsSecondProbe=secondProbe<min(min(b2.x,min(b2.y,b2.z))+.003,d2+contactTolerance);
      if(hitsSecondProbe)d2=secondProbe;
      vec3 q=start+reflectedIn*d2;
      if(hitsSecondProbe)interiorReflection=flShadeProbe(q,reflectedIn);
      else if(secondWall && b2.y<=min(b2.x,b2.z) && reflectedIn.y<0.) {
        interiorReflection=flLookup(q,reflectedIn,p);
      }else{
        vec3 secondN=secondWall?flWallIn(b2,reflectedIn):flInward(q,reflectedIn);
        vec3 out2=refract(reflectedIn,secondN,1.333);
        if(dot(out2,out2)<.01)out2=reflect(reflectedIn,secondN);
        interiorReflection=studioRadiance(q,out2,fLight,1.45);
        float distantProbe=flumeProbeHit(q,out2);
        if(distantProbe<20.)interiorReflection=flShadeProbe(q+out2*distantProbe,out2);
      }
      interiorReflection*=exp(-vec3(.53,.145,.106)*d2);
    }
    if(internal>.999)exitDir=reflectedIn;
  } else if (!hitsProbe && !hitsBed) {
    exitDir=normalize(mix(incident,t,dense*.68));
  }
  vec3 transmitted;
  float dryLimit=20.;
  if(hitsProbe)transmitted=flShadeProbe(exitP,t);
  else if(hitsBed)transmitted=flLookup(p+t*boundary,t,p);
  else if(exitDir.y>=-.008)transmitted=studioRadiance(exitP,exitDir,fLight,1.35);
  else{
    float floorDist=max((.009-exitP.y)/exitDir.y,0.);
    vec3 floorPoint=exitP+exitDir*floorDist;
    bool onBed=abs(floorPoint.x)<2.6 && abs(floorPoint.z)<1.4;
    if(!onBed)floorDist=max((-.495-exitP.y)/exitDir.y,0.);
    dryLimit=min(floorDist,20.);
    transmitted=flLookup(exitP+exitDir*dryLimit,exitDir,p);
  }
  if(!hitsProbe && !hitsBed && uFlumeProbe.w>0.){
    float dryProbe=flumeProbeHit(exitP,exitDir);
    if(dryProbe<dryLimit)transmitted=flShadeProbe(exitP+exitDir*dryProbe,exitDir);
  }
  transmitted=mix(transmitted,interiorReflection,internal);
  vec3 absorption=vec3(0.57,0.145,0.106);
  vec3 trans=exp(-absorption*path);
  vec3 scatter=fLight==1 ? vec3(0.008,0.062,0.083) : fLight==2 ? vec3(0.024,0.105,0.105) : vec3(0.011,0.062,0.076);
  vec3 throughWater=transmitted*trans+scatter*(1.-trans);
  if(fHasAir){
    float opticalAir=0.;
    // Fixed midpoint quadrature. Values come from advected bubble carriers,
    // giving persistent local scattering without a frame-varying noise mask.
    for(int j=0;j<6;j++){
      vec3 at=p+t*(path*(float(j)+.5)/6.);
      vec3 uv=clamp((at+vec3(2.6,0.,1.4))/vec3(5.2,2.8,2.8),0.,1.);
      opticalAir+=texture(fEntrained,uv).r;
    }
    float extinction=1.-exp(-4.6*path*opticalAir/6.);
    vec3 airLight=fLight==1?vec3(.33,.49,.52):vec3(.72,.89,.94);
    throughWater=mix(throughWater,airLight*exp(-vec3(.20,.09,.068)*path*.5),extinction);
  }
  vec3 radiance=mix(throughWater,reflected,fres);
  // Bubbles and foam are both carried by explicit air tracers. A marker's
  // turbulence indicator alone cannot determine a white surface albedo.
  radiance=flumeGlazing(radiance,fEye,incident,length(p-fEye),fLight);
  outColor=vec4(mix(opaque,flAces(max(radiance,vec3(0.0))),smoothstep(0.10,0.85,sd.z)),1);
}`;

function makePass(gl, vertexSource, fragmentSource) {
  const shaders=[];
  const program=gl.createProgram();
  for (const [stage, source] of [[gl.VERTEX_SHADER,vertexSource], [gl.FRAGMENT_SHADER,fragmentSource]]) {
    const shader=gl.createShader(stage);
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    shaders.push(shader);
  }
  gl.linkProgram(program);
  const linked=gl.getProgramParameter(program,gl.LINK_STATUS);
  const reason=linked?'':shaders.map(s=>gl.getShaderInfoLog(s)).join('\n')+gl.getProgramInfoLog(program);
  for(const shader of shaders) gl.deleteShader(shader);
  if(!linked) { gl.deleteProgram(program); throw new Error('Water shader: '+reason); }
  const uniforms={};
  for(let i=0;i<gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i++) {
    const name=gl.getActiveUniform(program,i).name;
    uniforms[name]=gl.getUniformLocation(program,name);
  }
  return {program, uniforms};
}

function target(gl, w, h, format, withDepth) {
  const texture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,format,w,h);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  const fbo=gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  let depth=null;
  if(withDepth) {
    depth=gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
    gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,w,h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
  }
  const complete=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
  if(!complete) {
    gl.deleteTexture(texture); gl.deleteFramebuffer(fbo); gl.deleteRenderbuffer(depth);
    if(format===gl.R16F) return target(gl,w,h,gl.RGBA8,withDepth);
    throw new Error('Water surface framebuffer unavailable');
  }
  return {texture,fbo,depth};
}

// Bounds of the glass and water in screen space. A box crossing the near
// plane conservatively covers the whole frame, allowing unrestricted orbit.
function projectedBounds(view,proj,top,xExtent=2.64,zExtent=1.44){
  let minX=1,minY=1,maxX=-1,maxY=-1,near=Infinity;
  for(const x of [-xExtent,xExtent])for(const y of [-.01,top])for(const z of [-zExtent,zExtent]){
    const depth=-(view[2]*x+view[6]*y+view[10]*z+view[14]);near=Math.min(near,depth);
    if(depth<=.10)continue;
    const sx=proj[0]*(view[0]*x+view[4]*y+view[8]*z+view[12])/depth-proj[8];
    const sy=proj[5]*(view[1]*x+view[5]*y+view[9]*z+view[13])/depth-proj[9];
    minX=Math.min(minX,sx);maxX=Math.max(maxX,sx);minY=Math.min(minY,sy);maxY=Math.max(maxY,sy);
  }
  return {near,uv:near<=.10?[0,0,1,1]:[minX*.5+.5,minY*.5+.5,maxX*.5+.5,maxY*.5+.5]};
}

export class FluidRenderer {
  constructor(gl) {
    this.gl=gl;
    this.floatDensity=!!gl.getExtension('EXT_color_buffer_float');
    this.floatDepth=this.floatDensity && !!gl.getExtension('OES_texture_float_linear');
    const depthShader=source=>this.floatDepth?source.replace('#version 300 es','#version 300 es\n#define FL_FLOAT_DEPTH 1'):source;
    this.shape=makePass(gl,fullscreenVert,shapeFrag);
    this.maxPointSize=gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
    this.shapeField=null; this.shapeSource=null;
    this.front=makePass(gl,particleVert,depthShader(frontFrag));
    this.density=makePass(gl,particleVert,densityFrag);
    this.smooth=makePass(gl,fullscreenVert,depthShader(smoothFrag));
    this.final=makePass(gl,fullscreenVert,depthShader(finalFrag));
    this.empty=gl.createVertexArray();
    this.slots=Array.from({length:2},()=>({texture:null,data:null,height:0,top:0}));
    this.targets=[];
    this.w=this.h=0;
    this.configureSamplers(this.shape,['fLiquid','fPositions']);
    for(const pass of [this.front,this.density]) this.configureSamplers(pass,['fShapeA','fShapeB','fShift','fPrevious','fPositions']);
    this.configureSamplers(this.smooth,['fDepthTex','fThickness']);
    this.configureSamplers(this.final,['fDepthTex','fThickness','fScene','fSceneZ','fLiquid','fEntrained','fCaustic']);
  }
  configureSamplers(pass, names) {
    const gl=this.gl;
    gl.useProgram(pass.program);
    for(let i=0;i<names.length;i++) gl.uniform1i(pass.uniforms[names[i]],i);
  }
  releaseTargets() {
    const gl=this.gl;
    for(const t of this.targets) {
      gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.texture);
      if(t.depth) gl.deleteRenderbuffer(t.depth);
    }
    this.targets=[];
  }
  resize(w,h) {
    if(this.w===w && this.h===h)return;
    this.releaseTargets();
    this.w=w; this.h=h;
    const gl=this.gl;
    // Unbind prior-frame samplers before allocating new textures.
    gl.activeTexture(gl.TEXTURE0);
    const depthFormat=this.floatDepth?gl.RGBA32F:gl.RGBA8;
    this.thicknessWidth=Math.max(2,Math.ceil(w*.58));this.thicknessHeight=Math.max(2,Math.ceil(h*.58));
    this.targets=[target(gl,w,h,depthFormat,true),target(gl,this.thicknessWidth,this.thicknessHeight,this.floatDensity?gl.R16F:gl.RGBA8,false),target(gl,w,h,depthFormat,false),target(gl,w,h,depthFormat,false)];
  }
  releaseShapeField(){
    if(!this.shapeField)return;
    for(const t of this.shapeField.textures)this.gl.deleteTexture(t);
    this.gl.deleteFramebuffer(this.shapeField.fbo);this.shapeField=null;
  }
  updateShapeField(positions,count,radius,volumeTexture,positionTexture){
    const gl=this.gl;
    if(this.shapeSource===positions && this.shapeVolume===volumeTexture)return;
    const width=256,height=Math.max(1,Math.ceil(count/width));
    if(!this.shapeField || this.shapeField.height!==height){
      this.releaseShapeField();
      const fbo=gl.createFramebuffer(),textures=[];
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      for(let i=0;i<3;i++){
        const tex=gl.createTexture();textures.push(tex);
        gl.bindTexture(gl.TEXTURE_2D,tex);
        gl.texStorage2D(gl.TEXTURE_2D,1,this.floatDensity?gl.RGBA16F:gl.RGBA8,width,height);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,tex,0);
      }
      gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Water covariance framebuffer unavailable');
      this.shapeField={fbo,textures,height};
    }else gl.bindFramebuffer(gl.FRAMEBUFFER,this.shapeField.fbo);
    gl.viewport(0,0,width,height);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
    gl.useProgram(this.shape.program);
    const u=this.shape.uniforms;
    gl.uniform1f(u.fSpacing,radius/.83);
    gl.uniform1i(u.fHasLiquid,volumeTexture?1:0);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_3D,volumeTexture);
    this.bindTexture(1,positionTexture);
    gl.drawArrays(gl.TRIANGLES,0,3);
    this.shapeSource=positions;this.shapeVolume=volumeTexture;
  }
  particleInputs(positions, previous, count) {
    const gl=this.gl;
    const wanted=[previous,positions], result=[];
    const width=256,height=Math.max(1,Math.ceil(count/width));
    for(let i=0;i<2;i++) {
      const data=wanted[i];
      let slot=this.slots.find(s=>s.data===data);
      if(!slot){
        slot=this.slots.find(s=>s.data!==wanted[1-i]);
        if(slot.height!==height){
          gl.deleteTexture(slot.texture);slot.texture=gl.createTexture();
          this.bindTexture(0,slot.texture);
          gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,width,height);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
          slot.height=height;
        }else this.bindTexture(0,slot.texture);
        const rows=Math.floor(count/width),tail=count-rows*width;
        if(rows)gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,rows,gl.RGBA,gl.FLOAT,data.subarray(0,rows*width*4));
        if(tail)gl.texSubImage2D(gl.TEXTURE_2D,0,0,rows,tail,1,gl.RGBA,gl.FLOAT,data.subarray(rows*width*4,count*4));
        let top=0;for(let j=1;j<count*4;j+=4)top=Math.max(top,data[j]);
        slot.top=top;slot.data=data;
      }
      result.push(slot);
    }
    return result;
  }
  bindTexture(unit,texture) {
    const gl=this.gl;
    gl.activeTexture(gl.TEXTURE0+unit); gl.bindTexture(gl.TEXTURE_2D,texture);
  }
  reconstruct({width,height,view,proj,invView,eye,positions,previousPositions=positions,blend=1,count,radius,quality='medium',volumeTexture=null}) {
    const gl=this.gl;
    const scale=quality==='low'?0.65:quality==='high'?1:0.85;
    this.resize(Math.max(2,Math.round(width*scale)),Math.max(2,Math.round(height*scale)));
    const [front,density,tmpA,tmpB]=this.targets;
    const origin=Math.max(0,Math.hypot(eye[0],eye[1]-0.65,eye[2])-4.7);
    gl.viewport(0,0,this.w,this.h);
    gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
    gl.disable(gl.DITHER); // Dithering packed depth digits corrupts normals.
    gl.colorMask(true,true,true,true);
    gl.bindVertexArray(this.empty);
    const slots=this.particleInputs(positions,previousPositions,count);
    this.updateShapeField(positions,count,radius,volumeTexture,slots[1].texture);
    const maxRadius=radius*2.15;
    const box=projectedBounds(view,proj,Math.min(2.82,Math.max(slots[0].top,slots[1].top)+maxRadius));
    this.bindTexture(3,slots[0].texture);this.bindTexture(4,slots[1].texture);
    this.shapeField.textures.forEach((t,i)=>this.bindTexture(i,t));
    gl.viewport(0,0,this.w,this.h);
    for(const [pass,out,isFront] of [[this.front,front,true],[this.density,density,false]]) {
      const u=pass.uniforms;
      gl.bindFramebuffer(gl.FRAMEBUFFER,out.fbo);
      gl.useProgram(pass.program);
      gl.uniformMatrix4fv(u.fProj,false,proj); gl.uniformMatrix4fv(u.fView,false,view);
      gl.uniform1f(u.fRadius,radius); gl.uniform1f(u.fBlend,blend);gl.uniform1i(u.fFrontOnly,isFront?1:0);
      const w=isFront?this.w:this.thicknessWidth,h=isFront?this.h:this.thicknessHeight;
      gl.viewport(0,0,w,h);
      // A single vertex suffices for a point footprint. Keep the full quad
      // path when a close camera can exceed the device's point-size limit.
      const maxSlope=Math.max(1/proj[0],1/proj[5]);
      const projectedDiameter=maxRadius*Math.max(w*proj[0],h*proj[5])*(1+maxSlope)/Math.max(.001,box.near-maxRadius)+2;
      const usePoints=projectedDiameter<this.maxPointSize;
      gl.uniform1i(u.fPointMode,usePoints?1:0);gl.uniform2f(u.fRasterSize,w,h);
      gl.uniform4f(u.fRasterRay,2/(w*proj[0]),2/(h*proj[5]),(-1+proj[8])/proj[0],(-1+proj[9])/proj[5]);
      gl.clearColor(0,0,0,0);
      if(isFront) {
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.clearDepth(1);
        gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
        gl.uniform3fv(u.fEye,eye); gl.uniformMatrix4fv(u.fInvView,false,invView); gl.uniform1f(u.fOrigin,origin);
      } else {
        gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE,gl.ONE);
        gl.uniform1f(u.fVolume,Math.pow(radius/0.83,3));
      }
      if(usePoints)gl.drawArrays(gl.POINTS,0,count);
      else gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
    }
    gl.disable(gl.BLEND); gl.viewport(0,0,this.w,this.h); gl.bindVertexArray(this.empty);
    this.bindTexture(1,density.texture);
    gl.useProgram(this.smooth.program);
    const su=this.smooth.uniforms;
    gl.uniform2f(su.fSize,this.w,this.h); gl.uniform1f(su.fRadius,radius);
    gl.uniform1f(su.fFocalPixels,this.h*proj[5]*.5); gl.uniform1f(su.fOrigin,origin);
    let source=front;
    const passes=quality==='low'?2:4;
    for(let i=0;i<passes;i++) {
      const dest=i%2===0?tmpA:tmpB;
      gl.bindFramebuffer(gl.FRAMEBUFFER,dest.fbo);
      this.bindTexture(0,source.texture);
      gl.uniform1f(su.fSpan,i<2?2.62:1.33);
      if(i<2) gl.uniform2f(su.fDirection,i===0?1:0,i===0?0:1);
      else gl.uniform2f(su.fDirection,0.70710678,i===2?0.70710678:-0.70710678);
      gl.drawArrays(gl.TRIANGLES,0,3);
      source=dest;
    }
    return {texture:source.texture,thicknessTexture:density.texture,width:this.w,height:this.h,origin,floatDepth:this.floatDepth};
  }
  render(params) {
    const {width,height,view,proj,invView,eye,radius,time=0,quality='medium',sceneTexture,sceneDepth,causticTexture=null,
      volumeTexture=null,entrainmentTexture=null,outputFramebuffer=null,lightMode=0,fastFront=null}=params;
    const gl=this.gl;
    const field=fastFront && fastFront.floatDepth===this.floatDepth?fastFront:this.reconstruct(params);
    gl.disable(gl.CULL_FACE);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);gl.depthMask(false);gl.colorMask(true,true,true,true);
    gl.bindVertexArray(this.empty);
    gl.bindFramebuffer(gl.FRAMEBUFFER,outputFramebuffer); gl.viewport(0,0,width,height);
    gl.useProgram(this.final.program);
    bindPhotographicEnvironment(gl,this.final.program);
    const fu=this.final.uniforms;
    const probe=params.probe??null;
    gl.uniform4f(fu.uFlumeProbe,probe?.x??0,probe?.y??0,probe?.z??0,probe?(probe.radius??.32):0);
    const glassRect=projectedBounds(view,proj,2.84).uv;
    gl.uniform4fv(fu.fGlassRect,glassRect);
    gl.uniform1f(fu.fOrigin,field.origin); gl.uniform2f(fu.fSize,field.width,field.height);
    gl.uniform3fv(fu.fEye,eye); gl.uniformMatrix4fv(fu.fInvView,false,invView);
    gl.uniformMatrix4fv(fu.fProj,false,proj); gl.uniformMatrix4fv(fu.fView,false,view);
    gl.uniform1f(fu.fRadius,radius); gl.uniform1f(fu.fTime,time); gl.uniform1i(fu.fLight,lightMode);
    this.bindTexture(0,field.texture); this.bindTexture(1,field.thicknessTexture); this.bindTexture(2,sceneTexture); this.bindTexture(3,sceneDepth);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_3D,volumeTexture);
    gl.uniform1i(fu.fTraceVolume,volumeTexture&&quality!=='low'?1:0);
    gl.activeTexture(gl.TEXTURE5);gl.bindTexture(gl.TEXTURE_3D,entrainmentTexture);gl.uniform1i(fu.fHasAir,entrainmentTexture?1:0);
    this.bindTexture(6,causticTexture);gl.uniform1i(fu.fHaveCaustic,causticTexture?1:0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    gl.bindVertexArray(null); gl.depthMask(true); gl.activeTexture(gl.TEXTURE0);
    return {waterDepth:field.texture,waterDepthOrigin:field.origin,waterDepthFloat:this.floatDepth};
  }
  dispose() {
    const gl=this.gl;
    this.releaseTargets();
    this.releaseShapeField();
    for(const pass of [this.shape,this.front,this.density,this.smooth,this.final]) gl.deleteProgram(pass.program);
    for(const slot of this.slots)gl.deleteTexture(slot.texture);
    gl.deleteVertexArray(this.empty);
  }
}
