#!/usr/bin/env python3
"""Rebuild the scalar WebAssembly module embedded in dist/solver-worker.js.
Generate: python3 src/build_flume_kernels.py /tmp/flume-kernels.wasm
Verify:   python3 src/build_flume_kernels.py --check
Uses only the Python standard library. Input and output pointers refer to
shared linear memory. The JS fallback is the scalar algorithmic reference.
"""
import ast, sys
from pathlib import Path
import base64,struct
from functools import reduce
# Standalone scalar, fixed-size WASM transfer kernel. Operand stack code emitted
# from the same eight-corner MAC transfer as solver-worker's ES fallback.
def leb(n):
    r=bytearray()
    while True:
        b=n&127;n>>=7;r.append(b|(128 if n else 0))
        if not n: return bytes(r)
def text(s): return leb(len(s))+s.encode()
def vec(a): return leb(len(a))+b''.join(a)
def sec(k,x): return bytes([k])+leb(len(x))+x
I=0x7f;D=0x7c;F=0x7d;B=lambda x:bytes([x])
OP={'iadd':0x6a,'isub':0x6b,'imul':0x6c,'ilt':0x49,'ishl':0x74,'trunc':0xaa,
 'dadd':0xa0,'dsub':0xa1,'dmul':0xa2,'dtof':0xb6,'ftod':0xbb,'itod':0xb7,
 'fadd':0x92,'fsub':0x93,'fmul':0x94,'truncf':0xa8,'itof':0xb2}
def ins(name,*args):return b''.join(args)+B(OP[name])
def ic(n):return b'\x41'+leb(n)
def dc(n):return b'\x44'+struct.pack('<d',n)
def fc(n):return b'\x43'+struct.pack('<f',n)
def get(i):return b'\x20'+leb(i)
def set_(i,e):return e+b'\x21'+leb(i)
def load(addr,off=0):return addr+b'\x2a\x02'+leb(off)
def store(addr,v,off=0):return addr+v+b'\x38\x02'+leb(off)
def addi(a,b):return ins('iadd',a,b)
def muli(a,b):return ins('imul',a,b)

