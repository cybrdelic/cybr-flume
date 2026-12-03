// Greg Zaal's photographed woodland and studio panoramas share one filtered atlas.
// See environment-credits.txt for provenance and encoding details.
import { atlasByteCount, atlasData } from './environment-atlas.js';

const contexts = new WeakMap();
const textureUnit = 7;
const rgb9e5 = 0x8c3d;
const unsignedInt5999Rev = 0x8c3e;

function decodeAtlas() {
  const source = atob(atlasData);
  const diff = new Uint8Array(atlasByteCount);
  let src = 0;
  let dst = 0;
  const length = (n) => {
    if (n === 15) {
      let extra;
      do {
        extra = source.charCodeAt(src++);
        n += extra;
      } while (extra === 255);
    }
    return n;
  };
  while (src < source.length) {
    const token = source.charCodeAt(src++);
    const literals = length(token >>> 4);
    for (let k = 0; k < literals; k++) diff[dst++] = source.charCodeAt(src++);
    if (src === source.length) break;
    const distance = source.charCodeAt(src) | (source.charCodeAt(src + 1) << 8);
    src += 2;
    const match = length(token & 15) + 4;
    for (let k = 0; k < match; k++, dst++) diff[dst] = diff[dst - distance];
  }
  if (dst !== atlasByteCount) throw new Error('Incomplete environment atlas.');
  const packed = new Uint32Array(atlasByteCount / 4);
  for (let channel = 0; channel < 4; channel++) {
    let value = 0;
    const start = channel * packed.length;
    for (let i = 0; i < packed.length; i++) {
      value = (value + diff[start + i]) & 255;
      packed[i] |= value << (channel * 8);
    }
  }
  return packed;
}

