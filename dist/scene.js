import {photographicGLSL, bindPhotographicEnvironment} from './environment-map.js';

// Photographic studio radiance in linear light. Directions are in world space.
export const environmentGLSL = `
${photographicGLSL}
vec3 environment(vec3 rd, int lightMode) {
  return photographicRadiance(normalize(rd),lightMode,.72);
}
`;

// Thin dielectric panes are applied after liquid shading, with the depth of
// the nearest opaque or liquid hit so reflections cannot cross foreground solids.
export const glazingGLSL = `
vec3 flumeGlazing(vec3 linearColor, vec3 eye, vec3 ray, float limitWorldT, int lightMode) {
  vec2 a=vec2(2.635,1.429);
  vec2 r=ray.xz;
  vec2 safe=mix(r,mix(vec2(-0.00001),vec2(0.00001),greaterThanEqual(r,vec2(0.))),lessThan(abs(r),vec2(.00001)));
  vec2 t1=(-a-eye.xz)/safe,t2=(a-eye.xz)/safe;
  vec2 lo=min(t1,t2),hi=max(t1,t2);
  float tNear=max(lo.x,lo.y);
  float tFar=min(hi.x,hi.y);
  if(tNear<=0.0 || tNear>=limitWorldT || tNear>=tFar) return linearColor;
  vec3 at=eye+tNear*ray;
  if(at.y<.006 || at.y>2.80) return linearColor;
  vec3 n=lo.x>lo.y?vec3(sign(at.x),0.,0.):vec3(0.,0.,sign(at.z));
  float c=max(dot(-ray,n),0.);
  float f=.042+(.958)*pow(1.-c,5.);
  // Two air/glass interfaces, with modest antireflection treatment.
  float F=1.34*f/(1.+f);
  vec3 reflected=studioRadiance(at,reflect(ray,n),lightMode,.62);
  // The laminated front and rear faces have a small lateral separation.
  // The discontinuity at a grazing angle is strongest along a bright mullion.
  if(c<.36){
    vec3 internalRay=refract(ray,n,.657);
    vec3 displaced=at+internalRay*(.022/max(.26,-dot(n,internalRay)));
    reflected=mix(reflected,studioRadiance(displaced,reflect(ray,n),lightMode,.98),.29);
  }
  vec3 T=exp(-vec3(.005,.0017,.0037)/max(c,.16));
  return mix(linearColor*T,reflected,F);
}
`;


