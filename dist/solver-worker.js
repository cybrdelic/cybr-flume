/* Three-dimensional FLIP / PIC water tank. All lengths are metres, time is seconds.
   A staggered MAC grid stores face velocities. Markers carry momentum and aeration.
   The worker constructor may use classic or module mode. It has no dependencies. */
'use strict';

const WIDTH = 5.2, HEIGHT = 2.8, DEPTH = 2.8;
const PROBE_RADIUS=.32, PROBE_SPEED=3.6, PROBE_ACCEL=37;
const SETTINGS = {
  low:    { nx: 28, ny: 15, nz: 15, spacing: 0.104, iterations: 13 },
  medium: { nx: 36, ny: 19, nz: 19, spacing: 0.082, iterations: 18 },
  high:   { nx: 46, ny: 25, nz: 25, spacing: 0.064, iterations: 24 }
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const square = x => x * x;

function seededNoise(seed) {
  return function () {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
}

// A single-valued steep wave packet. Its overturning jet emerges during the
// short FLIP preroll from a depth-increasing, initially solenoidal orbital field.
function crestPosition(z) {
  return -1.30+.25*z+.12*Math.sin(2.7*z+.8)+.047*Math.sin(4.8*z-.50);
}
function crestSlope(z) {
  return .25+.324*Math.cos(2.7*z+.8)+.2256*Math.cos(4.8*z-.50);
}
function surgeHeight(x,z) {
  const d=x-crestPosition(z);
  const section=Math.exp(-square((z+.14)/1.18));
  const height=1.06+.34*section+.05*Math.sin(3.3*z+.44);
  const width=d<0 ? .99+.14*section : .34+.12*(1-section);
  return .495+.045*Math.cos(2.02*x-.82*z)+height*Math.exp(-square(d/width))
    +.09*Math.exp(-square((x-.93+.3*z)/.46));
}

function initialLiquid(x, y, z, preset) {
  if (preset === 'drop') {
    const pool = 0.66 + .024 * Math.cos(2.1*x + 1.5*z);
    const ball = square((x - .16)/.51) + square((y - 1.93)/.47) + square((z + .06)/.5);
    return y < pool || ball < 1;
  }
  if (preset === 'cross') {
    const d1 = x + .79 + z*.44, d2 = z - .62 - x*.16;
    return y < .54 + .79*Math.exp(-square(d1/.59)) + .59*Math.exp(-square(d2/.45));
  }
  return y<surgeHeight(x,z);
}


// Optional scalar WebAssembly kernels with the JS reference implementations below.
// Transfer uses f32 and caches one cell offset and three interpolation fractions
// per component per marker. The pressure and particle kernels use f64 arithmetic
// and round only at the same typed-array stores as their JS counterparts.
let transferModule;
function installFastTransfer(tank) {
  if (typeof WebAssembly === 'undefined') return;
  try {
    if (!transferModule) {
      const bytes=Uint8Array.from(atob('AGFzbQEAAAABbQZgEn9/f39/f39/f319fX19fX19fwBgDX9/f39/f39/f3x8fHwAYA1/f39/f39/f398fHx8AXxgCn9/f39/f398fHwAYA1/f39/f398fHx8fHx8AGAUf39/f39/f39/f3x8fHx8fHx8fHwCfHwCDwEDZW52Bm1lbW9yeQIAAQMIBwAAAQIDBAUHVwcHc2NhdHRlcgAABmdhdGhlcgABDnNtb290aFByZXNzdXJlAAIQcmVzdHJpY3RSZXNpZHVhbAADCGNsYXNzaWZ5AAQIc2VwYXJhdGUABQZhZHZlY3QABgr4FweDBQILfxl9IAFBBGwhGiACQQRsIRsgGiAbaiEcA0AgAyoCACAJlCAMkiEdIB2oIRMgHSATspMhIEMAAIA/ICCTISMgAyoCBCAKlCANkiEeIB6oIRQgHiAUspMhIUMAAIA/ICGTISQgAyoCCCALlCAOkiEfIB+oIRUgHyAVspMhIkMAAIA/ICKTISUgE0EEbCAUIBpsIBUgG2xqaiEWIBYgBWohFyAWIAZqIRggFiAHaiEZICQgJZQhJiAhICWUIScgJCAilCEoICEgIpQhKSAjICaUISogICAmlCErICMgJ5QhLCAgICeUIS0gIyAolCEuICAgKJQhLyAjICmUITAgICAplCExIBEgFjYCACARICA4AgQgESAhOAIIIBEgIjgCDCAEKgIAITIgFyAXKgIAICogMpSSOAIAIBggGCoCACAqkjgCACAXIBcqAgQgKyAylJI4AgQgGCAYKgIEICuSOAIEIBcgGmogFyAaaioCACAsIDKUkjgCACAYIBpqIBggGmoqAgAgLJI4AgAgFyAaaiAXIBpqKgIEIC0gMpSSOAIEIBggGmogGCAaaioCBCAtkjgCBCAXIBtqIBcgG2oqAgAgLiAylJI4AgAgGCAbaiAYIBtqKgIAIC6SOAIAIBcgG2ogFyAbaioCBCAvIDKUkjgCBCAYIBtqIBggG2oqAgQgL5I4AgQgFyAcaiAXIBxqKgIAIDAgMpSSOAIAIBggHGogGCAcaioCACAwkjgCACAXIBxqIBcgHGoqAgQgMSAylJI4AgQgGCAcaiAYIBxqKgIEIDGSOAIEIBFBEGohESADQRBqIQMgBEEEaiEEIAhBBGohCCASQQFqIRIgEiAASQ0ACwvPAwILfxl9IAFBBGwhGiACQQRsIRsgGiAbaiEcA0AgESgCACEWIBYgBWohFyAWIAZqIRggFiAHaiEZIBEqAgQhICARKgIIISEgESoCDCEiQwAAgD8gIJMhI0MAAIA/ICGTISRDAACAPyAikyElICQgJZQhJiAhICWUIScgJCAilCEoICEgIpQhKSAjICaUISogICAmlCErICMgJ5QhLCAgICeUIS0gIyAolCEuICAgKJQhLyAjICmUITAgICAplCExIAQqAgAhMiAqIBcqAgCUICsgFyoCBJSSICwgFyAaaioCAJSSIC0gFyAaaioCBJSSIC4gFyAbaioCAJSSIC8gFyAbaioCBJSSIDAgFyAcaioCAJSSIDEgFyAcaioCBJSSITMgKiAZKgIAlCArIBkqAgSUkiAsIBkgGmoqAgCUkiAtIBkgGmoqAgSUkiAuIBkgG2oqAgCUkiAvIBkgG2oqAgSUkiAwIBkgHGoqAgCUkiAxIBkgHGoqAgSUkiE0IDMgDyAyIDSTlJIhNSAEIDU4AgAgCCAzIBAgBCoCACAzk5SSOAIAIBFBEGohESADQRBqIQMgBEEEaiEEIAhBBGohCCASQQFqIRIgEiAASQ0ACwu8AQIEfwV8A0AgASgCACEOIAFBBGohASACQQQgDmxqIQ8gBEEEIA5saioCALshEiAPQQRrKgIAuyAPQQRqKgIAu6AgCaIgD0EEIAdsayoCALsgD0EEIAdsaioCALugIAqioCAPQQQgCGxrKgIAuyAPQQQgCGxqKgIAu6AgC6KgIREgA0EEIA5saioCALsgEaAgEqIgDyoCALuhIRMgDyAPKgIAuyAMIBOioLY4AgAgDUEBaiENIA0gAEgNAAsL3wECBH8FfANAIAEoAgAhDiABQQRqIQEgAkEEIA5saiEPIARBBCAObGoqAgC7IRIgD0EEayoCALsgD0EEaioCALugIAmiIA9BBCAHbGsqAgC7IA9BBCAHbGoqAgC7oCAKoqAgD0EEIAhsayoCALsgD0EEIAhsaioCALugIAuioCERIANBBCAObGoqAgC7IBGgIBKiIA8qAgC7oSETIBMgEqMhFCAGQQQgBUEEIA5saigCAGxqIRAgECAQKgIAuyAUoLY4AgAgFSAUIBSioCEVIA1BAWohDSANIABIDQALIBULtQECBn8BfANAIAEqAgC7RM3MzMzMzARAoCAHoqpBAWohDCABQQRqKgIAuyEQIBAgCKKqQQFqIQ0gAUEIaioCALtEZmZmZmZm9j+gIAmiqkEBaiEOIAwgDSAFbGogDiAGbGohCyACIAs2AgAgAyALakEBOgAAIARBBCAMIA4gBWxqbGohDyAPKgIAuyAQYwRAIA8gELY4AgALIAFBEGohASACQQRqIQIgCkEBaiEKIAogAEgNAAsL4AMCCH8GfANAIAFBECANbGohDiAOKgIAuyAGoiAHoKohECAOQQRqKgIAuyAGoiAIoKohESAOQQhqKgIAuyAGoiAJoKohEiACQQQgECARIARsaiASIAVsamxqIRMgEygCACEUIANBBCANbGogFDYCACATIA02AgAgFEEATgRAA0AgAUEQIBRsaiEPIA4qAgC7IA8qAgC7oSEVIA5BBGoqAgC7IA9BBGoqAgC7oSEWIA5BCGoqAgC7IA9BCGoqAgC7oSEXIBUgFaIgFiAWoqAgFyAXoqAhGCAYIAtjBEAgGEQR6i2BmZdxPWMEQETxaOOItfjkPiEVRAAAAAAAAAAAIRZEAAAAAAAAAAAhF0S7vdfZ33zbPSEYCyAYnyEZIAwgCiAZoUQzMzMzMzPTP6KkIBmjIRogFSAaoiEVIBYgGqIhFiAXIBqiIRcgDiAOKgIAuyAVoLY4AgAgDkEEaiAOQQRqKgIAuyAWoLY4AgAgDkEIaiAOQQhqKgIAuyAXoLY4AgAgDyAPKgIAuyAVobY4AgAgD0EEaiAPQQRqKgIAuyAWobY4AgAgD0EIaiAPQQhqKgIAuyAXobY4AgALIANBBCAUbGooAgAhFCAUQQBODQALCyANQQFqIQ0gDSAASA0ACwvnBgIBfxN8RHsUrkfheoQ/ISYDQCACKgIAuyEYIAUqAgC7IRsgAUEAaioCALsgGyAKoqAhFSAVIA5jBEAgDiEVIBhEAAAAAAAAAABjBEBEAAAAAAAAAAAhGCACRAAAAAAAAAAAtjgCAAsLIBUgD2QEQCAPIRUgGEQAAAAAAAAAAGQEQEQAAAAAAAAAACEYIAJEAAAAAAAAAAC2OAIACwsgAUEAaiAVtjgCACAbmSALoiEfIB8gJ2QEQCAfIScLIAMqAgC7IRkgBioCALshHCABQQRqKgIAuyAcIAqioCEWIBYgEGMEQCAQIRYgGUQAAAAAAAAAAGMEQEQAAAAAAAAAACEZIANEAAAAAAAAAAC2OAIACwsgFiARZARAIBEhFiAZRAAAAAAAAAAAZARARAAAAAAAAAAAIRkgA0QAAAAAAAAAALY4AgALCyABQQRqIBa2OAIAIByZIAyiISAgICAnZARAICAhJwsgBCoCALshGiAHKgIAuyEdIAFBCGoqAgC7IB0gCqKgIRcgFyASYwRAIBIhFyAaRAAAAAAAAAAAYwRARAAAAAAAAAAAIRogBEQAAAAAAAAAALY4AgALCyAXIBNkBEAgEyEXIBpEAAAAAAAAAABkBEBEAAAAAAAAAAAhGiAERAAAAAAAAAAAtjgCAAsLIAFBCGogF7Y4AgAgHZkgDaIhISAhICdkBEAgISEnCyAYIBiiIBkgGaKgIBogGqKgIR4gHiAmZARAIB4hJgsgCUEEIAgoAgBsaioCALshI0QAAAAAAAAAACEkRM3MzMzMzPA/ISUgI0QAAAAAAAAAAGQEQESamZmZmZnhPyElIBggG6EhHyAZIByhISAgGiAdoSEhIB8gH6IgICAgoqAgISAhoqAhIiAjRAAAAAAAAPA/RAAAAAAAAAAAIB5EAAAAAAAABEChpUTsUbgehevBP6IgIkSuR+F6FK7XP6KgpKIhJAsgAUEMakQAAAAAAADwP0QAAAAAAAAAACABQQxqKgIAu0QAAAAAAADwPyAKICWioaIgCiAkokTNzMzMzMwEQKKgpaS2OAIAIBRBAWohFCABQRBqIQEgAkEEaiECIANBBGohAyAEQQRqIQQgBUEEaiEFIAZBBGohBiAHQQRqIQcgCEEEaiEIIBQgAEgNAAsgJp8gJws='),c=>c.charCodeAt(0));
      transferModule=new WebAssembly.Module(bytes);
    }
    const groups = ['velocity', 'transport', 'grid', 'before', 'mass'];
    const fields = ['particleCell', 'fluid', 'active', 'columnTop', 'head', 'next',
      'pressure', 'lastPressure', 'rhs', 'invDiag', 'surfaceAmount'];
    const scalarFields = fields.map(key => tank[key]).concat(tank.coarse.index, tank.coarse.rhs);
    const stencilBytes = tank.count * 16;
    let size = tank.position.byteLength + 3 * stencilBytes;
    for (const array of scalarFields) size += array.byteLength + 4;
    for (const group of groups) for (const array of tank[group]) size += array.byteLength;
    const memory = new WebAssembly.Memory({initial: Math.ceil(size / 65536)});
    const kernels = new WebAssembly.Instance(transferModule, {env: {memory}}).exports;
    let offset = 0;
    function copyIntoMemory(source) {
      offset = (offset + 3) & ~3;
      const view = new source.constructor(memory.buffer, offset, source.length);
      offset += view.byteLength;
      view.set(source);
      return view;
    }
    const shared = {position: copyIntoMemory(tank.position)};
    for (const group of groups) shared[group] = tank[group].map(copyIntoMemory);
    for (const field of fields) shared[field] = copyIntoMemory(tank[field]);
    const coarse = {...tank.coarse, index: copyIntoMemory(tank.coarse.index), rhs: copyIntoMemory(tank.coarse.rhs)};
    offset = (offset + 3) & ~3;
    const stencilOffsets = [offset, offset + stencilBytes, offset + 2 * stencilBytes];
    Object.assign(tank, shared, {kernels, coarse, stencilOffsets});
  } catch {
    // Browsers with WebAssembly disabled run the equivalent scalar JS transfer.
  }
}

class FlipTank {
  constructor(preset='surge', quality='medium', preroll=true, history=false) {
    this.quality = SETTINGS[quality] ? quality : 'medium';
    Object.assign(this, SETTINGS[this.quality]);
    this.preset = ['surge','drop','cross'].includes(preset) ? preset : 'surge';
    this.sx = this.nx + 2;
    this.sz = this.sx*(this.ny + 2);
    this.cells = this.sz*(this.nz + 2);
    this.hx = WIDTH/this.nx; this.hy = HEIGHT/this.ny; this.hz = DEPTH/this.nz;
    this.ix = 1/this.hx; this.iy = 1/this.hy; this.iz = 1/this.hz;
    this.h = Math.min(this.hx,this.hy,this.hz);
    this.radius = this.spacing*.83;
    this.time = 0;
    this.maxSpeed = 4.7;
    this.stepNumber = 0;
    this.probe=null;this.probeGrid=null;
    this.activeCount = 0;
    this.lastSubsteps = 0;
    const fgrid = () => new Float32Array(this.cells);
    this.grid = [fgrid(),fgrid(),fgrid()];
    this.before = [fgrid(),fgrid(),fgrid()];
    this.mass = [fgrid(),fgrid(),fgrid()];
    this.pressure=fgrid();this.lastPressure=fgrid();this.rhs=fgrid();
    this.baseDiag=fgrid();this.invDiag=fgrid();this.density=fgrid();
    this.faceScale=[fgrid(),fgrid(),fgrid()];
    this.surfaceAmount=fgrid();
    this.coarseX=Math.ceil(this.nx/2)+2;
    this.coarseZ=this.coarseX*(Math.ceil(this.ny/2)+2);
    const nCoarse=this.coarseZ*(Math.ceil(this.nz/2)+2);
    const coarseArray=()=>new Float32Array(nCoarse);
    this.coarse={index:new Int32Array(this.cells),diagonal:coarseArray(),inverse:coarseArray(),
      left:coarseArray(),bottom:coarseArray(),back:coarseArray(),rhs:coarseArray(),value:coarseArray(),
      active:new Int32Array(nCoarse)};
    this.projectionDt=0;this.pressureSweeps=0;this.advectiveRate=this.maxSpeed/this.h;

    this.fluid = new Uint8Array(this.cells);
    this.wall = new Uint8Array(this.cells); // Bits mark the six faces on the solid shell.
    this.active = new Int32Array(this.cells);
    this.columnTop = new Float32Array((this.nz+2)*this.sx);
    this.buildGrid();
    this.seed();
    this.prerollSeconds=0;
    this.prerollFrames=[];
    if(preroll && this.preset==='surge') {
      for(let i=0;i<13;i++){
        if(history && (i===0 || i===4 || i===8))this.prerollFrames.push({buffer:this.position.slice().buffer,time:(i-13)/60});
        this.step(1/60);
      }
      this.prerollSeconds=this.time;this.time=0;this.lastSubsteps=0;this.classify();
    }
  }

  buildGrid() {
    const ax=this.ix*this.ix, ay=this.iy*this.iy, az=this.iz*this.iz;
    for (let k=1; k<=this.nz; k++) for (let j=1; j<=this.ny; j++) for (let i=1; i<=this.nx; i++) {
      const a = i+j*this.sx+k*this.sz;
      this.coarse.index[a]=1+((i-1)>>1)+(1+((j-1)>>1))*this.coarseX+(1+((k-1)>>1))*this.coarseZ;
      this.wall[a] = (i===1) + 2*(i===this.nx) + 4*(j===1) + 8*(j===this.ny) + 16*(k===1) + 32*(k===this.nz);
      this.baseDiag[a] = (2-(i===1)-(i===this.nx))*ax + (2-(j===1)-(j===this.ny))*ay + (2-(k===1)-(k===this.nz))*az;
    }
  }

  seed() {
    const p=[], u=[], v=[], w=[];
    const rand=seededNoise(0x2c64b2b);
    const nx=Math.round(WIDTH/this.spacing), ny=Math.round(HEIGHT/this.spacing), nz=Math.round(DEPTH/this.spacing);
    const dx=WIDTH/nx, dy=HEIGHT/ny, dz=DEPTH/nz;
    for (let k=0;k<nz;k++) for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
      const x=(i+.5+.33*(rand()-.5))*dx-WIDTH/2;
      let y=(j+.5+.33*(rand()-.5))*dy;
      const z=(k+.5+.33*(rand()-.5))*dz-DEPTH/2;
      if (!initialLiquid(x,y,z,this.preset)) continue;
      // Fit the top layers of each marker column to its actual free surface.
      // A horizontal seeding lattice otherwise leaves steps even on a smooth slope.
      if (y>.29) {
        let layer=0;
        while(layer<3 && initialLiquid(x,y+(layer+1)*dy,z,this.preset))layer++;
        if(layer<3) {
          let lo=y+layer*dy,hi=lo+dy;
          for(let k=0;k<7;k++) {
            const mid=.5*(lo+hi);
            if(initialLiquid(x,mid,z,this.preset))lo=mid;else hi=mid;
          }
          const shift=(.5*(lo+hi)-y-(layer+.46)*dy);
          y+=shift*(layer===0?1:layer===1?.58:.26);
        }
      }
      const local = y > 1.14;
      let vx=0, vy=0, vz=0, foam=0;
      if (this.preset==='surge') {
        // Horizontal streamfunctions psi_x=A G(y) and psi_z=b(z) A G(y).
        // u,w are their vertical derivatives and v is minus their horizontal
        // divergence. Bottom velocity is tangent, and lateral flow vanishes at glass.
        const d=x-crestPosition(z)+.05, invLength2=1/(.90*.90);
        const amp=Math.exp(-d*d*invLength2), daX=-2*d*invLength2*amp;
        const angle=Math.PI*(z+1.4)/2.8;
        const lateral=-.25*Math.sin(angle), dlateral=-.25*Math.PI/2.8*Math.cos(angle);
        const ramp=Math.exp((y-.94)/.20), G=.32*y+.26*y*y+.62*Math.log((1+ramp)/(1+Math.exp(-.94/.20))),dG=.32+.52*y+3.1*ramp/(1+ramp);
        vx=amp*dG;vz=lateral*vx;
        vy=-(daX+dlateral*amp-lateral*daX*crestSlope(z))*G;
        // A finite clockwise roller turns the upper crest forward and the
        // leading face down. It is an initial velocity field, never a force.
        const dxv=x-crestPosition(z)-.12, dyv=y-1.28;
        const planar=1.6*(.55+.45*Math.exp(-square((z+.2)/.87)))*Math.exp(-square(dxv/0.55)-square(dyv/0.45));
        const bottom=1-Math.exp(-square(y/.3));
        vx+=planar*(2*dyv/(0.45*0.45)*bottom-2*y/.09*(1-bottom));
        vy-=planar*2*dxv/(0.55*0.55)*bottom;
      } else if (this.preset==='drop') {
        vy=local ? -1.7 : 0;
        vx=local ? .24 : 0;
      } else {
        vx=1.75*Math.exp(-square((x+.79+z*.44)/.82))*Math.min(y,1);
        vz=-1.65*Math.exp(-square((z-.62-x*.16)/.63))*Math.min(y,1);
      }
      p.push(x,y,z,foam); u.push(vx); v.push(vy); w.push(vz);
    }
    this.position=new Float32Array(p);
    this.velocity=[new Float32Array(u),new Float32Array(v),new Float32Array(w)];
    this.transport=[new Float32Array(u),new Float32Array(v),new Float32Array(w)];
    this.count=u.length;
    this.particleCell=new Int32Array(this.count);
    // Alternating bucket origins let every close pair share a bucket over eight passes.
    this.binScale=1/(1.72*this.spacing);
    this.binX=Math.ceil(WIDTH*this.binScale)+2;
    this.binZ=this.binX*(Math.ceil(HEIGHT*this.binScale)+2);
    this.head=new Int32Array(this.binZ*(Math.ceil(DEPTH*this.binScale)+2));
    this.next=new Int32Array(this.count);
    installFastTransfer(this);
    this.restNumber = this.hx*this.hy*this.hz/(dx*dy*dz);
    this.classify();
  }

  classify() {
    const n=this.count, p=this.position, f=this.fluid, active=this.active, pc=this.particleCell;
    const top=this.columnTop, sx=this.sx, sz=this.sz, ix=this.ix, iy=this.iy, iz=this.iz;
    f.fill(0); top.fill(0);
    let end=0;
    if (this.kernels && n) this.kernels.classify(n,p.byteOffset,pc.byteOffset,f.byteOffset,top.byteOffset,sx,sz,ix,iy,iz);
    else for (let b=0,id=0;id<n;id++,b+=4) {
      const i=((p[b]+2.6)*ix|0)+1, j=(p[b+1]*iy|0)+1, k=((p[b+2]+1.4)*iz|0)+1;
      const a=i+j*sx+k*sz;
      pc[id]=a;
      f[a]=1;
      const col=i+k*sx;
      if(top[col]<p[b+1]) top[col]=p[b+1];
    }
    // Dense markers outside the curved sphere can share a grid cell whose
    // center is inside the solid. Exclude those cells from the pressure domain.
    if(this.probeGrid?.count){
      const {ids,count}=this.probeGrid;
      for(let i=0;i<count;i++){f[ids[i]]=0;this.surfaceAmount[ids[i]]=0;}
    }
    // Sweep adjacent grid cells in address order. This retains locality when
    // markers from initially distant regions mix after a plunge.
    for(let a=sz+sx+1;a<this.cells-sz-sx-1;a++)if(f[a])active[end++]=a;
    this.activeCount=end;
  }

  // Transfer is linear and staggered: each component has its own eight-node stencil.
  transfer(axis, gather) {
    const p=this.position,v=this.velocity[axis], t=this.transport[axis];
    const f=this.grid[axis], m=this.mass[axis], old=this.before[axis];
    const sx=this.sx, sz=this.sz, ix=this.ix, iy=this.iy, iz=this.iz;
    const ox=2.6*ix+(axis===0?1:.5), oy=axis===1?1:.5, oz=1.4*iz+(axis===2?1:.5);
    const n=this.count;
    const flipRatio=.965, slipRatio=.1;
    if (!gather) { f.fill(0); m.fill(0); }
    if (n && this.kernels) {
      const transfer = gather ? this.kernels.gather : this.kernels.scatter;
      transfer(n,sx,sz,p.byteOffset,v.byteOffset,f.byteOffset,m.byteOffset,
        old.byteOffset,t.byteOffset,ix,iy,iz,ox,oy,oz,flipRatio,slipRatio,this.stencilOffsets[axis]);
    } else for (let i=0, b=0; i<n; i++, b+=4) {
      const x=p[b]*ix+ox, y=p[b+1]*iy+oy, z=p[b+2]*iz+oz;
      const xi=x|0, yi=y|0, zi=z|0;
      const ax=x-xi, ay=y-yi, az=z-zi;
      const a=xi+yi*sx+zi*sz, c=a+sx, d=a+sz, e=c+sz;
      const ly=(1-ay), lz=1-az, lx=1-ax;
      const yz0=ly*lz, yz1=ay*lz, yz2=ly*az, yz3=ay*az;
      const k0=lx*yz0,k1=ax*yz0,k2=lx*yz1,k3=ax*yz1,k4=lx*yz2,k5=ax*yz2,k6=lx*yz3,k7=ax*yz3;
      if (gather) {
        const pic = k0*f[a]+k1*f[a+1]+k2*f[c]+k3*f[c+1]+k4*f[d]+k5*f[d+1]+k6*f[e]+k7*f[e+1];
        const prev= k0*old[a]+k1*old[a+1]+k2*old[c]+k3*old[c+1]+k4*old[d]+k5*old[d+1]+k6*old[e]+k7*old[e+1];
        v[i]=pic+flipRatio*(v[i]-prev);
        // Advect along the projected field with a small residual from the marker.
        t[i]=pic+slipRatio*(v[i]-pic);
      } else {
        const vi=v[i];
        f[a]+=k0*vi;f[a+1]+=k1*vi;f[c]+=k2*vi;f[c+1]+=k3*vi;
        f[d]+=k4*vi;f[d+1]+=k5*vi;f[e]+=k6*vi;f[e+1]+=k7*vi;
        m[a]+=k0;m[a+1]+=k1;m[c]+=k2;m[c+1]+=k3;
        m[d]+=k4;m[d+1]+=k5;m[e]+=k6;m[e+1]+=k7;
      }
    }
    if(!gather) {
      for(let i=0;i<f.length;i++) if(m[i]>1e-8) f[i]/=m[i];
      old.set(f);
    }
  }

  // The slip wall's tangential vertical velocity lives at transverse cell
  // centers. Its half-cell exterior stencil must mirror the interior value.
  // Fill old AND projected so their FLIP delta uses one boundary condition.
  // Do not touch horizontal solid-normal, pressure-owned or open-air faces.
  fillSidewallVerticalVelocity() {
    const {sx,sz,ny,nx,nz}=this;const v=this.grid[1],old=this.before[1];
    for(let k=1;k<=nz;k++) for(let j=1;j<=ny+1;j++){
      const x=k*sz+j*sx,r=x+nx+1;
      v[x]=v[x+1];old[x]=old[x+1];v[r]=v[r-1];old[r]=old[r-1];
    }
    for(let i=0;i<=nx+1;i++) for(let j=1;j<=ny+1;j++){
      const z=j*sx+i,r=z+(nz+1)*sz;
      v[z]=v[z+sz];old[z]=old[z+sz];v[r]=v[r-sz];old[r]=old[r-sz];
    }
  }

  applyBoundary() {
    const [u,v,w]=this.grid,sx=this.sx,sz=this.sz,nx=this.nx,ny=this.ny,nz=this.nz;
    // Cover transverse ghost rows as well; a marker's staggered stencil can span one.
    for (let k=0;k<=nz+1;k++) {
      const z=k*sz;
      for (let j=0;j<=ny+1;j++) u[z+j*sx+1]=u[z+j*sx+nx+1]=0;
      for (let i=0;i<=nx+1;i++) v[z+sx+i]=v[z+(ny+1)*sx+i]=0;
    }
    for(let j=0;j<=ny+1;j++) for(let i=0;i<=nx+1;i++) w[sz+j*sx+i]=w[(nz+1)*sz+j*sx+i]=0;
  }

  project(dt) {
    const [u,v,w]=this.grid, [mu,mv,mw]=this.mass;
    const prev=this.pressure;
    const p=this.lastPressure;
    this.pressure=p;this.lastPressure=prev;
    const rhs=this.rhs,idg=this.invDiag,base=this.baseDiag,active=this.active,count=this.activeCount;
    const sx=this.sx,sz=this.sz,ix=this.ix,iy=this.iy,iz=this.iz;
    const ax=ix*ix,ay=iy*iy,az=iz*iz;
    const wall=this.wall, fluid=this.fluid;
    // Gravity is applied after P2G so the FLIP delta contains body acceleration.
    for (let i=0;i<v.length;i++) if(mv[i]>1e-8) v[i]-=9.81*dt;
    this.applyBoundary();
    this.setProbeFaceVelocities();
    p.fill(0);
    const rest=1/this.restNumber,rho=this.density;
    const [fx,fy,fz]=this.faceScale;
    const coarse=this.coarse,ci=coarse.index,cx=this.coarseX,cz=this.coarseZ;
    coarse.diagonal.fill(0);coarse.left.fill(0);coarse.bottom.fill(0);coarse.back.fill(0);
    const surfaceAmount=this.surfaceAmount;
    const carry=this.projectionDt?Math.min(2.2,dt/this.projectionDt)*.87:0;
    this.projectionDt=dt;
    for(let a=sz+sx+1;a<this.cells-sz-sx-1;a++)
      rho[a]=(mu[a]+mu[a+1]+mv[a]+mv[a+sx]+mw[a]+mw[a+sz])*(rest/6);
    let rhsNorm=0;
    // Locate atmospheric pressure between neighboring liquid and empty cells
    // using a half-density interface. Keep the distance finite for isolated jets.
    for (let j=0;j<count;j++) {
      const a=active[j],mask=wall[a],number=rho[a];
      const div=(u[a+1]-u[a])*ix+(v[a+sx]-v[a])*iy+(w[a+sz]-w[a])*iz;
      let correction=fluid[a+sx] ? Math.min(1.8,Math.max(0,number-1.025)*10.0) : 0;
      if(number<.965 && !mask && fluid[a-1] && fluid[a+1] && fluid[a-sx] && fluid[a+sx] && fluid[a-sz] && fluid[a+sz])
        correction=Math.max(-.80,(number-.965)*4);
      rhs[a]=correction-div;rhsNorm+=rhs[a]*rhs[a];
      p[a]=prev[a]*carry;
      let diag=base[a];
      const dist=1/Math.max(.07,number-.48);
      fx[a]=fy[a]=fz[a]=1;
      if(!(mask&1) && !fluid[a-1]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a-1])*dist);fx[a]+=extra;diag+=extra*ax;
      }
      if(!(mask&2) && !fluid[a+1]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a+1])*dist);fx[a+1]=1+extra;diag+=extra*ax;
      }
      if(!(mask&4) && !fluid[a-sx]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a-sx])*dist);fy[a]+=extra;diag+=extra*ay;
      }
      if(!(mask&8) && !fluid[a+sx]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a+sx])*dist);fy[a+sx]=1+extra;diag+=extra*ay;
      }
      if(!(mask&16) && !fluid[a-sz]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a-sz])*dist);fz[a]+=extra;diag+=extra*az;
      }
      if(!(mask&32) && !fluid[a+sz]){
        const extra=Math.min(2.6,Math.max(.04,.48-rho[a+sz])*dist);fz[a+sz]=1+extra;diag+=extra*az;
      }
      idg[a]=1/diag;
      const c=ci[a];
      const linksX=fluid[a-1]+fluid[a+1],linksY=fluid[a-sx]+fluid[a+sx],linksZ=fluid[a-sz]+fluid[a+sz];
      // Piecewise-constant Galerkin aggregation: free-surface anchors stay in
      // their block. A fluid-fluid link inside a block cancels identically.
      const anchoring=diag-(linksX*ax+linksY*ay+linksZ*az);
      coarse.diagonal[c]+=Math.max(0,anchoring);
      const right=ci[a+1],above=ci[a+sx],front=ci[a+sz];
      if(fluid[a+1] && right!==c){coarse.left[right]+=ax;coarse.diagonal[c]+=ax;coarse.diagonal[right]+=ax;}
      if(fluid[a+sx] && above!==c){coarse.bottom[above]+=ay;coarse.diagonal[c]+=ay;coarse.diagonal[above]+=ay;}
      if(fluid[a+sz] && front!==c){coarse.back[front]+=az;coarse.diagonal[c]+=az;coarse.diagonal[front]+=az;}
      surfaceAmount[a]=anchoring>.05 ? Math.min(1,Math.max(0,1-number)+.17) : 0;
    }
    const cd=coarse.diagonal, inv=coarse.inverse, ca=coarse.active;
    let nc=0;for(let a=cz+cx+1;a<cd.length-cz-cx-1;a++)if(cd[a]>.05){inv[a]=1/cd[a];ca[nc++]=a;}
    const omega=1.48;
    const iterations=this.quality==='high'?12:this.quality==='low'?8:10;
    const coalR=coarse.rhs,delta=coarse.value, lx=coarse.left,ly=coarse.bottom,lz=coarse.back;
    const tolerance=Math.max(count*.021*.021,rhsNorm*.024*.024);
    let it=0;
    for(;it<iterations;it++) {
      const correction=it===3 || (it===8 && iterations>=12);
      let residual=0;
      if(correction){coalR.fill(0);delta.fill(0);}
      if(this.kernels && count) {
        const fn=correction?this.kernels.restrictResidual:this.kernels.smoothPressure;
        const measured=fn(count,active.byteOffset,p.byteOffset,rhs.byteOffset,idg.byteOffset,ci.byteOffset,coalR.byteOffset,
          sx,sz,ax,ay,az,omega);
        if(correction) residual=measured;
      } else for(let j=0;j<count;j++) {
        const a=active[j];
        const sum=(p[a-1]+p[a+1])*ax+(p[a-sx]+p[a+sx])*ay+(p[a-sz]+p[a+sz])*az;
        const diff=(rhs[a]+sum)*idg[a]-p[a];
        if(correction){
          const r=diff/idg[a];coalR[ci[a]]+=r;residual+=r*r;
        } else p[a]+=omega*diff;
      }
      if(!correction)continue;
      if(residual<tolerance){it++;break;}
      // Coarse solve transports smooth pressure error across several cells per
      // pass; the following fine sweeps remove jumps at aggregate boundaries.
      for(let k=0;k<7;k++)for(let j=0;j<nc;j++) {
        const c=ca[j];
        const sum=delta[c-1]*lx[c]+delta[c+1]*lx[c+1]+delta[c-cx]*ly[c]+delta[c+cx]*ly[c+cx]+delta[c-cz]*lz[c]+delta[c+cz]*lz[c+cz];
        delta[c]+=1.38*((coalR[c]+sum)*inv[c]-delta[c]);
      }
      for(let j=0;j<count;j++){const a=active[j];p[a]+=.95*delta[ci[a]];}
    }
    this.pressureSweeps=it;
    for(let j=0;j<count;j++) {
      const a=active[j], mask=wall[a], pa=p[a];
      if(!(mask&1)) u[a]-=(pa-p[a-1])*ix*fx[a];
      if(!(mask&4)) v[a]-=(pa-p[a-sx])*iy*fy[a];
      if(!(mask&16)) w[a]-=(pa-p[a-sz])*iz*fz[a];
      if(!(mask&2) && !fluid[a+1]) u[a+1]+=pa*ix*fx[a+1];
      if(!(mask&8) && !fluid[a+sx]) v[a+sx]+=pa*iy*fy[a+sx];
      if(!(mask&32) && !fluid[a+sz]) w[a+sz]+=pa*iz*fz[a+sz];
    }
  }

  // A pulsed wavemaker applies momentum in a strip of the tank. Its forcing alternates
  // between short active strokes and free travel; the surface is never height-driven.
  wavemaker(dt) {
    if(this.preset==='drop') return;
    const period=this.preset==='cross'?4.65:4.15;
    const t=(this.time+period-1.05)%period;
    if(t>1.07) return;
    const strength=dt*22.0*square(Math.sin(Math.PI*t/1.07));
    const p=this.position, [u,v,w]=this.velocity;
    for(let i=0,b=0;i<this.count;i++,b+=4) {
      const x=p[b], y=p[b+1], z=p[b+2];
      const along=(x+2.6)/1.32;
      const strip=1-along;
      if(strip>0) {
        const yFactor=Math.min(1.35,.28+1.18*y);
        const transverse=1-.24*square((z-.08)/1.5);
        const q=strength*strip*yFactor*transverse;
        u[i]+=q;
        v[i]+=strength*5.6*along*strip*strip*Math.min(1.1,1.6*y)*transverse;
      }
      if(this.preset==='cross' && z>.65) {
        const q=strength*square((z-.65)/.75)*.72;
        w[i]-=q; v[i]+=.22*q*Math.min(1,2*y);
      }
    }
  }

  separate() {
    const p=this.position,head=this.head,next=this.next,scale=this.binScale;
    const phase=(this.stepNumber>>1)&7;
    const ox=2.6*scale+((phase&1) ? .5 : 0), oy=(phase&2) ? .5 : 0;
    const oz=1.4*scale+((phase&4) ? .5 : 0);
    const bx=this.binX, bz=this.binZ, target=.76*this.spacing, threshold=target*target;
    const limit=.10*this.spacing;
    head.fill(-1);
    if (this.kernels && this.count) {
      this.kernels.separate(this.count,p.byteOffset,head.byteOffset,next.byteOffset,bx,bz,scale,ox,oy,oz,target,threshold,limit);
      return;
    }
    // Symmetric position shifts regularize marker sampling. They carry zero net
    // displacement for each pair and do not accumulate artificial velocity.
    for(let i=0,a=0;i<this.count;i++,a+=4) {
      const cx=(p[a]*scale+ox)|0,cy=(p[a+1]*scale+oy)|0,cz=(p[a+2]*scale+oz)|0;
      const bucket=cx+cy*bx+cz*bz;
      let j=head[bucket];
      next[i]=j;head[bucket]=i;
      while(j>=0) {
        const b=j*4;
        let x=p[a]-p[b], y=p[a+1]-p[b+1], z=p[a+2]-p[b+2];
        let d2=x*x+y*y+z*z;
        if(d2<threshold) {
          if(d2<1e-12) { x=1e-5;y=0;z=0;d2=1e-10; }
          const distance=Math.sqrt(d2), f=Math.min(limit,(target-distance)*.30)/distance;
          x*=f;y*=f;z*=f;
          p[a]+=x;p[a+1]+=y;p[a+2]+=z;
          p[b]-=x;p[b+1]-=y;p[b+2]-=z;
        }
        j=next[j];
      }
    }
  }

  advect(dt) {
    const p=this.position, [u,v,w]=this.velocity, [tu,tv,tw]=this.transport;
    const n=this.count,sx=this.sx,sz=this.sz, pc=this.particleCell,fluid=this.fluid;
    const surfaceAmount=this.surfaceAmount, ix=this.ix,iy=this.iy,iz=this.iz;
    const margin=.40*this.spacing;
    const xmin=-2.6+margin,xmax=2.6-margin, ymin=margin,ymax=2.8-margin, zmin=-1.4+margin,zmax=1.4-margin;
    if(this.kernels && n) {
      const result=this.kernels.advect(n,p.byteOffset,u.byteOffset,v.byteOffset,w.byteOffset,
        tu.byteOffset,tv.byteOffset,tw.byteOffset,pc.byteOffset,surfaceAmount.byteOffset,
        dt,ix,iy,iz,xmin,xmax,ymin,ymax,zmin,zmax);
      this.maxSpeed=result[0];this.advectiveRate=result[1];return;
    }
    let maxSq=.01, rate=0;
    for(let i=0,b=0;i<n;i++,b+=4) {
      let x=p[b]+tu[i]*dt,y=p[b+1]+tv[i]*dt,z=p[b+2]+tw[i]*dt;
      if(x<xmin) { x=xmin;u[i]=Math.max(0,u[i]); }
      if(x>xmax) { x=xmax;u[i]=Math.min(0,u[i]); }
      if(y<ymin) { y=ymin;v[i]=Math.max(0,v[i]); }
      if(y>ymax) { y=ymax;v[i]=Math.min(0,v[i]); }
      if(z<zmin) { z=zmin;w[i]=Math.max(0,w[i]); }
      if(z>zmax) { z=zmax;w[i]=Math.min(0,w[i]); }
      p[b]=x;p[b+1]=y;p[b+2]=z;
      const ss=u[i]*u[i]+v[i]*v[i]+w[i]*w[i]; maxSq=Math.max(maxSq,ss);
      rate=Math.max(rate,Math.abs(tu[i])*ix,Math.abs(tv[i])*iy,Math.abs(tw[i])*iz);
      const exposure=surfaceAmount[pc[i]];
      // Local void fraction, ballistic speed, and departure from the PIC field
      // provide an aeration indicator. It is carried by the liquid markers.
      const activity=square(u[i]-tu[i])+square(v[i]-tv[i])+square(w[i]-tw[i]);
      const source=exposure*Math.min(1,Math.max(0,ss-2.5)*.14+activity*.37);
      p[b+3]=clamp(p[b+3]*(1-dt*(exposure>0?.55:1.05))+dt*source*2.6,0,1);
    }
    this.maxSpeed=Math.sqrt(maxSq);this.advectiveRate=rate;
  }

  getProbe() {
    const q=this.probe;
    return q ? {x:q.x,y:q.y,z:q.z,radius:PROBE_RADIUS,active:q.held} : null;
  }

  setProbe(held,x,y,z) {
    if(!held) {
      if(this.probe){this.probe.held=false;this.probe.tx=this.probe.x;this.probe.tz=this.probe.z;this.probe.ty=HEIGHT+PROBE_RADIUS+.10;}
      return;
    }
    const margin=PROBE_RADIUS+.42*this.spacing+.012;
    const tx=clamp(Number.isFinite(x)?x:0,-WIDTH/2+margin,WIDTH/2-margin);
    const ty=clamp(Number.isFinite(y)?y:.56,margin,HEIGHT-.015);
    const tz=clamp(Number.isFinite(z)?z:0,-DEPTH/2+margin,DEPTH/2-margin);
    if(!this.probe){
      // Insert above the highest local marker under the whole sphere footprint.
      // The first touch therefore creates a continuous entry into the liquid.
      const reach=PROBE_RADIUS+.8*this.h;
      const i0=clamp(Math.floor((tx+2.6-reach)*this.ix)+1,1,this.nx),i1=clamp(Math.floor((tx+2.6+reach)*this.ix)+1,1,this.nx);
      const k0=clamp(Math.floor((tz+1.4-reach)*this.iz)+1,1,this.nz),k1=clamp(Math.floor((tz+1.4+reach)*this.iz)+1,1,this.nz);
      let high=0;
      for(let k=k0;k<=k1;k++)for(let i=i0;i<=i1;i++)high=Math.max(high,this.columnTop[i+k*this.sx]);
      const startY=Math.max(ty,high+PROBE_RADIUS+.8*this.h);
      this.probe={x:tx,y:startY,z:tz,px:tx,py:startY,pz:tz,vx:0,vy:0,vz:0,held:true,tx,ty,tz};
      if(!this.probeGrid)this.probeGrid={staticWall:this.wall.slice(),staticDiag:this.baseDiag.slice(),ids:new Int32Array(this.cells),count:0};
    }
    const q=this.probe;
    q.held=true;q.tx=tx;q.ty=ty;q.tz=tz;
  }

  moveProbe(dt) {
    const q=this.probe;
    if(!q)return;
    q.px=q.x;q.py=q.y;q.pz=q.z;
    const dx=q.tx-q.x,dy=q.ty-q.y,dz=q.tz-q.z,dist=Math.hypot(dx,dy,dz);
    const gain=Math.min(13.5,PROBE_SPEED/Math.max(dist,1e-9));
    const ax=dx*gain-q.vx,ay=dy*gain-q.vy,az=dz*gain-q.vz;
    const f=Math.min(1-Math.exp(-31*dt),PROBE_ACCEL*dt/Math.max(1e-8,Math.hypot(ax,ay,az)));
    q.vx+=ax*f;q.vy+=ay*f;q.vz+=az*f;
    q.x+=q.vx*dt;q.y+=q.vy*dt;q.z+=q.vz*dt;
    const margin=PROBE_RADIUS+.42*this.spacing+.012;
    q.x=clamp(q.x,-2.6+margin,2.6-margin);q.z=clamp(q.z,-1.4+margin,1.4-margin);
    q.y=Math.max(margin,q.y);
    q.vx=(q.x-q.px)/dt;q.vy=(q.y-q.py)/dt;q.vz=(q.z-q.pz)/dt;
    if(!q.held && q.y-PROBE_RADIUS>=HEIGHT+.065)this.probe=null;
    this.rasterProbe();
  }

  rasterProbe() {
    const g=this.probeGrid;
    if(!g)return;
    const sx=this.sx,sz=this.sz,w=this.wall,d=this.baseDiag;
    // Restore the previous solid stencil before rasterizing a moving boundary.
    for(let j=0;j<g.count;j++) {
      const a=g.ids[j];
      w[a-1]=g.staticWall[a-1];d[a-1]=g.staticDiag[a-1];w[a+1]=g.staticWall[a+1];d[a+1]=g.staticDiag[a+1];
      w[a-sx]=g.staticWall[a-sx];d[a-sx]=g.staticDiag[a-sx];w[a+sx]=g.staticWall[a+sx];d[a+sx]=g.staticDiag[a+sx];
      w[a-sz]=g.staticWall[a-sz];d[a-sz]=g.staticDiag[a-sz];w[a+sz]=g.staticWall[a+sz];d[a+sz]=g.staticDiag[a+sz];
    }
    g.count=0;
    const q=this.probe;
    if(!q)return;
    const cx=.5*(q.x+q.px),cy=.5*(q.y+q.py),cz=.5*(q.z+q.pz),r=PROBE_RADIUS;
    const i0=Math.max(1,Math.ceil((cx-r+2.6)*this.ix+.5)),i1=Math.min(this.nx,Math.floor((cx+r+2.6)*this.ix+.5));
    const j0=Math.max(1,Math.ceil((cy-r)*this.iy+.5)),j1=Math.min(this.ny,Math.floor((cy+r)*this.iy+.5));
    const k0=Math.max(1,Math.ceil((cz-r+1.4)*this.iz+.5)),k1=Math.min(this.nz,Math.floor((cz+r+1.4)*this.iz+.5));
    const ax=this.ix*this.ix,ay=this.iy*this.iy,az=this.iz*this.iz;
    for(let k=k0;k<=k1;k++)for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++){
      const x=(i-.5)*this.hx-2.6-cx,y=(j-.5)*this.hy-cy,z=(k-.5)*this.hz-1.4-cz;
      if(x*x+y*y+z*z>r*r)continue;
      const a=i+sx*j+sz*k;
      g.ids[g.count++]=a;
      // Opposing fluid faces see an inhomogeneous moving-wall Neumann condition.
      // Its pressure coefficient is removed from both the fine and coarse solves.
      w[a-1]|=2;d[a-1]-=ax; w[a+1]|=1;d[a+1]-=ax;
      w[a-sx]|=8;d[a-sx]-=ay; w[a+sx]|=4;d[a+sx]-=ay;
      w[a-sz]|=32;d[a-sz]-=az; w[a+sz]|=16;d[a+sz]-=az;
    }
  }

  setProbeFaceVelocities() {
    const q=this.probe,g=this.probeGrid;
    if(!q || !g.count)return;
    const [u,v,w]=this.grid,sx=this.sx,sz=this.sz;
    for(let j=0;j<g.count;j++) {
      const a=g.ids[j];
      u[a]=u[a+1]=q.vx;v[a]=v[a+sx]=q.vy;w[a]=w[a+sz]=q.vz;
    }
  }

  collideProbe(dt) {
    const q=this.probe;
    if(!q)return;
    const [u,v,w]=this.velocity,[tu,tv,tw]=this.transport,p=this.position;
    const rx=q.x-q.px,ry=q.y-q.py,rz=q.z-q.pz;
    const r=PROBE_RADIUS+.045*this.spacing,r2=r*r,margin=.40*this.spacing;
    const xmax=2.6-margin,zmax=1.4-margin,ymax=HEIGHT-margin;
    // Solve segment/sphere contact in the body's translating coordinate frame.
    // Integrate the unused fraction of travel along the tangent; remove only
    // inward relative normal velocity. A closest-point pass handles overlaps
    // introduced by marker regularization or a newly uncovered grid cell.
    for(let i=0,b=0;i<this.count;i++,b+=4) {
      const ex=p[b]-q.x,dx=tu[i]*dt-rx,ox=ex-dx;
      if((ex>r && ox>r)||(ex< -r && ox< -r))continue;
      const ey=p[b+1]-q.y,dy=tv[i]*dt-ry,oy=ey-dy;
      if((ey>r && oy>r)||(ey< -r && oy< -r))continue;
      const ez=p[b+2]-q.z,dz=tw[i]*dt-rz,oz=ez-dz;
      if((ez>r && oz>r)||(ez< -r && oz< -r))continue;
      const a=dx*dx+dy*dy+dz*dz,beta=ox*dx+oy*dy+oz*dz;
      const c=ox*ox+oy*oy+oz*oz-r2,discriminant=beta*beta-a*c;
      let nx=ex,ny=ey,nz=ez,remaining=0;
      if(c>=-1e-7 && a>1e-12 && beta<0 && discriminant>=0) {
        const t=Math.max(0,(-beta-Math.sqrt(discriminant))/a);
        if(t<0 || t>1)continue;
        nx=ox+t*dx;ny=oy+t*dy;nz=oz+t*dz;remaining=1-t;
      } else if(ex*ex+ey*ey+ez*ez>=r2)continue;
      const l=Math.hypot(nx,ny,nz);
      if(l>1e-8){nx/=l;ny/=l;nz/=l;}else{nx=0;ny=1;nz=0;}
      const inward=Math.min(0,dx*nx+dy*ny+dz*nz);
      let x=clamp(q.x+r*nx+remaining*(dx-inward*nx),-xmax,xmax);
      let y=clamp(q.y+r*ny+remaining*(dy-inward*ny),margin,ymax);
      let z=clamp(q.z+r*nz+remaining*(dz-inward*nz),-zmax,zmax);
      if(y===ymax) {
        // Where the withdrawing sphere intersects the domain's numerical lid,
        // stay on the outside of its circular section as well as below the lid.
        const hx=x-q.x,hz=z-q.z,section=r2-square(y-q.y),horizontal=hx*hx+hz*hz;
        if(section>horizontal) {
          const scale=Math.sqrt(section/Math.max(horizontal,1e-14));
          x=q.x+(horizontal>1e-14?hx*scale:Math.sqrt(section));z=q.z+hz*scale;
        }
      }
      p[b]=x;p[b+1]=y;p[b+2]=z;
      const into=Math.min(0,(u[i]-q.vx)*nx+(v[i]-q.vy)*ny+(w[i]-q.vz)*nz);
      u[i]-=into*nx;v[i]-=into*ny;w[i]-=into*nz;
    }
  }

  step(dt) {
    // A slow client may drop wall time; never solve a giant, unstable catch-up step.
    dt=clamp(Number.isFinite(dt)?dt:1/30,0,.085);
    // Particle advection uses the projected characteristic field. Bound its
    // largest *directional* grid displacement, including a gravity margin.
    let maxDt=Math.min(1/30,1.05/Math.max(1,this.advectiveRate+9.81*this.iy/60));
    if(this.probe) {
      const q=this.probe;
      const wanted=Math.min(PROBE_SPEED,13.5*Math.hypot(q.tx-q.x,q.ty-q.y,q.tz-q.z));
      const speed=Math.max(wanted,Math.hypot(q.vx,q.vy,q.vz),.0001);
      // Midpoint boundary rasterization and analytic marker CCD permit roughly
      // one face-spacing per solid step. A held body has no extra CFL cost.
      maxDt=Math.min(maxDt,Math.min(.42*PROBE_RADIUS,1.16*this.h)/speed);
    }
    const n=Math.min(9,Math.max(1,Math.ceil(dt/maxDt)));
    this.lastSubsteps=dt>0?n:0;
    if(!dt)return;
    const h=dt/n;
    for(let s=0;s<n;s++) {
      if(this.probe)this.moveProbe(h);
      this.wavemaker(h);
      this.classify();
      for(let a=0;a<3;a++) this.transfer(a,false);
      this.project(h);
      if(this.quality==="high"&&!this.probe) this.fillSidewallVerticalVelocity();
      for(let a=0;a<3;a++) this.transfer(a,true);
      if((this.stepNumber&1)===1) this.separate();
      this.advect(h);
      if(this.probe)this.collideProbe(h);
      this.time+=h;
      this.stepNumber++;
    }
  }

  action(action, worldX, worldZ) {
    const x0=clamp(Number.isFinite(worldX)?worldX:.12,-2.25,2.25);
    const z0=clamp(Number.isFinite(worldZ)?worldZ:0,-1.04,1.04);
    const p=this.position, [u,v,w]=this.velocity;
    if(action==='drop') {
      // Release an existing near-surface parcel, preserving marker count and liquid mass.
      const i=((x0+2.6)*this.ix|0)+1, k=((z0+1.4)*this.iz|0)+1;
      const y0=clamp(this.columnTop[i+k*this.sx]-.29,.35,1.45);
      for(let j=0,b=0;j<this.count;j++,b+=4) {
        const r2=square(p[b]-x0)+square(p[b+1]-y0)+square(p[b+2]-z0);
        if(r2>.36*.36)continue;
        p[b+1]+=2.11-y0; u[j]*=.12;v[j]=-1.65; w[j]*=.12;p[b+3]*=.2;
      }
    } else {
      for(let j=0,b=0;j<this.count;j++,b+=4) {
        const x=p[b]-x0, y=p[b+1], z=p[b+2]-z0;
        if(action==='stir') {
          const r2=x*x+z*z;
          if(r2>1.7) continue;
          const f=2.75*Math.exp(-r2*2.6)*Math.min(y/.45,1);
          u[j]-=z*3.0*f;w[j]+=x*3.0*f;v[j]+=.48*f;
        } else if(action==='wave') {
          const q=3.3*Math.exp(-square((p[b]+1.68)/.68)-square((p[b+2]-.14*z0)/2.45));
          u[j]+=q;v[j]+=q*.70*Math.min(y,.9);
        }
        // Bound user input energy on repeated presses without modifying the normal solver.
        u[j]=clamp(u[j],-7,7);v[j]=clamp(v[j],-7,7);w[j]=clamp(w[j],-7,7);
      }
    }
    this.maxSpeed=Math.max(this.maxSpeed,5.5);this.advectiveRate=Math.max(this.advectiveRate,5.5/this.h);
  }
}

