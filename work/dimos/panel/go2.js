import * as T from 'three'
export function bytes(b64,view) {
    const raw=atob(b64),a=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)a[i]=raw.charCodeAt(i);
    return new view(a.buffer);
}

// The live view and the command illustrations use the same articulated Go2.
export function go2(model){
  const {tree,parts}=model;const geos={};
  for(let id in parts){
      const [v,f]=parts[id],g=new T.BufferGeometry();
      let xyz=Float32Array.from(bytes(v,Int16Array),n=>n/50000);
      g.setAttribute('position',new T.BufferAttribute(xyz,3));
      g.setIndex(new T.BufferAttribute(bytes(f,Uint32Array),1));
      g.computeVertexNormals();geos[id]=g;
  }
  const mats={};
  for(let [k,color] of Object.entries({black:0x18181b,metal:0x444448,white:0xe6e6e9,gray:0xb6b6b9})){
      mats[k]=new T.MeshStandardMaterial({color,roughness:k==='metal'?.49:.54,metalness:k==='white'?.29:.32});
  }
  const bones={};
  function rig(o){
    let b=new T.Group();b.name=o.name;bones[b.name]=b;b.position.fromArray(o.p);
    o.meshes.forEach(x=>{
      let p=new T.Mesh(geos[x.id],mats[x.mat]);p.position.fromArray(x.p);
      p.quaternion.set(x.q[1],x.q[2],x.q[3],x.q[0]);b.add(p)
    });o.children.forEach(k=>b.add(rig(k)));return b;
  }
  return {body:rig(tree),bones}
}

// Reuse decoded geometry and materials, never the live pose or the transforms.
let template
export function newModel(){
 if(!template){
    template=go2(window.goMesh)
    window.goMesh=null
 }
 const body=template.body.clone(true),bones={}
 body.traverse(node=>{if(node.isGroup)bones[node.name]=node})
 return {body,bones}
}