export const studioBedGLSL=`
uniform vec4 uFlumeProbe;
float flumeProbeHit(vec3 origin,vec3 ray){
  if(uFlumeProbe.w<=.0001)return 1e20;
  vec3 oc=origin-uFlumeProbe.xyz;
  float b=dot(oc,ray);
  float h=b*b-dot(oc,oc)+uFlumeProbe.w*uFlumeProbe.w;
  if(h<0.)return 1e20;
  float d=sqrt(h);
  float nearT=-b-d;
  float farT=-b+d;
  return nearT>.00015?nearT:(farT>.00015?farT:1e20);
}
float flProbeSegment(vec2 p,vec2 a,vec2 b){
  vec2 edge=b-a;
  return length(p-a-edge*clamp(dot(p-a,edge)/dot(edge,edge),0.,1.));
}
vec3 flumeProbeRadiance(vec3 p,vec3 n,vec3 outgoing,int mode){
  vec3 v=normalize(outgoing),r=reflect(-v,n);
  float nv=max(dot(n,v),.001);
  vec2 uv=vec2(atan(n.x,n.z),asin(clamp(n.y,-1.,1.)));
  float aa=clamp(fwidth(uv.y),.002,.045);
  // Turned equator, opposing datum bands, calibrated angular scale.
  float gasket=1.-smoothstep(.070-aa,.070+aa,abs(uv.y));
  float steel=1.-smoothstep(.010,.016+aa,abs(abs(uv.y)-.091));
  float datum=1.-smoothstep(.009,.018+aa,abs(uv.y-.155));
  float divisions=abs(fract(uv.x*5.729578+.5)-.5);
  float ticks=(1.-smoothstep(.030,.072+.3*fwidth(uv.x),divisions))*
              (1.-smoothstep(.032,.052+aa,abs(uv.y-.188)));
  float diagnostic=max(datum,ticks*.93);
  float lathe=sin(n.y*820.)*(1.-smoothstep(.002,.008,fwidth(n.y)));
  vec3 diffuse=vec3(.555,.110,.020)*(.96+.037*lathe);
  diffuse=mix(diffuse,vec3(.019,.027,.029),gasket);
  diffuse=mix(diffuse,vec3(.38,.41,.38),steel);
  diffuse=mix(diffuse,vec3(.70,.63,.40),diagnostic*.90);
  // Serial "01" is engraved twice on the orange shell. Surface coordinates
  // follow the ball, including when the camera sees it through a curved crest.
  vec2 code=vec2(mod(uv.x+.42,3.14159)-.42,uv.y-.415);
  vec2 zero=abs(code-vec2(-.043,0.))-vec2(.041,.066);
  float glyph=abs(length(max(zero,0.))+min(max(zero.x,zero.y),0.)-.016);
  glyph=min(glyph,flProbeSegment(code,vec2(.084,-.086),vec2(.084,.083)));
  glyph=min(glyph,flProbeSegment(code,vec2(.045,.049),vec2(.084,.083)));
  float mark=1.-smoothstep(.006,.012+aa*.72,glyph);
  diffuse=mix(diffuse,vec3(.83,.77,.57),mark*.93);
  // Recessed polar service plug and driving slot. All markings remain within
  // the same spherical collision envelope.
  float plug=smoothstep(.953,.961,n.y);
  float lip=(1.-smoothstep(.003,.007+aa*.22,abs(n.y-.955)))*step(0.,n.y);
  diffuse=mix(diffuse,vec3(.17,.19,.176),plug);
  diffuse=mix(diffuse,vec3(.025,.033,.032),lip);
  float slot=(1.-smoothstep(.011,.018+aa*.30,abs(n.x+.32*n.z)))*
             (1.-smoothstep(.127,.141,abs(n.z)));
  diffuse=mix(diffuse,vec3(.025,.030,.03),slot*plug);
  vec3 L=normalize(vec3(-1.,.253,-.212));
  vec3 roof=normalize(vec3(-.47,1.,-.28));
  float ndl=max(dot(n,L),0.), nds=max(dot(n,roof),0.);
  float skyVisibility=.55+.45*n.y;
  vec3 hemi=mode==1?vec3(.16,.223,.308):vec3(.360,.43,.51);
  vec3 direct=mode==1?vec3(.70,.40,.22):vec3(1.56,1.35,1.05);
  float aperture=clerestorySun(p,.16);
  vec3 light=hemi*(.46+.54*skyVisibility)+direct*(.19+.81*aperture)*ndl
    +(mode==1?vec3(.26,.37,.53):vec3(.51,.55,.56))*nds;
  float rough=mix(mix(.26,.37,gasket),.16,max(steel,plug));
  vec3 env=studioRadiance(p,r,mode,1.8+rough*4.);
  vec3 f0=mix(vec3(.19,.080,.040),vec3(.060),gasket);
  f0=mix(f0,vec3(.50,.51,.47),max(plug,steel));
  vec3 fres=f0+(1.-f0)*pow(1.-nv,5.);
  vec3 halfV=normalize(v+L);
  float nh=max(dot(n,halfV),0.);
  float sunLobe=pow(nh,mix(112.,220.,1.-rough))*ndl*(1.-gasket)*aperture;
  return diffuse*light+env*fres+direct*sunLobe*(.32+.24*max(steel,plug));
}
float flProbeVisibility(vec3 origin,vec3 towardLight,float maxDistance,float spread){
  vec3 toProbe=uFlumeProbe.xyz-origin;
  float along=clamp(dot(toProbe,towardLight),0.,maxDistance);
  float distanceToRay=length(toProbe-towardLight*along);
  float width=.008+spread*along;
  return smoothstep(uFlumeProbe.w-width,uFlumeProbe.w+width,distanceToRay);
}
float flBedLine(float x,float center,float width){
  float aa=max(.00045,fwidth(x)*.58);
  return 1.-smoothstep(max(0.,width-aa),width+aa,abs(x-center));
}
float flBedRule(float x,float frequency,float width){
  float a=max(fwidth(x)*frequency,.0004);
  float d=abs(fract(x*frequency+.5)-.5);
  return (1.-smoothstep(max(0.,width*frequency-a*.54),width*frequency+a*.54,d))*(1.-smoothstep(.24,.66,a));
}
vec3 flumeBedRadiance(vec3 p,vec3 outgoingDirection,int mode,vec3 photonSample){
  float metal=.018,rough=.68;
  vec3 base;
    base=vec3(.102,.140,.154);
    float rim=min(2.60-abs(p.x),1.40-abs(p.z));
    float perimeter=flBedLine(rim,.115,.0070);
    float grid=flBedRule(p.x,1.30,.0045);
    float cross=(flBedRule(p.x,2.,.0035)*flBedRule(p.z,2.,.036)+flBedRule(p.z,2.,.0035)*flBedRule(p.x,2.,.036));
    float ruler=flBedRule(p.x,10.,.0025)*(1.-smoothstep(.05,.078,rim))*step(abs(p.z),1.4);
    base*=1.-clamp(.30*perimeter+.20*grid+.32*cross+.28*ruler,0.,.66);
    // A submerged return manifold and two indexing strips provide fixed
    // optical landmarks. Separate relief and occlusion cues keep the apertures
    // legible as their image moves through the refracting surface.
    vec2 gr=p.xz-vec2(1.78,0.0);
    vec2 grEdge=abs(gr)-vec2(.29,1.13);
    float grD=length(max(grEdge,0.))+min(max(grEdge.x,grEdge.y),0.);
    float aa=max(fwidth(grD),.0002);
    float plate=1.-smoothstep(-aa,aa,grD);
    float gutter=flBedLine(grD,-.008,.006);
    vec2 cell=vec2(fract((gr.x+.006)/.095+.5)-.5,fract(gr.y/.165+.5)-.5)*vec2(.095,.165);
    float aperture=length(vec2(cell.x,max(abs(cell.y)-.047,0.)))-.015;
    float aw=max(fwidth(aperture),.0004);
    float slots=(1.-smoothstep(-aw,aw,aperture))*(1.-smoothstep(-.060,-.040,grD));
    float glint=flBedLine(aperture,.003,.002)*(1.-smoothstep(-.060,-.040,grD));
    vec3 manifold=mix(vec3(.170,.187,.190)+glint*.045,vec3(.029,.039,.040),slots*.91);
    base=mix(base,manifold*(1.-.70*gutter),plate);
    metal=mix(metal,.26,plate);rough=mix(rough,.42,plate);
    float index=flBedLine(abs(p.z),1.17,.008);
    float calibration=flBedRule(p.x,4.,.005)*(1.-smoothstep(.018,.047,abs(abs(p.z)-1.17)));
    base=mix(base,vec3(.32,.35,.32),.80*max(index,calibration));
    base*=.96+.08*(sin(dot(p.xz,vec2(201.,132.)))*sin(dot(p.xz,vec2(89.,-147.)))*.25+.5);
    base*=.81+.19*smoothstep(.0,.31,rim);

  vec3 normal=vec3(0,1,0),v=normalize(outgoingDirection);
  float wet=photonSample.b;
  float depth=photonSample.g*2.8;
  vec3 trans=exp(-depth*vec3(.30,.084,.056));
  // The directional caustic source enters the side window. Back-project
  // the receiver to the flat-water entry point before evaluating the aperture.
  vec3 sunEntry=p+vec3(-.974,1.,-.206)*depth;
  float key=clerestorySun(sunEntry,.16);
  float top=roofOpening(p.xz+vec2(-.47,-.28)*(roomHigh.y-p.y),.6);
  vec3 collimated=(mode==1?vec3(.82,.64,.46):vec3(1.80,1.69,1.36))*mix(.11,1.,key);
  vec3 skyBed=(mode==1?vec3(.042,.061,.092):vec3(.14,.177,.19))*(.50+.50*top);
  float probeAmbient=1.;
  if(uFlumeProbe.w>0.){
    // Trace the shadow through both media, bending the collimated light at
    // the water level stored in the local photon receiver. The finite source
    // creates a widening penumbra as the occluder lifts off the bed.
    vec3 wetRay=normalize(vec3(-.974,1.,-.206));
    float inWater=wet*depth/wetRay.y;
    vec3 interfaceAt=p+wetRay*inWater;
    float visibility=flProbeVisibility(p,wetRay,inWater,.020)*
      flProbeVisibility(interfaceAt,normalize(vec3(-1.,.253,-.212)),18.,.009);
    collimated*=visibility;
    vec3 relative=uFlumeProbe.xyz-p;
    float rr=uFlumeProbe.w*uFlumeProbe.w;
    float distance2=max(dot(relative,relative),rr);
    float blocked=clamp(rr/distance2*relative.y*inversesqrt(distance2),0.,.87);
    vec3 overhead=normalize(vec3(-.47,1.,-.28));
    float diffuseSky=flProbeVisibility(p,overhead,12.,.22);
    skyBed*=(1.-blocked)*(.42+.58*diffuseSky);
    probeAmbient=1.-.46*blocked;
  }
  vec3 irradiance=trans*(skyBed+collimated*mix(1.,photonSample.r*4.,wet));
  vec3 ambient=(mode==1?vec3(.046,.062,.085):vec3(.085,.116,.141))*probeAmbient;
  float outerCos=max(abs(v.y),.01);
  float cosWater=sqrt(1.-(1.-outerCos*outerCos)/1.777);
  float ndv=mix(outerCos,cosWater,wet);
  float f0=mix(.030,.0044,wet);
  float fres=(f0+(1.-f0)*pow(1.-ndv,5.))*(1.-.66*rough);
  vec3 rimSpec=studioRadiance(p,reflect(-v,normal),mode,4.7)*fres;
  return (1.-metal)*base*(ambient+irradiance)+rimSpec;
}
`;

