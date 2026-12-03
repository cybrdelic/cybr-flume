import {environmentGLSL} from './scene.js';
import {bindPhotographicEnvironment} from './environment-map.js';

import {SprayDynamics} from './spray-dynamics.js';

const vertex=`#version 300 es
precision highp float;
layout(location=0) in vec4 releasePoint;
layout(location=1) in vec4 releaseVelocity;
uniform mat4 viewMatrix, projection;
uniform vec2 outputSize;
uniform float simTime;
out float eyeDepth, dropRadius, opacity, pixelRadius;
out vec3 incident;
void main(){
  float t=simTime-releaseVelocity.w;
  vec3 p=releasePoint.xyz+releaseVelocity.xyz*t/(1.+.25*max(t,0.));
  p.y=releasePoint.y+releaseVelocity.y*t-4.905*t*t;
  vec3 eyePoint=(viewMatrix*vec4(p,1)).xyz;
  eyeDepth=-eyePoint.z;
  incident=normalize(eyePoint);
  gl_Position=projection*vec4(eyePoint,1);
  dropRadius=releasePoint.w;
  float diameter=releasePoint.w*outputSize.y*projection[1][1]/max(eyeDepth,.09);
  // Integrate sub-pixel area instead of turning tiny droplets into opaque pixels.
  pixelRadius=.5*diameter;
  gl_PointSize=clamp(diameter+1.4,2.,18.);
  opacity=smoothstep(0.,.037,t)*(1.-smoothstep(.94,1.08,t));
  if(t<0. || t>1.08) gl_Position=vec4(3.,3.,3.,1.);
}`;

const fragment=`#version 300 es
precision highp float;
precision highp int;
in float eyeDepth, dropRadius, opacity, pixelRadius;
in vec3 incident;
uniform mat4 invView, projection;
uniform highp sampler2D sceneDepth, sceneColor, waterDepth;
uniform vec2 outputSize;
uniform float waterOrigin;
uniform int packedDepth, hasWaterDepth, lightMode;
out vec4 outColor;
${environmentGLSL}
vec3 mapColor(vec3 c){return pow(clamp(c*(2.51*c+.03)/(c*(2.43*c+.59)+.14),0.,1.),vec3(1./2.2));}
void main(){
  float pointSize=clamp(2.*pixelRadius+1.4,2.,18.);
  vec2 dp=(gl_PointCoord-.5)*pointSize;
  float dist=length(dp);
  float alpha=1.-smoothstep(max(0.,pixelRadius-.6),pixelRadius+.6,dist);
  if(pixelRadius<.5) alpha*=clamp(4.*pixelRadius*pixelRadius,0.,1.);
  if(alpha*opacity<.003) discard;
  vec2 nxy=vec2(dp.x,-dp.y)/max(.36,pixelRadius);
  nxy*=min(1.,.995/max(length(nxy),.001));
  vec3 N=vec3(nxy,sqrt(max(0.,1.-dot(nxy,nxy))));
  vec2 uv=gl_FragCoord.xy/outputSize;
  float z=eyeDepth-N.z*dropRadius;
  float bg=texture(sceneDepth,uv).r;
  float opaqueZ=projection[3][2]/(2.*bg-1.+projection[2][2]);
  if(z>opaqueZ+.001)discard;
  if(hasWaterDepth==1){
    ivec2 size=textureSize(waterDepth,0);
    vec4 d=texelFetch(waterDepth,clamp(ivec2(uv*vec2(size)),ivec2(0),size-1),0);
    float wz=waterOrigin+(packedDepth==1?dot(d.rg,vec2(15.9375,.062255859375)):d.r)/max(d.a,.0001);
    if(d.a>.40 && z>wz+.001) discard;
  }
  vec3 V=normalize(incident);
  vec3 wr=mat3(invView)*reflect(V,N), wt=mat3(invView)*refract(V,N,1./1.333);
  float cosine=clamp(dot(-V,N),0.,1.);
  float fresnel=.0204+.9796*pow(1.-cosine,5.);
  vec2 bend=.014*nxy/(1.+.30*eyeDepth);
  vec3 transmitted=mix(texture(sceneColor,clamp(uv+bend,.001,.999)).rgb,mapColor(environment(wt,lightMode)),.42);
  // Reflected dark flags define the rim; bright glints are limited to light-card angles.
  vec3 water=mix(transmitted*(.84+.15*cosine),mapColor(environment(wr,lightMode)),fresnel);
  float coverage=clamp(alpha*opacity*(.54+.38*fresnel),0.,.93);
  outColor=vec4(water,coverage);
}`;