def body(gather,single=False):
    # All pointer locals are byte addresses. Byte-address strides are supplied
    # for the two non-contiguous directions of the staggered stencil.
    loads='f' if single else 'd'; real=F if single else D
    add=lambda a,b:ins(loads+'add',a,b)
    sub=lambda a,b:ins(loads+'sub',a,b)
    mul=lambda a,b:ins(loads+'mul',a,b)
    cn=fc if single else dc
    widen=(lambda e:e) if single else (lambda e:ins('ftod',e))
    narrow=(lambda e:e) if single else (lambda e:ins('dtof',e))
    trunc='truncf' if single else 'trunc'; itor='itof' if single else 'itod'
    # n, nx stride, slab stride, position / particle vel / grid / mass / old / advect,
    # ix,iy,iz,ox,oy,oz
    types=[I]*9+[real]*8+[I]
    names=['n','sx','sz','pos','vp','grid','mass','old','tp','ix','iy','iz','ox','oy','oz','flip','slip','stencil']
    sint=['i','xi','yi','zi','base','ga','ma','oa','cx','cz','cxz']
    sre=['x','y','z','ax','ay','az','lx','ly','lz','p0','p1','p2','p3']+['k'+str(i) for i in range(8)]+['vi','pic','prev','out']
    indices={name:i for i,name in enumerate(names+sint+sre)}
    G=lambda n:get(indices[n]); S=lambda n,e:set_(indices[n],e)
    before=S('cx',muli(G('sx'),ic(4)))+S('cz',muli(G('sz'),ic(4)))+S('cxz',addi(G('cx'),G('cz')))
    code=b''
    if not gather:
        for i,n in enumerate('xyz'):
            code+=S(n,add(mul(widen(load(G('pos'),4*i)),G('i'+n)),G('o'+n)))
            code+=S(n+'i',ins(trunc,G(n)))
            code+=S('a'+n,sub(G(n),ins(itor,G(n+'i'))))
            code+=S('l'+n,sub(cn(1),G('a'+n)))
        code+=S('base',addi(muli(G('xi'),ic(4)),addi(muli(G('yi'),G('cx')),muli(G('zi'),G('cz')))))
    else:
        code+=S('base',G('stencil')+b'\x28\x02\x00')
    for base,grid in [('ga','grid'),('ma','mass'),('oa','old')]:
        code+=S(base,addi(G('base'),G(grid)))
    if gather:
        code+=S('ax',load(G('stencil'),4))
        code+=S('ay',load(G('stencil'),8))
        code+=S('az',load(G('stencil'),12))
        code+=S('lx',sub(fc(1),G('ax')))
        code+=S('ly',sub(fc(1),G('ay')))
        code+=S('lz',sub(fc(1),G('az')))
    for i in range(4):
        code+=S('p'+str(i),mul(G('ay' if i&1 else 'ly'),G('az' if i&2 else 'lz')))
    for i in range(8):
        code+=S('k'+str(i),mul(G('ax' if i&1 else 'lx'),G('p'+str(i//2))))
    if not gather:
        code+=G('stencil')+G('base')+b'\x36\x02\x00'
        code+=store(G('stencil'),G('ax'),4)
        code+=store(G('stencil'),G('ay'),8)
        code+=store(G('stencil'),G('az'),12)
    where=lambda name,i: G(name) if i<2 else addi(G(name),G(['cx','cz','cxz'][i//2-1]))
    read=lambda name,i:widen(load(where(name,i),4*(i%2)))
    code+=S('vi',widen(load(G('vp'))))
    if gather:
        for target,name in [('pic','ga'),('prev','oa')]:
            code+=S(target,reduce(add,[mul(G('k'+str(i)),read(name,i)) for i in range(8)]))
        code+=S('out',add(G('pic'),mul(G('flip'),sub(G('vi'),G('prev')))))
        code+=store(G('vp'),narrow(G('out')))
        # The JS reference reads back the float32 velocity before evaluating the drift.
        code+=store(G('tp'),narrow(add(G('pic'),mul(G('slip'),sub(widen(load(G('vp'))),G('pic'))))))
    else:
        for i in range(8):
            for name,inc in [('ga',mul(G('k'+str(i)),G('vi'))),('ma',G('k'+str(i)))]:
                code+=store(where(name,i),narrow(add(read(name,i),inc)),4*(i%2))
    for n,step in [('stencil',16),('pos',16),('vp',4),('tp',4),('i',1)]:
        code+=S(n,addi(G(n),ic(step)))
    code+=ins('ilt',G('i'),G('n'))+b'\x0d\x00'
    locals_=vec([leb(len(sint))+B(I),leb(len(sre))+B(real)])
    body_=locals_+before+b'\x03\x40'+code+b'\x0b\x0b'
    return types,leb(len(body_))+body_

OP.update({'igt':0x4a,'ige':0x4e,'ine':0x47,'ilt_s':0x48,'ieq':0x46,'dlt':0x63,'dgt':0x64,'dle':0x65,'dge':0x66,'dabs':0x99,'dsqrt':0x9f,'dmin':0xa4,'dmax':0xa5,'ddiv':0xa3})
class Func:
    def __init__(self,params,locals_,result=''):
        self.names=[];self.types=[];self.result=result
        self.parse(params);self.np=len(self.names);self.parse(locals_);self.code=b''
    def parse(self,names):
        for type_,group in names:
            for n in group.split():self.names.append(n);self.types.append(type_)
    def convert(self,code,typ,want):
        if typ==want:return code
        return ins('itod',code) if want==D else ins('trunc',code)
    def node(self,n):
        if isinstance(n,ast.Name):
            idx=self.names.index(n.id);return get(idx),self.types[idx]
        if isinstance(n,ast.Constant):
            return (ic(n.value),I) if type(n.value)==int else (dc(n.value),D)
        if isinstance(n,ast.BinOp):
            a,ta=self.node(n.left);b,tb=self.node(n.right);t=D if D in (ta,tb) or isinstance(n.op,ast.Div) else I
            op={ast.Add:'add',ast.Sub:'sub',ast.Mult:'mul',ast.Div:'div'}[type(n.op)]
            return ins(('d' if t==D else 'i')+op,self.convert(a,ta,t),self.convert(b,tb,t)),t
        if isinstance(n,ast.Compare):
            a,ta=self.node(n.left);b,tb=self.node(n.comparators[0]);t=D if D in (ta,tb) else I
            op={ast.Lt:'lt',ast.Gt:'gt',ast.GtE:'ge',ast.NotEq:'ne',ast.Eq:'eq'}[type(n.ops[0])]
            if t==I and op=='lt':op='lt_s'
            return ins(('d' if t==D else 'i')+op,self.convert(a,ta,t),self.convert(b,tb,t)),I
        if isinstance(n,ast.Call):
            name=n.func.id;val=[self.node(x) for x in n.args]
            if name=='int':return self.convert(*val[0],I),I
            if name in ['sqrt','abs','min','max']:return ins('d'+name,*[self.convert(*v,D) for v in val]),D
            if name in ('f','i','u8'):
                addr=self.convert(*val[0],I)
                if name=='f':return ins('ftod',load(addr)),D
                return addr+(b'\x28\x02\x00' if name=='i' else b'\x2d\x00\x00'),I
        raise ValueError(ast.dump(n))
    def expr(self,src,typ=None):
        code,t=self.node(ast.parse(src,mode='eval').body)
        return self.convert(code,t,typ) if typ else code
    def s(self,src):
        for stmt in src.split(';'):
            stmt=stmt.strip()
            if not stmt:continue
            name,e=stmt.split('=',1);name=name.strip()
            if name.startswith(('i(','f(','u8(')):
                kind,addr=name.split('(',1);addr=addr[:-1]
                self.code+=self.expr(addr,I)
                if kind=='f':self.code+=ins('dtof',self.expr(e.strip(),D))+b'\x38\x02\x00'
                else:self.code+=self.expr(e.strip(),I)+(b'\x36\x02\x00' if kind=='i' else b'\x3a\x00\x00')
            else:
                idx=self.names.index(name);self.code+=set_(idx,self.expr(e.strip(),self.types[idx]))
    def loop(self):self.code+=b'\x03\x40'
    def endloop(self,cond):self.code+=self.expr(cond,I)+b'\x0d\x00\x0b'
    def if_(self,c):self.code+=self.expr(c,I)+b'\x04\x40'
    def else_(self):self.code+=b'\x05'
    def end(self):self.code+=b'\x0b'
    def finish(self,out=None):
        groups=[]
        for t in self.types[self.np:]:
            if groups and groups[-1][1]==t:groups[-1][0]+=1
            else:groups.append([1,t])
        loc=vec([leb(n)+B(t) for n,t in groups]);v,t=self.node(ast.parse(out,mode='eval').body) if out else (b'',None)
        return self.types[:self.np],([t] if out else []),loc+self.code+v+b'\x0b'
def fine(resid):
    fn=Func([(I,'n active p rhs idg ci coarse sx sz'),(D,'ax ay az omega')],[(I,'j a pa c'),(D,'sum inv diff r residual')])
    f=fn.s;fn.loop()
    f('a=i(active); active=active+4;pa=p+4*a;inv=f(idg+4*a)')
    f('sum=(f(pa-4)+f(pa+4))*ax+(f(pa-4*sx)+f(pa+4*sx))*ay+(f(pa-4*sz)+f(pa+4*sz))*az')
    f('diff=(f(rhs+4*a)+sum)*inv-f(pa)')
    if resid:f('r=diff/inv;c=coarse+4*i(ci+4*a);f(c)=f(c)+r;residual=residual+r*r')
    else:f('f(pa)=f(pa)+omega*diff')
    f('j=j+1');fn.endloop('j<n')
    return fn.finish('residual') if resid else fn.finish()
def classify():
    fn=Func([(I,'n p pc fluid top sx sz'),(D,'ix iy iz')],[(I,'j a x y z c'),(D,'h')]); f=fn.s;fn.loop()
    f('x=int((f(p)+2.6)*ix)+1; h=f(p+4);y=int(h*iy)+1;z=int((f(p+8)+1.4)*iz)+1;a=x+y*sx+z*sz')
    f('i(pc)=a;u8(fluid+a)=1;c=top+4*(x+z*sx)');fn.if_('f(c)<h');f('f(c)=h');fn.end()
    f('p=p+16;pc=pc+4;j=j+1');fn.endloop('j<n');return fn.finish()
def separate():
    fn=Func([(I,'n p head next bx bz'),(D,'scale ox oy oz target threshold limit')],[(I,'idx a b cx cy cz bucket j'),(D,'x y z d2 dist factor')]);f=fn.s;fn.loop()
    f('a=p+16*idx;cx=int(f(a)*scale+ox);cy=int(f(a+4)*scale+oy);cz=int(f(a+8)*scale+oz)')
    f('bucket=head+4*(cx+cy*bx+cz*bz);j=i(bucket);i(next+4*idx)=j;i(bucket)=idx')
    fn.if_('j>=0');fn.loop()
    f('b=p+16*j;x=f(a)-f(b);y=f(a+4)-f(b+4);z=f(a+8)-f(b+8);d2=x*x+y*y+z*z')
    fn.if_('d2<threshold');fn.if_('d2<1e-12');f('x=1e-5;y=0.;z=0.;d2=1e-10');fn.end()
    f('dist=sqrt(d2);factor=min(limit,(target-dist)*.30)/dist;x=x*factor;y=y*factor;z=z*factor')
    f('f(a)=f(a)+x;f(a+4)=f(a+4)+y;f(a+8)=f(a+8)+z;f(b)=f(b)-x;f(b+4)=f(b+4)-y;f(b+8)=f(b+8)-z');fn.end()
    f('j=i(next+4*j)');fn.endloop('j>=0');fn.end()
    f('idx=idx+1');fn.endloop('idx<n');return fn.finish()
def advect():
    fn=Func([(I,'n pos up vp wp tu tv tw cell surface'),(D,'dt ix iy iz xmin xmax ymin ymax zmin zmax')],[(I,'j'),(D,'x y z u v w dx dy dz ss su sv sw activity exposure source decay maxSq rate')])
    f=fn.s;f('maxSq=.01');fn.loop()
    for c,vel,tvel,delta,off in [('x','u','tu','dx',0),('y','v','tv','dy',4),('z','w','tw','dz',8)]:
        p=f'pos+{off}';v=vel+'p'
        f(f'{vel}=f({v});{delta}=f({tvel});{c}=f({p})+{delta}*dt')
        fn.if_(c+'<'+c+'min');f(f'{c}={c}min');fn.if_(f'{vel}<0.');f(f'{vel}=0.;f({v})=0.');fn.end();fn.end()
        fn.if_(c+'>'+c+'max');f(f'{c}={c}max');fn.if_(f'{vel}>0.');f(f'{vel}=0.;f({v})=0.');fn.end();fn.end();f(f'f({p})={c}')
        f(f's{vel}=abs({delta})*i{c}');fn.if_(f's{vel}>rate');f(f'rate=s{vel}');fn.end()
    f('ss=u*u+v*v+w*w');fn.if_('ss>maxSq');f('maxSq=ss');fn.end()
    f('exposure=f(surface+4*i(cell));source=0.;decay=1.05')
    fn.if_('exposure>0.');f('decay=.55;su=u-dx;sv=v-dy;sw=w-dz;activity=su*su+sv*sv+sw*sw;source=exposure*min(1.,max(0.,ss-2.5)*.14+activity*.37)');fn.end()
    f('f(pos+12)=min(1.,max(0.,f(pos+12)*(1.-dt*decay)+dt*source*2.6));j=j+1;pos=pos+16;up=up+4;vp=vp+4;wp=wp+4;tu=tu+4;tv=tv+4;tw=tw+4;cell=cell+4')
    fn.endloop('j<n')
    types,_,b=fn.finish();return types,[D,D],b[:-1]+fn.expr('sqrt(maxSq)',D)+fn.expr('rate',D)+b'\x0b'

def getextras():return [('smoothPressure',fine(False)),('restrictResidual',fine(True)),('classify',classify()),('separate',separate()),('advect',advect())]

def make_module(funcs):
    types=[];fnids=[];code=[]
    for name,(ins,outs,b) in funcs:
        signature=b'\x60'+vec([B(t) for t in ins])+vec([B(t) for t in outs])
        if signature not in types:types.append(signature)
        fnids.append(leb(types.index(signature)))
        code.append(leb(len(b))+b)
    return (b'\x00asm\x01\x00\0\0'+sec(1,vec(types))+
            sec(2,vec([text('env')+text('memory')+b'\x02\x00\x01']))+
            sec(3,vec(fnids))+sec(7,vec([text(n)+b'\0'+leb(i) for i,(n,_) in enumerate(funcs)]))+
            sec(10,vec(code)))

def build():
    funcs=[]
    for gather in [False,True]:
        types,b=body(gather,True)
        # body() prepends a LEB size; make_module() takes raw function bodies.
        i=0
        while b[i]&128:i+=1
        funcs.append(('gather' if gather else 'scatter',(types,[],b[i+1:])))
    return make_module(funcs+getextras())

if __name__=='__main__':
    import argparse
    import hashlib
    import re

    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',nargs='?',type=Path,help='destination .wasm file')
    parser.add_argument('--check',action='store_true',help='compare generated bytes with the shipped worker module')
    args=parser.parse_args()
    if not args.output and not args.check:
        parser.error('provide an output path or --check')
    module=build()
    if args.check:
        source=(Path(__file__).resolve().parents[1]/'dist'/'solver-worker.js').read_text()
        match=re.search(r"Uint8Array\.from\(atob\('([A-Za-z0-9+/=]+)'\)",source)
        if not match or base64.b64decode(match.group(1),validate=True)!=module:
            parser.exit(1,'Rebuilt bytes differ from the embedded WebAssembly module.\n')
        print(f'Byte-for-byte match: {len(module)} bytes, SHA-256 {hashlib.sha256(module).hexdigest()}')
    if args.output:
        args.output.write_bytes(module)