const colorGLSL=`
vec3 studioDisplay(vec3 c) {
  c=max(c,vec3(0.0));
  return pow(clamp((c*(2.51*c+0.03))/(c*(2.43*c+0.59)+0.14),0.0,1.0),vec3(1.0/2.2));
}
float studioHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  p3 += dot(p3, p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float studioNoise(vec2 p) {
  vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(studioHash(i),studioHash(i+vec2(1,0)),f.x),
             mix(studioHash(i+vec2(0,1)),studioHash(i+vec2(1,1)),f.x),f.y);
}
`;
const backdropVS=`#version 300 es
precision highp float;
uniform mat4 uInvProj,uInvView;
out vec3 vRay;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2,gl_VertexID & 2)*2.-1.;
  vec4 cam=uInvProj*vec4(p,1.,1.);
  vRay=mat3(uInvView)*cam.xyz;
  gl_Position=vec4(p,1.,1.);
}`;
const backdropFS=`#version 300 es
precision highp float;
in vec3 vRay;
uniform vec3 uEye;
uniform mat4 uView,uProj;
uniform int uLight;
out vec4 color;
${environmentGLSL}
${colorGLSL}
float slabDistance(vec2 p,vec2 halfSize){
  vec2 q=abs(p)-halfSize;
  return length(max(q,0.))+min(max(q.x,q.y),0.);
}
void main(){
  vec3 d=normalize(vRay);
  vec4 hit=roomExit(uEye,d);
  vec3 p=hit.xyz;
  vec4 clip=uProj*uView*vec4(p,1.);
  gl_FragDepth=clamp(.5+.5*clip.z/clip.w,0.,.999999);
  vec3 light=studioRadiance(uEye,d,uLight,1.05);
  bool dusk=uLight==1;
  if(hit.w==2.){
    // A hard aggregate floor with construction joints. The luminous footprint
    // and mullion penumbrae are the ceiling opening projected along the key.
    vec2 uv=p.xz;
    float dist=slabDistance(uv,vec2(2.54,1.37));
    float castDist=slabDistance(uv-vec2(.87,.18),vec2(2.65,1.47));
    float ao=(.49+.51*smoothstep(-.065,.30,dist))*(1.-.22*exp(-max(dist,0.)*1.40));
    float shadow=.16+.84*smoothstep(-.13,.32,castDist);
    vec2 roof=p.xz+vec2(-.47,-.28)*(roomHigh.y-p.y);
    float topLight=roofOpening(roof,.55);
    float sun=clerestorySun(p,.145);
    // The volume removes warm transmitted light from the grazing projection.
    float tankShade=1.-smoothstep(-.07,.34,slabDistance(uv-vec2(.54,.32),vec2(2.56,1.39)));
    vec3 glassShadow=mix(vec3(1.),vec3(.50,.73,.75),tankShade*.59);
    float large=studioNoise(uv*.53);
    float pebble=studioNoise(uv*12.8+1.4*large);
    float fine=studioNoise(uv*66.);
    float P=max(fwidth(uv.x),fwidth(uv.y));
    float speckle=(.068*(pebble-.5)+.082*(fine-.51)*(1.-smoothstep(.009,.027,P)));
    float grain=.94+.12*large+speckle;
    vec2 seams=abs(fract((uv-vec2(.63,.42))/3.70+.5)-.5)*3.7;
    float seam=min(seams.x,seams.y);
    float joint=1.-smoothstep(.002,.009+max(.001,fwidth(seam)),seam);
    vec3 stone=vec3(.185,.184,.165)*(grain-.33*joint);
    vec3 sky=dusk?vec3(.082,.120,.165):vec3(.18,.203,.225);
    sky+=topLight*(dusk?vec3(.04,.045,.060):vec3(.18,.20,.216));
    vec3 direct=dusk?vec3(.10,.15,.20):vec3(1.24,1.10,.88);
    float wallDistance=min(roomHigh.x-abs(uv.x),min(roomHigh.z-uv.y,uv.y-roomLow.z));
    float roomAO=.82+.18*smoothstep(.04,1.8,wallDistance);
    light=stone*ao*roomAO*(sky+direct*sun*shadow*glassShadow);
    // A weak satin reflection around the brightest strip grazes the apron.
    vec3 rr=reflect(d,vec3(0,1,0));
    light+=studioRadiance(p,rr,uLight,4.9)*(.008+.014*pow(1.-abs(d.y),4.))*ao;
  }else if(hit.w>=3.){
    bool side=hit.w==3. || hit.w==4.;
    float u=side?p.z:p.x;
    vec2 uv=vec2(u,p.y);
    float opening=0.;
    if(hit.w==6.)opening=roomRect(uv-vec2(-1.65,3.26),vec2(4.91,.72),.025);
    if(hit.w==4.)opening=roomRect(uv-vec2(-2.05,3.37),vec2(3.65,.68),.025);
    float wav=studioNoise(uv*.72);
    float textureDetail=studioNoise(uv*8.8)*.12+wav*.26;
    float streak=studioNoise(vec2(u*8.3,p.y*.74)+wav)*.085;
    float splatter=smoothstep(.60,.87,studioNoise(uv*40.))*.065;
    textureDetail+=streak-splatter-.052;
    float shutter=abs(fract((p.y+.36)/.175+.5)-.5)*.175;
    float board=1.-smoothstep(.001,.005+fwidth(shutter),shutter);
    float panel=abs(fract((u+.82)/2.90+.5)-.5)*2.90;
    float seam=1.-smoothstep(.002,.013+fwidth(panel),panel);
    // Staggered form-tie recesses and lowered kick plate in the concrete shell.
    vec2 tie=(fract((uv+vec2(.15,.28))/vec2(1.45,.85)+.5)-.5)*vec2(1.45,.85);
    float tieDepth=1.-smoothstep(.010,.022+length(fwidth(uv)),length(tie));
    float lap=1.-smoothstep(.003,.016,abs(p.y-.41));
    float shade=(.88+textureDetail)*(1.-board*.09-seam*.36-tieDepth*.53-lap*.4);
    float bounce=smoothstep(-.49,.57,p.y);
    float bay=abs(fract((u-.02)/3.6+.5)-.5)*3.6;
    float colAO=.67+.33*smoothstep(.045,.43,bay);
    if(hit.w==6.){
      float span=smoothstep(-4.48,-4.12,u)*(1.-smoothstep(4.07,4.42,u));
      // The projected pipe center moves down the wall by the key angle times
      // its stand-off. A second broader lobe models occluded skylight.
      float pipe=.46*exp(-pow((p.y-.60)/.128,2.))+.25*exp(-pow((p.y-1.00)/.087,2.));
      pipe+=.19*exp(-pow((p.y-.90)/.35,2.));
      colAO*=1.-span*.84*clamp(pipe,0.,.76);
    }
    float edgeShadow=exp(-abs(p.y-.37)*12.)*.31;
    light*=mix(shade*(.58+.42*bounce)*colAO*(1.-edgeShadow),1.,opening);
  }
  color=vec4(studioDisplay(light),1.);
}`;