function makeProgram(gl) {
  const p=gl.createProgram(), shaders=[];
  for(const [kind,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const s=gl.createShader(kind);gl.shaderSource(s,source);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) {
      const reason=gl.getShaderInfoLog(s);gl.deleteShader(s);gl.deleteProgram(p);throw new Error(reason);
    }
    shaders.push(s);gl.attachShader(p,s);
  }
  gl.linkProgram(p);
  for(const s of shaders)gl.deleteShader(s);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) {
    const reason=gl.getProgramInfoLog(p);gl.deleteProgram(p);throw new Error(reason);
  }
  return p;
}

export class BreakerSpray extends SprayDynamics {
  constructor(gl=null) {
    super();
    this.gl=gl;
    if(!gl)return;
    this.program=makeProgram(gl);this.vao=gl.createVertexArray();this.buffer=gl.createBuffer();
    gl.bindVertexArray(this.vao);gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER,this.payload.byteLength,gl.DYNAMIC_DRAW);
    for(let i=0;i<2;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,32,16*i);}
    gl.bindVertexArray(null);
    this.uniforms={};
    for(const name of ['viewMatrix','projection','outputSize','simTime','invView','sceneDepth','sceneColor','waterDepth','waterOrigin','packedDepth','hasWaterDepth','lightMode'])
      this.uniforms[name]=gl.getUniformLocation(this.program,name);
    gl.useProgram(this.program);
    gl.uniform1i(this.uniforms.sceneDepth,0);gl.uniform1i(this.uniforms.sceneColor,1);gl.uniform1i(this.uniforms.waterDepth,2);
  }

  applySnapshot(snapshot){
    this.count=snapshot.sprayCount;this.previousTime=snapshot.time;
    if(!this.gl){this.payload.set(snapshot.sprayVertices);return;}
    if(this.count){const gl=this.gl;gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,snapshot.sprayVertices);}
    this.dirty=false;
  }

  render({width,height,view,proj,invView,time,lightMode=0,sceneDepth,sceneTexture,waterDepth=null,waterDepthOrigin=0,waterDepthFloat=false,outputFramebuffer=null}) {
    if(!this.gl || !this.count || !sceneDepth || !sceneTexture)return;
    const gl=this.gl,u=this.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER,outputFramebuffer);gl.viewport(0,0,width,height);gl.useProgram(this.program);
    bindPhotographicEnvironment(gl,this.program);
    gl.bindVertexArray(this.vao);
    if(this.dirty){
      gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,this.payload,0,this.count*8);this.dirty=false;
    }
    gl.uniformMatrix4fv(u.viewMatrix,false,view);gl.uniformMatrix4fv(u.projection,false,proj);gl.uniformMatrix4fv(u.invView,false,invView);
    gl.uniform1f(u.simTime,Number.isFinite(time)?time:this.previousTime);gl.uniform2f(u.outputSize,width,height);
    gl.uniform1i(u.hasWaterDepth,waterDepth?1:0);gl.uniform1f(u.waterOrigin,waterDepthOrigin);gl.uniform1i(u.packedDepth,waterDepthFloat?0:1);gl.uniform1i(u.lightMode,lightMode);
    for(const [i,t] of [[0,sceneDepth],[1,sceneTexture],[2,waterDepth||sceneTexture]]){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,t);}
    gl.disable(gl.DEPTH_TEST);gl.depthMask(false);gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS,0,this.count);
    gl.disable(gl.BLEND);gl.depthMask(true);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
  }

  dispose() {
    if(!this.gl)return;
    this.gl.deleteVertexArray(this.vao);this.gl.deleteBuffer(this.buffer);this.gl.deleteProgram(this.program);
  }
}