if(typeof module!=='undefined' && module.exports) module.exports={FlipTank,SETTINGS};

if(typeof self!=='undefined' && typeof self.postMessage==='function' && typeof document==='undefined') {
  let solver=null;
  const buffers=[];
  function sendFrame(ms) {
    const bytes=solver.position.byteLength;
    let buffer=buffers.pop();
    if(!buffer || buffer.byteLength!==bytes)buffer=new ArrayBuffer(bytes);
    new Float32Array(buffer).set(solver.position);
    const prerollFrames=solver.prerollFrames;
    solver.prerollFrames=[];
    self.postMessage({
      ...(prerollFrames.length?{prerollFrames}:{}),
      type:'frame', buffer, count:solver.count, radius:solver.radius, spacing:solver.spacing,
      time:solver.time, stepMs:ms, substeps:solver.lastSubsteps, grid:[solver.nx,solver.ny,solver.nz],
      activeCells:solver.activeCount, probe:solver.getProbe(), pressureSweeps:solver.pressureSweeps, prerollSeconds:solver.prerollSeconds, quality:solver.quality, preset:solver.preset
    },[buffer,...prerollFrames.map(f=>f.buffer)]);
  }
  self.onmessage=({data})=>{
    if(data.type==='init' || data.type==='reset') {
      solver=new FlipTank(data.preset || (solver && solver.preset),data.quality || (solver && solver.quality),true,true);
      buffers.length=0;sendFrame(0);
    } else if(data.type==='step' && solver) {
      const start=performance.now();solver.step(data.dt);sendFrame(performance.now()-start);
    } else if(data.type==='probe' && solver) {
      solver.setProbe(data.active===true,data.x,data.y,data.z);
    } else if(data.type==='action' && solver) {
      solver.action(data.action,data.x,data.z);
    } else if(data.type==='recycle' && data.buffer instanceof ArrayBuffer && buffers.length<3) {
      buffers.push(data.buffer);
    }
  };
}