const meshVS=`#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in float material;
uniform mat4 uProj,uView;
out vec3 vWorld,vNormal;
flat out int vMat;
void main() {
  vWorld=position;vNormal=normal;vMat=int(material+.5);
  gl_Position=uProj*uView*vec4(position,1.);
}`;
const meshFS=`#version 300 es
precision highp float;
in vec3 vWorld,vNormal;
flat in int vMat;
uniform vec3 uEye;
uniform int uLight,uHasCaustic;
uniform sampler2D uCaustic,uLabel;
out vec4 color;
${environmentGLSL}
${studioBedGLSL}
${colorGLSL}
float lineAt(float coord,float center,float w){
  float aa=max(fwidth(coord),0.0001);
  return 1.-smoothstep(max(0.,w-aa*.55),w+aa*.55,abs(coord-center));
}
float ruled(float x,float f,float width){
  float a=max(fwidth(x)*f,.0001);
  float dist=abs(fract(x*f+.5)-.5);
  return (1.-smoothstep(max(0.,width*f-a*.52),width*f+a*.52,dist))*(1.-smoothstep(.24,.65,a));
}
void main(){
  vec3 p=vWorld,N=normalize(vNormal),V=normalize(uEye-p),R=reflect(-V,N);
  vec3 L=normalize(vec3(-.47,1.,-.28));
  float nl=max(dot(N,L),0.), nv=max(dot(N,V),.01);
  vec3 incident=uLight==1?vec3(.70,.43,.28):vec3(1.05,.99,.89);
  vec3 ambient=uLight==1?vec3(.14,.22,.35):vec3(.45,.49,.53);
  float hemi=.48+.45*max(N.y,0.)+.11*N.x-.045*N.z;
  vec3 base=vec3(.039,.048,.050);
  float metal=.57, rough=.31;
  float detail=1.;
  if(vMat==0){ // graphite anodized shell
    float grain=studioNoise(vec2(p.x*8.+p.z*11.,p.y*275.+p.z*3.));
    detail=.98+.048*grain;
    float lower=smoothstep(-.45,-.06,p.y);
    base*=.83+.17*lower;
  }else if(vMat==1){ // bead-blasted silver
    base=vec3(.42,.455,.455); metal=.86;rough=.27;
  }else if(vMat==2){ // enamel bed with machined survey marks and fluid-derived irradiance
    vec3 photons=uHasCaustic==1?texture(uCaustic,clamp((p.xz+vec2(2.6,1.4))/vec2(5.2,2.8),vec2(.001),vec2(.999))).rgb:vec3(.25,0.,0.);
    color=vec4(studioDisplay(flumeBedRadiance(p,V,uLight,photons)),1.);
    return;
  }else if(vMat==3){ // nitrile seal
    base=vec3(.018,.021,.020); metal=0.;rough=.66;
  }else if(vMat==4){ // low-iron glazing seen edge-on
    vec3 b=uLight==1?vec3(.032,.078,.081):vec3(.108,.213,.190);
    vec3 r=studioRadiance(p,R,uLight,1.1);
    float facing=pow(1.-nv,2.);
    color=vec4(studioDisplay(mix(b,r,.18+.46*facing)),1.);
    return;
  }else if(vMat==5){ // inset steel measuring tape with etched subdivisions
    base=vec3(.36,.39,.377);metal=.67;rough=.37;
    float x=abs(N.z)>.70?p.x:p.z;
    float py=p.y+.078;
    float minor=ruled(x,10.,.0025)*smoothstep(.002,.007,py);
    float major=ruled(x,2.,.0045);
    base*=1.-.71*max(minor,major);
  }else if(vMat==6){ // dark countersunk screws / bolt wells
    base=vec3(.07,.084,.085);metal=.84;rough=.22;
  }else if(vMat==7){ // rear water-level blade
    base=vec3(.48,.505,.49);metal=.58;rough=.36;
    float side=p.x+2.34;
    float tick=max(ruled(p.y,10.,.004)*(1.-smoothstep(.003,.014,side)),
                   ruled(p.y,2.,.007));
    base*=1.-.82*tick;
  }else if(vMat==8){ // serial plate
    base=vec3(.20,.23,.227);metal=.75;rough=.34;
    if(N.z>.98){
      vec2 uv=vec2((p.x+.01)/.846+.5,(p.y+.245)/.115+.5);
      float lettering=texture(uLabel,clamp(uv,0.,1.)).r;
      base=mix(base,vec3(.66,.70,.67),lettering);
    }
  }
  vec3 env=studioRadiance(p,R,uLight,clamp(rough*3.,.65,3.));
  if(vMat>=9){
    // Avoid seeing the backs of the near-side room fittings when orbit zoom
    // is pulled outside the architectural envelope for a wide vessel view.
    bool outside=(abs(uEye.x)>10.40 && abs(p.x)>9.7 && p.x*uEye.x>0.) ||
       ((uEye.z < -8.1 || uEye.z>9.1) && abs(p.z)>7.5 && p.z*uEye.z>0.) ||
       (uEye.y>6.32 && p.y>5.78);
    if(outside) discard;
    float sky=uLight==1?.48:1.;
    vec3 localKey=normalize(vec3(-3.9,5.8,-2.2)-p);
    float dotK=max(dot(N,localKey),0.);
    float satin=studioNoise(vec2(p.x*2.7+p.z*1.4,p.y*44.));
    float grime=(.88+.24*studioNoise(p.xz*1.8+p.y*3.2))*(.95+.09*satin);
    float grazing=.038+.63*pow(1.-nv,5.);
    vec3 stain=vec3(.054,.062,.058)*(.39+.94*dotK);
    if(vMat==10)stain=vec3(.116,.11,.086)*(.24+.93*dotK);
    if(vMat==11)stain=vec3(.082,.097,.099)*(.17+1.2*dotK);
    float shine=vMat==11?.82:vMat==10?.37:.18;
    vec3 metalHighlight=mix(env,vec3(.088,.105,.11),.24);
    float support=.74+.26*smoothstep(-.38,.33,p.y);
    color=vec4(studioDisplay(sky*stain*grime*support+shine*metalHighlight*(.12+grazing)),1.);
    return;
  }
  vec3 favg=mix(vec3(.044),base,metal);
  vec3 F=favg+(1.-favg)*pow(1.-nv,5.);
  vec3 diffuse=(1.-metal)*base*detail*(ambient*hemi+incident*(.29+.78*nl));
  vec3 broad=(uLight==1?vec3(.18,.20,.30):vec3(.47,.48,.48))*(.58+.37*N.y);
  vec3 spec=mix(env,broad,rough*.68)*F*(.86+.14*nl);
  color=vec4(studioDisplay(diffuse+spec),1.);
}`;