function makeTexture(gl) {
  const pixels = decodeAtlas();
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Decode into WebGL2's native shared-exponent floating-point format, so
  // hardware interpolation occurs after unpacking linear HDR color.
  let offset = 0;
  for (let level = 0, width = 512; width >= 1; width >>= 1, level++) {
    const area = width * width;
    gl.texImage2D(gl.TEXTURE_2D, level, rgb9e5, width, width, 0, gl.RGB,
      unsignedInt5999Rev, pixels.subarray(offset, offset + area));
    offset += area;
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export function clearPhotographicEnvironment(gl) {
  contexts.delete(gl);
}

export function bindPhotographicEnvironment(gl, program) {
  gl.activeTexture(gl.TEXTURE0 + textureUnit);
  let context = contexts.get(gl);
  if (!context) {
    context = { texture: makeTexture(gl), programs: new Map() };
    contexts.set(gl, context);
    gl.canvas?.addEventListener?.('webglcontextlost', () => contexts.delete(gl), { once: true });
  } else {
    gl.bindTexture(gl.TEXTURE_2D, context.texture);
  }
  if (!context.programs.has(program)) {
    const location = gl.getUniformLocation(program, 'uPhotographicEnvironment');
    gl.uniform1i(location, textureUnit);
    context.programs.set(program, location);
  }
  gl.activeTexture(gl.TEXTURE0);
}

export const photographicGLSL = `
uniform highp sampler2D uPhotographicEnvironment;
vec3 atlasRadiance(vec3 worldDirection, int lightMode, float level) {
  vec3 d = normalize(worldDirection);
  float night = float(lightMode == 1);
  float u = atan(d.z, d.x) * 0.1591549431 + mix(.84, 1.105, night);
  float lod = clamp(level, 0.0, 7.0);
  float v = acos(clamp(d.y, -1., 1.)) * 0.3183098862;
  // Guard each hemisphere atlas tile at both levels used for trilinear sampling.
  float edge = exp2(ceil(lod)) / 512.;
  v = clamp(v, edge, 1. - edge);
  vec3 radiance = textureLod(uPhotographicEnvironment, vec2(u, .5 * (v + night)), lod).rgb;
  float luma = dot(radiance, vec3(.2126, .7152, .0722));
  if (lightMode == 1) {
    // Split the real studio's opposing lights into warm and cool practicals.
    float warm = smoothstep(-.3, .65, -d.x * .75 - d.z * .55);
    return mix(vec3(luma), radiance, .70) *
      mix(vec3(.44, .75, 1.32), vec3(1.32, .71, .38), warm) * .72;
  }
  return mix(vec3(luma), radiance, .74) * vec3(.98, 1.015, 1.04);
}

// The photographed daylight is seen through apertures in a finite concrete
// building. Use the same enclosure for the camera, the pane and the wave.
const vec3 roomLow=vec3(-10.5,-.495,-8.2);
const vec3 roomHigh=vec3(10.5,6.40,9.2);
vec4 roomExit(vec3 o,vec3 d) {
  vec3 w=mix(d,vec3(.00002),lessThan(abs(d),vec3(.00002)));
  vec3 t=(mix(roomLow,roomHigh,greaterThan(w,vec3(0.)))-o)/w;
  float dist=min(t.x,min(t.y,t.z));
  float side=dist==t.y?(w.y>0.?1.:2.):(dist==t.x?(w.x>0.?3.:4.):(w.z>0.?5.:6.));
  return vec4(o+w*max(.01,dist),side);
}
float roomRect(vec2 p,vec2 e,float blur){
  vec2 delta=abs(p)-e;
  return 1.-smoothstep(-blur,blur,max(delta.x,delta.y));
}
float roofOpening(vec2 xz,float softness){
  vec2 local=xz-vec2(-2.90,-1.75);
  float frame=roomRect(local,vec2(3.20,1.41),softness);
  float mullion=smoothstep(.022-softness,.045+softness,abs(fract((local.x+.01)/1.28+.5)-.5)*1.28);
  return frame*mix(.14,1.,mullion);
}
// Direct sun enters the left clerestory at a shallow angle. Project its
// finite frame into space; this also controls the direct term on the tank.
float clerestorySun(vec3 p,float softness){
  float dx=p.x-roomLow.x;
  vec2 aperture=vec2(p.z-.212*dx,p.y+.253*dx);
  float edge=roomRect(aperture-vec2(-2.05,3.37),vec2(3.65,.68),softness);
  float muntin=smoothstep(.014-softness*.3,.050+softness,abs(fract((aperture.x+.03)/1.18+.5)-.5)*1.18);
  float bar=smoothstep(.011,.039+softness,abs(aperture.y-3.47));
  return edge*(.17+.83*muntin*bar);
}
vec3 studioRadiance(vec3 o,vec3 direction,int mode,float level) {
  vec3 d=normalize(direction);
  vec4 hit=roomExit(o,d);
  vec3 p=hit.xyz;
  float blur=.018+.012*exp2(clamp(level,0.,5.2));
  bool dusk=mode==1;
  vec3 neutral=dusk?vec3(.034,.047,.064):vec3(.090,.097,.094);
  if(hit.w==1.){
    float roof=roofOpening(p.xz,blur);
    float strip=roomRect(p.xz-vec2(4.08,1.63),vec2(.11,3.35),blur);
    float bounce=roomRect(p.xz-vec2(1.8,-3.2),vec2(2.8,.30),blur)*.08;

    // Clear and wired glass transmit different mixtures of the actual sky
    // and lower-frequency daylight scattered by the glazing. The unequal
    // source luminance across the panes gives a curved wet surface a
    // specular gradient as its normal crosses the skylight.
    vec3 skyDir=normalize(d+vec3(-.12,.008,-.21));
    vec3 source=atlasRadiance(skyDir,mode,clamp(level,.72,4.4));
    float al=dot(source,vec3(.2126,.7152,.0722));
    vec2 lp=p.xz-vec2(-2.9,-1.75);
    float pane=fract((lp.x+.01)/1.28+.5);
    float jamb=.77+.23*smoothstep(.03,.62,pane);
    float shadow=.37+.63*smoothstep(-1.26,.94,lp.y+.22*lp.x);
    float sky=.15+.79*pow(max(al,.002),.69)/(1.+.115*al);
    vec3 daylight=(dusk?vec3(.56,.76,1.04):vec3(1.68,2.10,2.44))*sky*shadow*jamb;
    daylight+=mix(vec3(.08,.11,.15),min(source,vec3(3.2)),.44)*.46;
    float beamWeb=1.-.58*(1.-smoothstep(.006,.044+blur,abs(p.z+1.71)));
    daylight*=beamWeb;
    daylight*=.94+.06*sin(2.4*p.x+.9*p.z)*cos(.88*p.z);
    vec3 warm=dusk?vec3(3.8,1.46,.59):vec3(2.90,2.72,2.26);
    float ribs=1.-.28*(1.-smoothstep(.02,.14+blur,abs(fract((p.x+.67)/1.72+.5)-.5)*1.72));
    vec3 underDeck=neutral*(.40+bounce)*ribs;
    float bleed=roofOpening(p.xz,.24+blur*.69);
    return underDeck+(roof*.87+bleed*.13)*daylight+strip*warm;
  }
  if(hit.w==2.) {
    float sun=roofOpening(p.xz+vec2(-.47,-.28)*(roomHigh.y-p.y),.52);
    return neutral*(dusk?.33:.45)+sun*(dusk?vec3(.055,.070,.086):vec3(.105,.119,.132))+clerestorySun(p,.16)*(dusk?vec3(.02):vec3(.21,.185,.142));
  }
  bool side=hit.w==3.||hit.w==4.;
  float u=side?p.z:p.x;
  float axial=side?p.x:p.z;
  vec2 wall=vec2(u,p.y);
  float window=0.;
  float fall=0.;
  if(hit.w==6.){window=roomRect(wall-vec2(-1.65,3.26),vec2(4.91,.72),blur);fall=roomRect(wall-vec2(-1.65,3.26),vec2(4.91,.72),.165+blur);}
  if(hit.w==4.){window=roomRect(wall-vec2(-2.05,3.37),vec2(3.65,.68),blur);fall=roomRect(wall-vec2(-2.05,3.37),vec2(3.65,.68),.165+blur);}
  float frame=1.-.91*(1.-smoothstep(.024-blur*.46,.040+blur*.46,abs(fract((u+.03)/1.18+.5)-.5)*1.18));
  float horizontal=1.-.87*(1.-smoothstep(.013,.029+blur,abs(p.y-(side?3.46:3.36))));
  float louver=1.-.016*cos(p.y*35.);
  float brightFalloff=exp(-abs(p.y-3.01)*1.5);
  vec3 wallBase=neutral*(.47+.22*smoothstep(0.,5.,p.y)+.47*brightFalloff)*louver;
  float lower=1.-smoothstep(.32,.42,p.y);
  wallBase*=1.-.33*lower;
  // Keep the outdoor horizon straight and slightly below the clerestory.
  // Glazing haze adds the integrated radiance of the sky to the transmitted
  // view. Seed transmittance by physical pane to represent an aged laminated
  // window without shimmer under camera movement.
  if(fall>.001){
    // The clerestory looks over a treeline. Its angular image remains
    // fixed to world directions as the eye or a reflected ray crosses panes.
    vec3 outdoors=normalize(vec3(d.x,d.y+.018,d.z));
    vec3 photo=atlasRadiance(outdoors,0,clamp(level+.06,.64,5.1));
    float photoL=dot(photo,vec3(.2126,.7152,.0722));
    photo=mix(vec3(photoL),photo,.65);
    vec3 glazing=dusk?vec3(.065,.092,.13)+photo*vec3(.13,.18,.25):
                       vec3(.074,.087,.095)+photo*vec3(.78,.86,.88);
    float pane=.89+.15*fract(sin(floor((u+.03)/1.18+.5)*71.34+7.12)*2897.);
    float reveal=clamp((p.y-(side?2.70:2.54))/.16,0.,1.);
    return mix(wallBase,glazing*pane*(.75+.25*reveal),(.91*window+.09*fall)*frame*horizontal);
  }
  // A secondary bank of glazing throws soft oblique patches onto the dark
  // concrete opposite, interleaved with the silhouettes of its front mullions.
  float wash=roomRect(vec2(u+.95*p.y+.65,p.y-.60),vec2(5.5,1.68),.51);
  float slats=.43+.57*smoothstep(.035,.49,abs(fract((u+.95*p.y)/2.95+.5)-.5)*2.95);
  float spill=wash*slats*(hit.w==6.?1.:hit.w==3.?.76:.21);
  return wallBase+spill*(dusk?vec3(.021,.031,.041):vec3(.086,.080,.063));
}
vec3 photographicRadiance(vec3 d,int mode,float level){
  return studioRadiance(vec3(0.,.80,0.),d,mode,level);
}
`;
