// A bounded ray integral directly through the deposited liquid field. Both the
// entrance depth and the integrated optical length feed the shared water shader.
const vs=`#version 300 es
out vec2 uv;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=p;gl_Position=vec4(2.*p-1.,0,1);}`;
const fs=`#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
uniform highp sampler3D liquid;
uniform mat4 invView,proj;
uniform vec3 eye;
uniform float origin;
uniform bool floating;
layout(location=0) out vec4 depth;
layout(location=1) out vec4 thickness;
void main(){
  vec3 dir=mat3(invView)*vec3((uv*2.-1.)/vec2(proj[0][0],proj[1][1]),-1.);
  vec3 size=vec3(5.2,2.8,2.8),mn=vec3(-2.6,0.,-1.4);
  vec3 inv=sign(dir+vec3(1e-12))/max(abs(dir),vec3(1e-8));
  vec3 lo=(mn-eye)*inv,hi=(mn+size-eye)*inv,sm=min(lo,hi),lg=max(lo,hi);
  float a=max(.1,max(sm.x,max(sm.y,sm.z))),b=min(lg.x,min(lg.y,lg.z));
  depth=vec4(0);thickness=vec4(0);
  if(a>=b)return;
  float rayLength=length(dir),interval=b-a;
  int steps=clamp(int(ceil(interval*rayLength/.098)),2,84);
  float dt=interval/float(steps);vec3 dx=dir/size;
  vec3 q=(eye+a*dir-mn)/size;
  float last=texture(liquid,q).r,edge=.38,front=last>edge?a:-1.;
  float integral=0.;
  for(int i=0;i<84;i++){
    if(i>=steps)break;
    float v=texture(liquid,q+(float(i)+1.)*dt*dx).r;
    if(front<0. && v>=edge){
      float f=clamp((edge-last)/max(v-last,1e-5),0.,1.);
      front=a+(float(i)+f)*dt;
    }
    integral+=.5*(smoothstep(.19,.61,last)+smoothstep(.19,.61,v));last=v;
  }
  if(front<=0.)return;
  if(floating)depth=vec4(front-origin,0.,0.,1.);
  else{
    float qd=clamp(floor((front-origin)*4096.+.5),1.,65535.);
    depth=vec4(floor(qd/256.)/255.,mod(qd,256.)/255.,0.,1.);
  }
  thickness=vec4(clamp(integral*dt*rayLength*.23,0.,1.),0,0,1);
}`;
function setup(gl){
  const p=gl.createProgram();
  for(const [code,type] of [[vs,gl.VERTEX_SHADER],[fs,gl.FRAGMENT_SHADER]]){
    const s=gl.createShader(type);gl.shaderSource(s,code);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));gl.attachShader(p,s);gl.deleteShader(s);
  }
  gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p;
}
export class FastFront{
  constructor(gl,floatDepth){
    this.gl=gl;this.floatDepth=floatDepth;this.program=setup(gl);this.vao=gl.createVertexArray();this.fb=gl.createFramebuffer();
    this.uniforms={};for(const key of ['liquid','invView','proj','eye','origin','floating'])this.uniforms[key]=gl.getUniformLocation(this.program,key);
  }
  resize(width,height){
    const gl=this.gl;
    const allocate=(index,old,fp)=>{
      if(old)gl.deleteTexture(old);
      const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
      gl.texImage2D(gl.TEXTURE_2D,0,fp?gl.RGBA32F:gl.RGBA8,width,height,0,gl.RGBA,fp?gl.FLOAT:gl.UNSIGNED_BYTE,null);
      for(const [param,val] of [[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,param,val);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+index,gl.TEXTURE_2D,t,0);return t;
    };
    this.texture=allocate(0,this.texture,this.floatDepth);this.thicknessTexture=allocate(1,this.thicknessTexture,false);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Could not allocate volume surface.');
    this.width=width;this.height=height;
  }
  render({width,height,invView,proj,eye,volumeTexture}){
    const gl=this.gl,u=this.uniforms;gl.bindFramebuffer(gl.FRAMEBUFFER,this.fb);
    const w=Math.max(2,Math.round(width*.72)),h=Math.max(2,Math.round(height*.72));
    if(this.width!==w || this.height!==h)this.resize(w,h);
    gl.viewport(0,0,w,h);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.DITHER);
    gl.colorMask(true,true,true,true);gl.useProgram(this.program);gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_3D,volumeTexture);
    const origin=Math.max(0,Math.hypot(eye[0],eye[1]-.65,eye[2])-4.7);
    gl.uniformMatrix4fv(u.invView,false,invView);gl.uniformMatrix4fv(u.proj,false,proj);gl.uniform3fv(u.eye,eye);
    gl.uniform1i(u.liquid,0);gl.uniform1i(u.floating,this.floatDepth?1:0);gl.uniform1f(u.origin,origin);
    gl.drawArrays(gl.TRIANGLES,0,3);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);
    return {texture:this.texture,thicknessTexture:this.thicknessTexture,width:w,height:h,origin,floatDepth:this.floatDepth};
  }
}