const probeFS=`#version 300 es
precision highp float;
in vec3 vRay;
uniform vec3 uEye;
uniform mat4 uView,uProj;
uniform int uLight;
out vec4 color;
${environmentGLSL}
${studioBedGLSL}
${colorGLSL}
void main(){
  vec3 rd=normalize(vRay);
  float t=flumeProbeHit(uEye,rd);
  if(t>1e15)discard;
  vec3 p=uEye+rd*t;
  vec3 n=normalize(p-uFlumeProbe.xyz);
  vec4 clip=uProj*uView*vec4(p,1.);
  gl_FragDepth=.5+.5*clip.z/clip.w;
  color=vec4(studioDisplay(flumeProbeRadiance(p,n,-rd,uLight)),1.);
}`;

function compileProgram(gl,vsText,fsText){
  const program=gl.createProgram(),stages=[];
  for(const [kind,source] of [[gl.VERTEX_SHADER,vsText],[gl.FRAGMENT_SHADER,fsText]]){
    const shader=gl.createShader(kind);
    gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program,shader);stages.push(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
  for(const shader of stages)gl.deleteShader(shader);
  return program;
}

function buildGeometry(){
  const data=[];
  function vertex(p,n,m){data.push(...p,...n,m);}
  function tri(a,b,c,m){vertex(a[0],a[1],m);vertex(b[0],b[1],m);vertex(c[0],c[1],m);}
  // Build a filleted billet from the rounded-box support surface. Subdivided
  // quarter arcs keep long grazing highlights continuous as the camera moves.
  function box(center,size,b,m){
    const half=size.map(v=>v*.5),core=half.map(v=>Math.max(v-b,0));
    for(let k=0;k<3;k++){
      const axisU=(k+1)%3,axisV=(k+2)%3;
      const bands=a=>[-half[a],-core[a]-b*.45,-core[a],core[a],core[a]+b*.45,half[a]];
      const us=bands(axisU),vs=bands(axisV);
      for(const sign of [-1,1]){
        const surface=(u,v)=>{
          const q=[0,0,0];q[k]=sign*half[k];q[axisU]=u;q[axisV]=v;
          const inset=q.map((x,a)=>Math.min(core[a],Math.max(-core[a],x)));
          const delta=q.map((x,a)=>x-inset[a]);
          const length=Math.hypot(...delta)||1;
          const n=delta.map(x=>x/length);
          return [inset.map((v,a)=>center[a]+v+b*n[a]),n];
        };
        const ring=vs.map(v=>us.map(u=>surface(u,v)));
        for(let j=0;j<vs.length-1;j++)for(let i=0;i<us.length-1;i++){
          const a=ring[j][i],c=ring[j+1][i+1],r=ring[j][i+1],l=ring[j+1][i];
          if(sign>0){tri(a,r,c,m);tri(a,c,l,m);}else{tri(a,c,r,m);tri(a,l,c,m);}
        }
      }
    }
  }
  // Axial fasteners are real geometry, with separate sockets and driving flats.
  function cylinder(center,r,h,axis,m,sides=12){
    const u=(axis+1)%3,v=(axis+2)%3;
    const origin=center.slice();origin[axis]+=.5*h;
    const faceN=[0,0,0];faceN[axis]=1;
    const point=(a,level)=>{
      const p=center.slice(),n=[0,0,0];
      n[u]=Math.cos(a);n[v]=Math.sin(a);p[axis]+=level*h*.5;p[u]+=r*n[u];p[v]+=r*n[v];
      return[p,n];
    };
    for(let j=0;j<sides;j++){
      const aa=j*2*Math.PI/sides,bb=(j+1)*2*Math.PI/sides;
      const a=point(aa,1),b=point(bb,1),c=point(bb,-1),d=point(aa,-1);
      tri(a,d,c,m);tri(a,c,b,m);tri([origin,faceN],[a[0],faceN],[b[0],faceN],m);
    }
  }
  // Unfilleted distant construction uses six faces per member and shares
  // the tank's draw call. It gives the room real recesses and orbit parallax.
  function bar(c,sz,m){
    for(let a=0;a<3;a++)for(const sign of [-1,1]){
      const u=(a+1)%3,v=(a+2)%3,n=[0,0,0];n[a]=sign;
      const point=(i,j)=>{const p=c.slice();p[a]+=sign*sz[a]*.5;p[u]+=i*sz[u]*.5;p[v]+=j*sz[v]*.5;return[p,n];};
      const A=point(-1,-1),B=point(1,-1),C=point(1,1),D=point(-1,1);
      if(sign>0){tri(A,B,C,m);tri(A,C,D,m);}else{tri(A,C,B,m);tri(A,D,C,m);}
    }
  }
  for(const face of [0,1,2,3]){
    const side=face>=2;
    const w=face===0?-8.2:face===1?9.2:face===2?-10.5:10.5;
    const inward=w<0?1:-1;
    const member=(u,y,depth,width,height,thick,mat)=>{
      const off=w+inward*depth;
      bar(side?[off,y,u]:[u,y,off],side?[thick,height,width]:[width,height,thick],mat);
    };
    member(0,.44,.036,side?17.4:21,.050,.08,9);
    member(0,5.73,.12,side?17.4:21,.25,.23,9);
    for(const station of [-7.05,-3.58,.02,3.62,7.18]){
      member(station,2.62,.070,.18,6.22,.065,9);
      member(station,2.62,.192,.071,6.22,.210,9);
      member(station,2.62,.307,.18,6.22,.037,9);
      member(station,-.324,.197,.36,.334,.35,10);
    }
    if(face===0||face===2){
      const u=face===0?-1.65:-2.05,y=face===0?3.26:3.37,half=face===0?4.91:3.65,hy=face===0?.72:.68;
      for(const sign of [-1,1]){
        member(u,y+sign*hy,.102,half*2+.16,.075,.20,9);
        member(u+sign*half,y,.075,.072,hy*2,.12,9);
      }
      for(let x=-7.05;x<=6.0;x+=1.18) if(x>u-half+.04&&x<u+half-.04)member(x,y,.045,.035,hy*2,.072,9);
      member(u,y+.10,.05,2*half,.031,.077,9);
      member(u,y-hy-.065,.111,2*half+.24,.050,.32,10);
    }
  }
  // Isolated header and regulating pipe for the return system, on the far
  // wall. Clamps, bolt rings and supporting brackets break up metallic glare.
  for(const [y,r,off] of [[.92,.090,.36],[1.27,.054,.34]]){
    cylinder([-.16,y,-8.2+off],r,8.50,0,11,16);
    for(const side of [-1,1]){
      const x0=-.16+side*4.25,zc=-8.2+off,turn=.175;
      const path=[];
      for(let j=0;j<=10;j++){
        const a=j*Math.PI/20;
        path.push([x0+side*turn*Math.sin(a),zc-turn*(1.-Math.cos(a)),side*Math.cos(a),-Math.sin(a)]);
      }
      path.push([x0+side*turn,-8.16,0,-1]);
      function profile(frame,angle){
        const [x,z,tx,tz]=frame,n=[-tz*Math.cos(angle),Math.sin(angle),tx*Math.cos(angle)];
        return [[x+r*n[0],y+r*n[1],z+r*n[2]],n];
      }
      for(let j=1;j<path.length;j++)for(let k=0;k<14;k++){
        const a=2*Math.PI*k/14,b=2*Math.PI*(k+1)/14;
        const A=profile(path[j-1],a),B=profile(path[j-1],b),C=profile(path[j],b),D=profile(path[j],a);
        tri(A,D,C,11);tri(A,C,B,11);
      }
      const xf=x0+side*turn;
      cylinder([xf,y,-8.15],r*1.82,.044,2,10,18);
      for(let k=0;k<6;k++){
        const a=2*Math.PI*k/6;
        cylinder([xf+1.40*r*Math.cos(a),y+1.40*r*Math.sin(a),-8.120],r*.18,.018,2,9,6);
      }
    }
    for(const x of [-4.28,-2.88,-.66,1.54,3.89]){
      cylinder([x,y,-8.2+off],r+.024,.068,0,10,14);
      bar([x,y-.056,-8.2+off*.53],[.043,.052,off],9);
    }
  }
  bar([4.21,1.05,-8.05],[.35,.93,.25],10);
  for(const y of [.78,1.17])cylinder([4.21,y,-7.88],.054,.07,2,9,10);
  for(const x of [-6.35,-2.72,.88,4.50,8.1]){
    bar([x,6.12,.45],[.084,.35,17.05],9);
    bar([x,5.94,.45],[.224,.053,17.05],9);
  }
  for(const x of [-2.19,2.19])for(const z of [-1.08,1.08]){
    cylinder([x,-.460,z],.156,.068,1,3,20);
    cylinder([x,-.416,z],.114,.045,1,1,20);
  }
  box([0,-.371,0],[5.10,.091,2.69],.032,3);
  box([0,-.243,0],[5.44,.261,3.02],.057,0);
  box([0,-.114,0],[5.40,.021,2.985],.008,3);
  box([0,-.0765,0],[5.47,.072,3.035],.018,0);
  box([0,-.041,0],[5.31,.029,2.89],.010,1);
  // Glazing beds and fine low-iron polished rim. The unobstructed wall areas
  // carry no opaque proxy so the liquid remains visible through the flume.
  for(const z of [-1.43,1.43]){
    box([0,-.002,z],[5.36,.034,.055],.010,3);
    box([0,.010,z],[5.32,.017,.048],.006,1);
    box([0,2.80,z],[5.29,.011,.019],.0045,4);
  }
  for(const x of [-2.635,2.635]){
    box([x,-.002,0],[.055,.034,2.84],.010,3);
    box([x,.010,0],[.044,.017,2.84],.006,1);
    box([x,2.80,0],[.018,.011,2.856],.0045,4);
    for(const z of [-1.429,1.429]){
      box([x,1.40,z],[.016,2.795,.016],.006,4);
    }
  }
  for(const z of [-1.459,1.459])for(const x of [-2.26,-.86,.86,2.26]){
    box([x,.049,z],[.126,.105,.046],.009,1);
    box([x,.064,z*.985],[.108,.079,.013],.004,3);
    if(z>0)cylinder([x,.055,z+.025],.018,.009,2,6,8);
  }
  // Etched tapes on both long faces and ends.
  for(const z of [-1.519,1.519])box([0,-.076,z],[4.99,.030,.006],.002,5);
  for(const x of [-2.737,2.737])box([x,-.076,0],[.005,.030,2.62],.002,5);
  box([-2.34,.744,-1.428],[.077,1.464,.020],.0048,7);
  box([-.01,-.245,1.514],[.85,.119,.015],.006,8);
  for(const x of [-2.44,-1.25,1.25,2.44]){
    for(const z of [-1.48,1.48]){
      cylinder([x,-.039,z],.023,.006,1,6);
      cylinder([x,-.035,z],.009,.001,1,3,6);
    }
  }
  for(const x of [-2.49,2.49]){
    cylinder([x,-.235,1.51],.036,.010,2,1,16);
    cylinder([x,-.235,1.518],.017,.008,2,6,6);
  }
  const staticCount=data.length/7;
  box([0,-.018,0],[5.235,.036,2.84],.010,2);
  return {vertices:new Float32Array(data),staticCount};
}

function texture2D(gl,internalFormat,width,height,format,type,filter,pixels=null){
  const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,internalFormat,width,height,0,format,type,pixels);
  return t;
}

