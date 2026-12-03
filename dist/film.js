// Subpixel camera sampling. History lives in the unjittered camera space.
const pattern = [[-.375,-.125],[.125,.375],[.375,-.375],[-.125,.125]];
const vertex = `#version 300 es
out vec2 uv;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  uv=p;gl_Position=vec4(2.*p-1.,0,1);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform highp sampler2D frame, history, solid, water;
uniform mat4 invView, proj, lastView, lastProjection;
uniform vec2 pixel;
uniform float origin, persistence, focusD, lensPixels;
uniform int floatDepth;
float luminance(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
float nearestDepth(vec2 uv){
  float solidZ=proj[3][2]/(2.*texture(solid,uv).r-1.+proj[2][2]);
  ivec2 surfaceSize=textureSize(water,0);
  vec4 d=texelFetch(water,clamp(ivec2(uv*vec2(surfaceSize)),ivec2(0),surfaceSize-1),0);
  float z=solidZ;
  if(d.a>.5)z=min(z,origin+(floatDepth==1?d.r:dot(d.rg,vec2(15.9375,.062255859375)))/d.a);
  return clamp(z,.1,60.);
}
void main(){
  vec3 c=texture(frame,uv).rgb;
  float z=nearestDepth(uv);
  float coc=clamp(lensPixels*abs(1./z-1./focusD),0.,5.);
  // Gather a finite lens footprint around the focus plane. Reject unrelated
  // closer surfaces when filtering a distant background edge.
  if(coc>.62){
    vec3 sum=c;float total=1.;
    for(int i=0;i<8;i++){
      float a=float(i)*2.39996323,rad=sqrt((float(i)+.5)/8.);
      vec2 q=uv+vec2(cos(a),sin(a))*rad*coc*pixel;
      float sampleZ=nearestDepth(q);
      float w=smoothstep(-max(.09,.07*z),0.,sampleZ-z);
      sum+=texture(frame,q).rgb*w;total+=w;
    }
    c=mix(c,sum/total,smoothstep(.62,1.5,coc));
  }
  // Store log depth in alpha, which gives useful relative precision out to the room.
  float depthCode=log2(1.+z)/6.;
  vec3 v=vec3((uv*2.-1.)/vec2(proj[0][0],proj[1][1]),-1.)*z;
  vec4 previous=lastView*invView*vec4(v,1.);
  vec4 clip=lastProjection*previous;
  vec2 prevUv=.5+.5*clip.xy/max(.01,clip.w);
  vec4 h=texture(history,clamp(prevUv,vec2(0),vec2(1)));
  float previousZ=exp2(h.a*6.)-1.;
  float error=abs(previousZ+previous.z)/max(.4,-previous.z);
  float valid=1.-smoothstep(.019,.06,error);
  if(any(lessThan(prevUv,vec2(0))) || any(greaterThan(prevUv,vec2(1))) || clip.w<=0.)valid=0.;
  vec3 l=texture(frame,uv-vec2(pixel.x,0)).rgb,r=texture(frame,uv+vec2(pixel.x,0)).rgb;
  vec3 u=texture(frame,uv+vec2(0,pixel.y)).rgb,b=texture(frame,uv-vec2(0,pixel.y)).rgb;
  vec3 lo=min(c,min(min(l,r),min(u,b))),hi=max(c,max(max(l,r),max(u,b)));
  vec3 midpoint=(hi+lo)*.5,extent=max((hi-lo)*.5,vec3(.0035));
  vec3 offset=h.rgb-midpoint, unit=abs(offset)/extent;
  vec3 clipped=midpoint+offset/max(1.,max(unit.x,max(unit.y,unit.z)));
  // Rapid changes in specular light or foam are poor candidates for reuse.
  float contrast=luminance(hi-lo), residual=abs(luminance(h.rgb-c));
  float reactive=smoothstep(.015,.10+contrast*.36,residual);
  float w=persistence*valid*mix(1.,.18,reactive);
  result=vec4(mix(c,clipped,w),depthCode);
}`;
function program(gl){
  const p=gl.createProgram();
  for(const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const s=gl.createShader(type);gl.shaderSource(s,code);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p,s);gl.deleteShader(s);
  }
  gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;
}
function target(gl,w,h){
  const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
  for(const [p,v] of [[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,p,v);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  const fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Could not allocate the antialiasing target.');
  return {tex,fbo};
}
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function normalized(v){const k=1/Math.hypot(...v);return v.map(x=>x*k);}
export class FilmResolve{
  constructor(gl){
    this.gl=gl;this.program=program(gl);this.vao=gl.createVertexArray();this.targets=[];
    this.u={};for(const n of ['frame','history','solid','water','invView','proj','lastView','lastProjection','pixel','origin','persistence','floatDepth','focusD','lensPixels'])this.u[n]=gl.getUniformLocation(this.program,n);
    gl.useProgram(this.program);['frame','history','solid','water'].forEach((n,i)=>gl.uniform1i(this.u[n],i));this.reset();
  }
  reset(){this.prev=null;this.sample=0;}
  begin(p){
    if(p.quality==='low'){this.reset();return {...p,outputFramebuffer:null};}
    const gl=this.gl,w=p.width,h=p.height;
    if(w!==this.w || h!==this.h){
      for(const obj of this.targets){gl.deleteFramebuffer(obj.fbo);gl.deleteTexture(obj.tex);}
      this.targets=[target(gl,w,h),target(gl,w,h),target(gl,w,h)];this.w=w;this.h=h;this.index=0;this.reset();
    }
    if(this.prev && (this.prev.lightMode!==p.lightMode || p.time<this.prev.time || p.time-this.prev.time>.18))this.reset();
    this.stable=p;
    const [jx,jy]=pattern[this.sample++%pattern.length],m=p.invView;
    const oldX=[m[0],m[1],m[2]],oldY=[m[4],m[5],m[6]],oldZ=[m[8],m[9],m[10]];
    const z=normalized(oldZ.map((c,i)=>c+oldX[i]*2*jx/(w*p.proj[0])+oldY[i]*2*jy/(h*p.proj[5])));
    const x=normalized(cross(oldY,z)),y=cross(z,x),e=p.eye;
    const invView=new Float32Array([...x,0,...y,0,...z,0,...e,1]);
    const view=new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,e),-dot(y,e),-dot(z,e),1]);
    return {...p,view,invView,outputFramebuffer:this.targets[0].fbo};
  }
  present(p){
    if(!p.outputFramebuffer)return;
    const gl=this.gl,s=this.stable,old=this.prev||s,read=this.targets[1+this.index],write=this.targets[2-this.index];
    gl.bindFramebuffer(gl.FRAMEBUFFER,write.fbo);gl.viewport(0,0,this.w,this.h);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);gl.useProgram(this.program);
    [this.targets[0].tex,read.tex,p.sceneDepth,p.waterDepth].forEach((t,i)=>{gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,t);});
    gl.uniformMatrix4fv(this.u.invView,false,s.invView);gl.uniformMatrix4fv(this.u.proj,false,s.proj);
    gl.uniformMatrix4fv(this.u.lastView,false,old.view);gl.uniformMatrix4fv(this.u.lastProjection,false,old.proj);
    gl.uniform2f(this.u.pixel,1/this.w,1/this.h);gl.uniform1f(this.u.origin,p.waterDepthOrigin);gl.uniform1i(this.u.floatDepth,p.waterDepthFloat?1:0);
    gl.uniform1f(this.u.focusD,p.focusDepth || Math.hypot(...p.eye));
    gl.uniform1f(this.u.lensPixels,(p.lensRadius || 0)*p.proj[5]*this.h*.5);
    const weight = !this.prev ? 0 : (this.prev.time === s.time ? .77 : .55);
    gl.uniform1f(this.u.persistence,weight);
    gl.drawArrays(gl.TRIANGLES,0,3);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,write.fbo);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null);
    gl.blitFramebuffer(0,0,this.w,this.h,0,0,this.w,this.h,gl.COLOR_BUFFER_BIT,gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
    this.prev=s;this.index=1-this.index;
  }
}