function identityPlate(gl){
  if(typeof document==='undefined')return texture2D(gl,gl.R8,1,1,gl.RED,gl.UNSIGNED_BYTE,gl.LINEAR,new Uint8Array([0]));
  const canvas=document.createElement('canvas');
  canvas.width=512;canvas.height=64;
  const ctx=canvas.getContext('2d');ctx.fillStyle='black';ctx.fillRect(0,0,512,64);
  ctx.fillStyle='white';ctx.font='bold 24px sans-serif';ctx.fillText('FLUME',20,40);
  ctx.fillRect(128,15,2,34);
  ctx.font='16px monospace';ctx.fillText('RECIRCULATING CHANNEL',147,29);
  ctx.font='11px monospace';ctx.fillText('SECTION   05 200  /  02 800',147,46);
  const raw=ctx.getImageData(0,0,512,64).data,mask=new Uint8Array(512*64);
  for(let y=0;y<64;y++)for(let x=0;x<512;x++)mask[(63-y)*512+x]=raw[(y*512+x)*4];
  const tex=texture2D(gl,gl.R8,512,64,gl.RED,gl.UNSIGNED_BYTE,gl.LINEAR,mask);
  gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  return tex;
}

export class StudioScene {
  constructor(gl){
    this.gl=gl;
    this.backdrop=compileProgram(gl,backdropVS,backdropFS);
    this.mesh=compileProgram(gl,meshVS,meshFS);
    this.probeProgram=compileProgram(gl,backdropVS,probeFS);
    const getLocs=(prg,names)=>Object.fromEntries(names.map(n=>[n,gl.getUniformLocation(prg,n)]));
    this.bLoc=getLocs(this.backdrop,['uEye','uView','uProj','uInvView','uInvProj','uLight']);
    this.mLoc=getLocs(this.mesh,['uEye','uView','uProj','uLight','uHasCaustic','uCaustic','uLabel','uFlumeProbe']);
    this.pLoc=getLocs(this.probeProgram,['uEye','uView','uProj','uInvView','uInvProj','uLight','uFlumeProbe']);
    this.emptyVao=gl.createVertexArray();
    this.meshVao=gl.createVertexArray();
    gl.bindVertexArray(this.meshVao);
    this.meshBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.meshBuffer);
    const {vertices,staticCount}=buildGeometry();
    this.staticCount=staticCount;this.bedCount=vertices.length/7-staticCount;
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
    for(const [index,n,offset] of [[0,3,0],[1,3,12],[2,1,24]]){
      gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,n,gl.FLOAT,false,28,offset);
    }
    gl.bindVertexArray(null);
    this.label=identityPlate(gl);
    this.neutral=texture2D(gl,gl.RGBA8,1,1,gl.RGBA,gl.UNSIGNED_BYTE,gl.NEAREST,new Uint8Array([64,0,0,255]));
    this.fbo=gl.createFramebuffer();
    this.msFbo=gl.createFramebuffer();
    this.msColor=gl.createRenderbuffer();this.msDepth=gl.createRenderbuffer();
    this.maxSamples=gl.getParameter(0x8d57);
    this.width=this.height=0;
    this.slots=[];this.clock=0;
    this.stats={staticDraws:0,cacheHits:0,bedDraws:0,probeDraws:0};
  }
  invalidateDynamic(){
    this.lastImage=null;
  }
  clearSlots(){
    const gl=this.gl;
    for(const slot of this.slots){
      gl.deleteFramebuffer(slot.fbo);gl.deleteRenderbuffer(slot.color);gl.deleteRenderbuffer(slot.depth);
    }
    this.slots.length=0;this.lastImage=null;
  }
  resize(width,height,quality,temporal){
    const gl=this.gl;
    this.clearSlots();
    if(this.sceneTexture){gl.deleteTexture(this.sceneTexture);gl.deleteTexture(this.sceneDepth);}
    this.sceneTexture=texture2D(gl,gl.RGBA8,width,height,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);
    this.sceneDepth=texture2D(gl,gl.DEPTH_COMPONENT24,width,height,gl.DEPTH_COMPONENT,gl.UNSIGNED_INT,gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.sceneTexture,0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,this.sceneDepth,0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Could not allocate the studio color and depth targets.');
    this.multisample=false;
    if(!temporal && quality!=='low' && this.maxSamples>=2 && width*height<2_400_000){
      const samples=2;
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.msFbo);
      for(const [rb,format,attachment] of [[this.msColor,gl.RGBA8,gl.COLOR_ATTACHMENT0],[this.msDepth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
        gl.bindRenderbuffer(gl.RENDERBUFFER,rb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER,samples,format,width,height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,rb);
      }
      this.multisample=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
      gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    }
    this.width=width;this.height=height;this.quality=quality;this.temporal=temporal;
  }
  allocateSlot(){
    const gl=this.gl,slot={fbo:gl.createFramebuffer(),color:gl.createRenderbuffer(),
      depth:gl.createRenderbuffer(),view:new Float32Array(16),proj:new Float32Array(16),
      mode:-1,stamp:0};
    gl.bindFramebuffer(gl.FRAMEBUFFER,slot.fbo);
    for(const [rb,format,attachment] of [[slot.color,gl.RGBA8,gl.COLOR_ATTACHMENT0],[slot.depth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
      gl.bindRenderbuffer(gl.RENDERBUFFER,rb);
      gl.renderbufferStorage(gl.RENDERBUFFER,format,this.width,this.height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,rb);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
      gl.deleteFramebuffer(slot.fbo);gl.deleteRenderbuffer(slot.color);gl.deleteRenderbuffer(slot.depth);
      return null;
    }
    this.slots.push(slot);
    return slot;
  }
  bindCamera(program,uniforms,p){
    const gl=this.gl;
    gl.useProgram(program);
    bindPhotographicEnvironment(gl,program);
    gl.uniform3fv(uniforms.uEye,p.eye);gl.uniform1i(uniforms.uLight,p.lightMode??0);
    gl.uniformMatrix4fv(uniforms.uView,false,p.view);gl.uniformMatrix4fv(uniforms.uProj,false,p.proj);
    if(uniforms.uInvView!=null)gl.uniformMatrix4fv(uniforms.uInvView,false,p.invView);
    if(uniforms.uInvProj!=null)gl.uniformMatrix4fv(uniforms.uInvProj,false,p.invProj);
  }
  drawFixed(slot,p){
    const gl=this.gl,w=this.width,h=this.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.multisample?this.msFbo:slot.fbo);
    gl.clearDepth(1);gl.clear(gl.DEPTH_BUFFER_BIT);gl.depthFunc(gl.ALWAYS);
    this.bindCamera(this.backdrop,this.bLoc,p);
    gl.bindVertexArray(this.emptyVao);gl.drawArrays(gl.TRIANGLES,0,3);
    this.bindCamera(this.mesh,this.mLoc,p);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.label);gl.uniform1i(this.mLoc.uLabel,1);
    gl.depthFunc(gl.LEQUAL);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.frontFace(gl.CCW);
    gl.bindVertexArray(this.meshVao);gl.drawArrays(gl.TRIANGLES,0,this.staticCount);
    gl.disable(gl.CULL_FACE);
    if(this.multisample){
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,this.msFbo);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,slot.fbo);
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT,gl.NEAREST);
    }
    this.stats.staticDraws++;
  }
  drawProbe(p,probe){
    const gl=this.gl,{x,y,z}=probe,r=probe.radius??.32,w=this.width,h=this.height;
    const view=p.view,proj=p.proj;
    // Eight projected box corners conservatively bound the analytic silhouette.
    // Near-plane crossings use the full viewport; GL depth still clips the probe.
    let left=w,right=0,bottom=h,top=0,close=false;
    for(const dx of [-r,r])for(const dy of [-r,r])for(const dz of [-r,r]){
      const X=x+dx,Y=y+dy,Z=z+dz;
      const vx=view[0]*X+view[4]*Y+view[8]*Z+view[12];
      const vy=view[1]*X+view[5]*Y+view[9]*Z+view[13];
      const vz=view[2]*X+view[6]*Y+view[10]*Z+view[14];
      if(vz>=-.1){close=true;continue;}
      const sx=(.5+.5*(proj[0]*vx+proj[8]*vz)/(-vz))*w;
      const sy=(.5+.5*(proj[5]*vy+proj[9]*vz)/(-vz))*h;
      left=Math.min(left,sx);right=Math.max(right,sx);
      bottom=Math.min(bottom,sy);top=Math.max(top,sy);
    }
    if(!close){
      const x0=Math.max(0,Math.floor(left)-1),x1=Math.min(w,Math.ceil(right)+1);
      const y0=Math.max(0,Math.floor(bottom)-1),y1=Math.min(h,Math.ceil(top)+1);
      if(x1<=x0 || y1<=y0)return;
      gl.enable(gl.SCISSOR_TEST);gl.scissor(x0,y0,x1-x0,y1-y0);
    }
    this.bindCamera(this.probeProgram,this.pLoc,p);
    gl.uniform4f(this.pLoc.uFlumeProbe,x,y,z,r);
    gl.bindVertexArray(this.emptyVao);gl.drawArrays(gl.TRIANGLES,0,3);
    gl.disable(gl.SCISSOR_TEST);
    this.stats.probeDraws++;
  }
  render(p){
    const gl=this.gl,{width,height,view,proj,quality='medium',causticTexture=null}=p;
    const lightMode=p.lightMode??0,temporal=Boolean(p.outputFramebuffer);
    if(width!==this.width||height!==this.height||quality!==this.quality||temporal!==this.temporal){
      this.resize(width,height,quality,temporal);
    }
    gl.viewport(0,0,width,height);
    gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST);gl.depthMask(true);gl.colorMask(true,true,true,true);
    // Each actual jitter pose gets its own cache. The exact opaque depth and
    // silhouette are retained; no history reprojection or interpolation occurs.
    const same=(a,b)=>{for(let i=0;i<16;i++)if(a[i]!==b[i])return false;return true;};
    let slot=this.slots.find(s=>s.mode===lightMode && same(s.view,view) && same(s.proj,proj));
    const probe=p.probe??null;
    const px=probe?.x??0,py=probe?.y??0,pz=probe?.z??0,pr=probe?(probe.radius??.32):0;
    const last=this.lastImage;
    if(slot && last && slot===last.slot && last.caustics===causticTexture &&
       last.generation===p.sceneGeneration &&
       (!causticTexture || (Number.isFinite(p.causticTime) && p.causticTime===last.time)) &&
       px===last.x && py===last.y && pz===last.z && pr===last.r){
      this.stats.cacheHits++;
      return {sceneTexture:this.sceneTexture,sceneDepth:this.sceneDepth};
    }
    if(!slot){
      this.lastImage=null;
      const budget=temporal?4:1;
      if(this.slots.length<budget)slot=this.allocateSlot();
      if(!slot && this.slots.length)slot=this.slots.reduce((a,b)=>a.stamp<=b.stamp?a:b);
      if(slot){
        this.drawFixed(slot,p);slot.view.set(view);slot.proj.set(proj);slot.mode=lightMode;
      }else{
        // Constrained drivers can still render directly with no extra cache.
        this.drawFixed({fbo:this.fbo},p);
      }
    }else this.stats.cacheHits++;
    if(slot){
      slot.stamp=++this.clock;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,slot.fbo);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.fbo);
      gl.blitFramebuffer(0,0,width,height,0,0,width,height,gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT,gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.fbo);gl.depthFunc(gl.LEQUAL);
    this.bindCamera(this.mesh,this.mLoc,p);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,causticTexture||this.neutral);
    gl.uniform1i(this.mLoc.uCaustic,0);gl.uniform1i(this.mLoc.uHasCaustic,causticTexture?1:0);
    gl.uniform4f(this.mLoc.uFlumeProbe,px,py,pz,pr);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.label);gl.uniform1i(this.mLoc.uLabel,1);
    gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.frontFace(gl.CCW);
    gl.bindVertexArray(this.meshVao);gl.drawArrays(gl.TRIANGLES,this.staticCount,this.bedCount);
    gl.disable(gl.CULL_FACE);
    this.stats.bedDraws++;
    if(probe)this.drawProbe(p,probe);
    this.lastImage={slot,time:p.causticTime,caustics:causticTexture,generation:p.sceneGeneration,x:px,y:py,z:pz,r:pr};
    gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    return {sceneTexture:this.sceneTexture,sceneDepth:this.sceneDepth};
  }
  dispose(){
    const gl=this.gl;
    this.clearSlots();[this.sceneTexture,this.sceneDepth,this.label,this.neutral].forEach(t=>t&&gl.deleteTexture(t));
    gl.deleteFramebuffer(this.fbo);gl.deleteFramebuffer(this.msFbo);
    gl.deleteRenderbuffer(this.msColor);gl.deleteRenderbuffer(this.msDepth);gl.deleteBuffer(this.meshBuffer);
    gl.deleteVertexArray(this.meshVao);gl.deleteVertexArray(this.emptyVao);
    gl.deleteProgram(this.mesh);gl.deleteProgram(this.backdrop);gl.deleteProgram(this.probeProgram);
  }
}
