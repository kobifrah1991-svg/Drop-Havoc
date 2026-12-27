import { surfaceMaterial } from './surface-materials.js';
import * as THREE from 'three';
import { buildTrees } from './nature.js';
import { buildStreet } from './street-visuals.js';
import { carportTarget } from './shared/destruction.js';
// One draw call per material rather than one per wall: suitable for the larger district.
const CARPORTS=[];
const BOX_VIS=new Map();
const HIDDEN=new THREE.Matrix4().makeScale(0,0,0);
const BUSH={mesh:null,n:0,home:[]};
const ease=(t)=>t*t*(3-2*t);
function readPose(c){return{posts:c.posts.map(p=>({rx:p.rotation.x,rz:p.rotation.z,y:p.position.y})),roof:{x:c.roof.position.x,y:c.roof.position.y,z:c.roof.position.z,rx:c.roof.rotation.x,ry:c.roof.rotation.y,rz:c.roof.rotation.z}};}
function applyPose(c,pose){c.posts.forEach((p,i)=>{const t=pose.posts[i]||{rx:0,rz:0,y:1.35};p.rotation.set(t.rx,0,t.rz);p.position.y=t.y;});const r=pose.roof;c.roof.position.set(r.x,r.y,r.z);c.roof.rotation.set(r.rx,r.ry,r.rz);}
function lerpPose(a,b,k){return{posts:b.posts.map((t,i)=>{const s=a.posts[i]||t;return{rx:s.rx+(t.rx-s.rx)*k,rz:s.rz+(t.rz-s.rz)*k,y:s.y+(t.y-s.y)*k};}),roof:{x:a.roof.x+(b.roof.x-a.roof.x)*k,y:a.roof.y+(b.roof.y-a.roof.y)*k,z:a.roof.z+(b.roof.z-a.roof.z)*k,rx:a.roof.rx+(b.roof.rx-a.roof.rx)*k,ry:a.roof.ry+(b.roof.ry-a.roof.ry)*k,rz:a.roof.rz+(b.roof.rz-a.roof.rz)*k}};}
// One broken post sags the roof toward that post. Both posts broken: the canopy falls onto the drive.
// postIndex omitted knocks every post (a full collapse). upright puts posts back one at a time.
export function knockCarport(i,dirX=1,dirZ=0,upright=false,postIndex=undefined){const c=CARPORTS[i];if(!c)return{ok:false};
  if(upright&&postIndex===undefined)c.down=c.down.map(()=>false);
  else if(upright)c.down[postIndex]=false;
  else if(postIndex===undefined)c.down=c.down.map(()=>true);
  else c.down[postIndex]=true;
  const target=carportTarget(c.spec,c.down,[dirX,dirZ]);
  const changed=target.phase!==c.phase;
  c.from=readPose(c);c.to=target;c.phase=target.phase;c.poseT=0;c.dur=target.phase==='fall'?0.85:target.phase==='tilt'?0.55:0.4;
  return{ok:true,changed,phase:target.phase};}
export function animateCarports(dt){for(const c of CARPORTS){if(!c.to||c.poseT>=1)continue;c.poseT=Math.min(1,c.poseT+dt/(c.dur||0.5));applyPose(c,lerpPose(c.from,c.to,ease(c.poseT)));}}
// Instanced street props (crates, fences, barriers, fountain stones) vanish when smashed and return with the prop.
export function hideCityBox(b,upright=false){const rec=BOX_VIS.get(b);if(!rec)return false;rec.mesh.setMatrixAt(rec.i,upright?rec.home:HIDDEN);rec.mesh.instanceMatrix.needsUpdate=true;return true;}
export function knockBush(i,upright=false){if(!BUSH.mesh||i<0||i>=BUSH.n)return false;BUSH.mesh.setMatrixAt(i,upright?BUSH.home[i]:HIDDEN);BUSH.mesh.instanceMatrix.needsUpdate=true;return true;}
// 0.16.48: statues and fountain tops in roundabouts / the plaza fall over when a car smashes through, and stand back up
const DECO=[];
export function knockDeco(x,z,dirX,dirZ,upright=false){
  let best=null,bd=4;for(const d of DECO){const k=Math.hypot(d.x-x,d.z-z);if(k<bd){bd=k;best=d;}}
  if(!best)return false;const g=best.g;
  if(upright){g.rotation.set(0,g.userData.yaw0??g.rotation.y,0);g.position.y=best.y||0;if(best.jet)best.jet.visible=true;return true;}
  if(g.userData.yaw0===undefined)g.userData.yaw0=g.rotation.y;
  // tip over away from the car: rotate about the axis across the direction of travel
  const l=Math.hypot(dirX,dirZ)||1;g.rotation.set(0,0,0);g.rotateOnWorldAxis(new THREE.Vector3(dirZ/l,0,-dirX/l),Math.PI*0.48);g.rotateY(g.userData.yaw0);
  g.position.y=(best.y||0)*0.15;if(best.jet)best.jet.visible=false;return true;
}
export function buildCity(scene,boxes,shadows,quality='high'){
  // Visual landscape beyond the playable perimeter: the district sits in terrain, not in the sky.
  // This is deliberately scenery; the shared movement/server boundary still defines the play area.
  const terrain=new THREE.PlaneGeometry(1900,1900,64,64);terrain.rotateX(-Math.PI/2);
  const vertices=terrain.attributes.position;
  for(let i=0;i<vertices.count;i++){
    const x=vertices.getX(i),z=vertices.getZ(i),blend=THREE.MathUtils.smoothstep(Math.max(Math.abs(x),Math.abs(z)),165,320);
    vertices.setY(i,-1.25+blend*(Math.sin(x*.012)*Math.cos(z*.009)*7+Math.sin(z*.024+x*.008)*3));
  }
  terrain.computeVertexNormals();const backdrop=new THREE.Mesh(terrain,surfaceMaterial(0x56634c));backdrop.receiveShadow=shadows;scene.add(backdrop);
  // City continues + NYC-style skyline ring outside play bounds (111). Visual only: never added to collision boxes.
  {let seed=4242;const r=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296;};
   const geo=new THREE.BoxGeometry(1,1,1);geo.translate(0,.5,0);const N=520;
   const skyMat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.9});
   // 0.16.55 the far ring was plain pale boxes: draw floors of windows on the walls (world-space grid, so every tower
   // gets the same 3.4 m floors whatever its scale) and keep the roofs plain
   skyMat.onBeforeCompile=sh=>{sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vWP;varying float vNY;').replace('#include <begin_vertex>','#include <begin_vertex>\nvNY=normal.y;vWP=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;');
    sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vWP;varying float vNY;').replace('#include <color_fragment>','#include <color_fragment>\nfloat fy=fract(vWP.y/3.4),fh=fract((vWP.x+vWP.z)/2.8);float win=step(.28,fy)*step(fy,.82)*step(.18,fh)*step(fh,.82)*(1.-step(.5,abs(vNY)))*step(1.5,vWP.y);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.22,.3)+diffuseColor.rgb*.25,win*.85);');};
   const city=new THREE.InstancedMesh(geo,skyMat,N);
   const col=new THREE.Color(),q=new THREE.Quaternion(),m=new THREE.Matrix4(),pv=new THREE.Vector3(),sv=new THREE.Vector3(),up=new THREE.Vector3(0,1,0);
   for(let i=0;i<N;i++){const far=i>=220,a=r()*Math.PI*2,d=far?275+r()*150:185+r()*90; // 0.16.44: starts behind the new city edge (±151)
    const w=far?12+r()*18:8+r()*14,h=far?(r()<.25?75+r()*80:32+r()*50):10+r()*32; // far towers lower, so the skyline steps up instead of walling the city in
    pv.set(Math.cos(a)*d,-1.5,Math.sin(a)*d);q.setFromAxisAngle(up,a+(r()-.5)*.3);sv.set(w,h,w*(.7+r()*.6));
    m.compose(pv,q,sv);city.setMatrixAt(i,m);const g=far?.30+r()*.1:.38+r()*.12,tone=[[.94,.98,1.1],[1.12,.98,.84],[1.18,.86,.74],[.9,.95,1],[1.05,1.02,.95]][Math.floor(r()*5)];col.setRGB(g*tone[0],g*tone[1],g*tone[2]);city.setColorAt(i,col);} // concrete, sand, brick, glass-blue, stone
   city.instanceMatrix.needsUpdate=true;city.computeBoundingSphere();scene.add(city);
   // Tree belt outside the fence: same real trees as inside (leaf cards), one draw call per species
   {const ring=[];for(let i=0;i<140;i++){const a=r()*Math.PI*2,d=158+r()*14;ring.push([Math.cos(a)*d,0,Math.sin(a)*d]);}buildTrees(scene,ring,{shadows:false,quality});}
   // Polyfork New York City Kit (public/models/city/CREDITS.md): replaces placeholder boxes with instanced real buildings.
   // Far ring (i>=220) = Office Tower scaled to skyscraper height; near ring = tenement / cast-iron loft / brownstone.
   const KIT=['office-tower-8d148a','brick-tenement-5257e9','cast-iron-loft-d05908','brownstone-row-house-e58392'];
   const pick=i=>i>=220?-1:1+i%3; // 0.16.44: the far ring (beyond 275 m, in the haze) stays as light boxes: ~390k fewer triangles
   Promise.all([import('three/addons/loaders/GLTFLoader.js'),import('three/addons/libs/meshopt_decoder.module.js')]).then(([{GLTFLoader},{MeshoptDecoder}])=>{const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder); // models are meshopt + WebP compressed
    KIT.forEach((name,k)=>{let any=false;for(let i=0;i<N;i++)if(pick(i)===k)any=true;if(any)loader.load(window.ARENA_MODELS?.[`city/${name}.glb`]||`models/city/${name}.glb`,g=>{
     const ids=[];for(let i=0;i<N;i++)if(pick(i)===k)ids.push(i);if(!ids.length)return;
     g.scene.updateMatrixWorld(true);const bb=new THREE.Box3().setFromObject(g.scene),sz=bb.getSize(new THREE.Vector3());
     const norm=new THREE.Matrix4().makeTranslation(-(bb.min.x+bb.max.x)/2,-bb.min.y,-(bb.min.z+bb.max.z)/2);
     const tmp=new THREE.Matrix4(),p2=new THREE.Vector3(),q2=new THREE.Quaternion(),s2=new THREE.Vector3(),zero=new THREE.Matrix4().makeScale(0,0,0);
     const place=ids.map(i=>{city.getMatrixAt(i,tmp);tmp.decompose(p2,q2,s2);
       // keep footprint width, take height from the box (towers stretched up to read as skyscrapers from the parachute)
       const f=s2.x/Math.max(sz.x,sz.z),sy=k===0?s2.y/sz.y:f;const out=new THREE.Matrix4().compose(p2,q2,new THREE.Vector3(f,sy,f)).multiply(norm);city.setMatrixAt(i,zero);return out;});
     g.scene.traverse(o=>{if(!o.isMesh)return;const inst=new THREE.InstancedMesh(o.geometry,o.material,place.length);
       place.forEach((m2,j)=>inst.setMatrixAt(j,m2.clone().multiply(o.matrixWorld)));inst.computeBoundingSphere();scene.add(inst);});
     city.instanceMatrix.needsUpdate=true;
    },undefined,()=>{});});}).catch(()=>{});}
  // 0.16.44 city edge: every edge building is a solid (invisible) box from shared/city.js; here a real building model
  // is fitted to it, facing the ring road. Plain facade blocks show until the models have loaded.
  if(boxes.edgeBuildings?.length){
   const E=boxes.edgeBuildings,KITOF={tower:['office-tower-8d148a','monolith-office-tower-422420'],residential:['brick-tenement-5257e9','cast-iron-loft-d05908','capsule-residential-tower-80300b','brick-tenement-5257e9'],tenement:['brick-tenement-5257e9'],loft:['cast-iron-loft-d05908'],brownstone:['brownstone-row-house-e58392']};
   const geo=new THREE.BoxGeometry(1,1,1);geo.translate(0,.5,0);
   const blocks=new THREE.InstancedMesh(geo,surfaceMaterial(0x80807a),E.length),m=new THREE.Matrix4(),q=new THREE.Quaternion(),p=new THREE.Vector3(),sc=new THREE.Vector3(),up=new THREE.Vector3(0,1,0);
   const fit=E.map((b,i)=>{const cx=(b.min[0]+b.max[0])/2,cz=(b.min[2]+b.max[2])/2,w=b.max[0]-b.min[0],h=b.max[1],d=b.max[2]-b.min[2];
     // turn the front (+Z of the model) toward the middle of the city
     const yaw=Math.abs(cx)>Math.abs(cz)?(cx>0?-Math.PI/2:Math.PI/2):(cz>0?Math.PI:0),swap=Math.abs(Math.sin(yaw))>0.5;
     m.compose(p.set(cx,0,cz),q.identity(),sc.set(w,h,d));blocks.setMatrixAt(i,m);
     const names=KITOF[b.kind]||KITOF.tenement;return {cx,cz,yaw,sx:swap?d:w,sz:swap?w:d,h,name:b.downtown?'office-tower-8d148a'/* 0.16.55 downtown: glass towers */:names[i%names.length]};});
   blocks.castShadow=shadows;blocks.receiveShadow=shadows;blocks.computeBoundingSphere();scene.add(blocks);
   Promise.all([import('three/addons/loaders/GLTFLoader.js'),import('three/addons/libs/meshopt_decoder.module.js')]).then(([{GLTFLoader},{MeshoptDecoder}])=>{
    const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder),zero=new THREE.Matrix4().makeScale(0,0,0);
    for(const name of new Set(fit.map(f=>f.name)))loader.load(window.ARENA_MODELS?.[`city/${name}.glb`]||`models/city/${name}.glb`,g=>{
     g.scene.updateMatrixWorld(true);const bb=new THREE.Box3().setFromObject(g.scene),sz=bb.getSize(new THREE.Vector3());
     const norm=new THREE.Matrix4().makeTranslation(-(bb.min.x+bb.max.x)/2,-bb.min.y,-(bb.min.z+bb.max.z)/2);
     const mine=fit.map((f,i)=>[f,i]).filter(([f])=>f.name===name);
     const place=mine.map(([f,i])=>{blocks.setMatrixAt(i,zero);return new THREE.Matrix4().compose(new THREE.Vector3(f.cx,0,f.cz),new THREE.Quaternion().setFromAxisAngle(up,f.yaw),new THREE.Vector3(f.sx/sz.x,f.h/sz.y,f.sz/sz.z)).multiply(norm);});
     g.scene.traverse(o=>{if(!o.isMesh)return;const inst=new THREE.InstancedMesh(o.geometry,o.material,place.length);place.forEach((m2,j)=>inst.setMatrixAt(j,m2.clone().multiply(o.matrixWorld)));inst.castShadow=shadows;inst.receiveShadow=shadows;inst.computeBoundingSphere();scene.add(inst);});
     blocks.instanceMatrix.needsUpdate=true;
    },undefined,()=>{});
   }).catch(()=>{});
  }
  // Roundabouts and the central plaza (shared/city.js): asphalt circle, curved kerb-side sidewalk, grass island with a
  // fountain or a bronze statue, give-way ring paint. Round things are real round meshes; their colliders are in city.js.
  const flat=(geo,mat,x,y,z)=>{const m=new THREE.Mesh(geo,mat);m.rotation.x=-Math.PI/2;m.position.set(x,y,z);m.receiveShadow=shadows;scene.add(m);return m;};
  const asphalt=surfaceMaterial(0x272f35),walk=surfaceMaterial(0x9a9a92),stone=surfaceMaterial(0xbbb4a3),grassM=surfaceMaterial(0x56634c);
  const paint=new THREE.MeshStandardMaterial({color:0xeeeeea,roughness:0.8,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-6});
  const water=new THREE.MeshStandardMaterial({color:0x2f6f8f,roughness:0.08,metalness:0.2,transparent:true,opacity:0.85,emissive:0x0a2a3a,emissiveIntensity:0.4});
  const spray=new THREE.MeshBasicMaterial({color:0xe8f6ff,transparent:true,opacity:0.45,depthWrite:false});
  const bronze=new THREE.MeshStandardMaterial({color:0x8a6a3e,roughness:0.35,metalness:0.85});
  function fountain(x,z,R){ // stone rim, water, a two-tier bowl and spray — one group, so a car tips the whole basin
    const up=new THREE.Group();up.position.set(x,0,z);scene.add(up);
    const add=(m,px,py,pz)=>{m.position.set(px-x,py,pz-z);up.add(m);return m;};
    const rim=new THREE.Mesh(new THREE.TorusGeometry(R,0.28,10,48),stone);rim.rotation.x=-Math.PI/2;rim.castShadow=shadows;add(rim,x,0.42,z);
    add(new THREE.Mesh(new THREE.CylinderGeometry(R,R,0.42,48,1,true),stone),x,0.21,z);
    const disc=new THREE.Mesh(new THREE.CircleGeometry(R,48),water);disc.rotation.x=-Math.PI/2;add(disc,x,0.32,z);
    const col=add(new THREE.Mesh(new THREE.CylinderGeometry(0.35,0.5,1.3,16),stone),x,0.65,z);col.castShadow=shadows;
    for(const [r,y] of [[R*0.42,1.3],[R*0.22,2.1]]){const bowl=add(new THREE.Mesh(new THREE.CylinderGeometry(r,r*0.55,0.3,28),stone),x,y,z);bowl.castShadow=shadows;
      const w=add(new THREE.Mesh(new THREE.CircleGeometry(r*0.9,28),water),x,y+0.16,z);w.rotation.x=-Math.PI/2;}
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.12,0.22,0.9,10),stone),x,2.6,z);
    const jet=add(new THREE.Mesh(new THREE.ConeGeometry(R*0.5,1.6,24,1,true),spray),x,2.2,z);jet.rotation.x=Math.PI;
    DECO.push({g:up,x,z,jet});
  }
  function statue(x,z,yaw){ // a stone plinth with a bronze parachutist landing (the game's own emblem)
    const all=new THREE.Group();all.position.set(x,0,z);all.rotation.y=yaw; // 0.16.48: plinth and figure fall together
    const base=new THREE.Mesh(new THREE.BoxGeometry(1.8,2.2,1.8),stone);base.position.set(0,1.1,0);base.castShadow=shadows;all.add(base);
    const cap=new THREE.Mesh(new THREE.BoxGeometry(2.1,0.2,2.1),stone);cap.position.set(0,2.3,0);all.add(cap);
    const g=new THREE.Group();g.position.set(0,2.4,0);all.add(g);
    const part=(geo,px,py,pz,rx=0,rz=0)=>{const m=new THREE.Mesh(geo,bronze);m.position.set(px,py,pz);m.rotation.set(rx,0,rz);m.castShadow=shadows;g.add(m);};
    part(new THREE.CapsuleGeometry(0.22,0.7,6,12),0,1.25,0);                    // body
    part(new THREE.SphereGeometry(0.2,14,10),0,1.92,0);                         // head
    for(const sd of [-1,1]){part(new THREE.CapsuleGeometry(0.09,0.62,4,8),sd*0.14,0.42,0.05*sd,0.15*sd,0); // legs
      part(new THREE.CapsuleGeometry(0.07,0.6,4,8),sd*0.42,1.75,0,0,sd*2.4);}   // arms up to the lines
    const canopy=new THREE.Mesh(new THREE.SphereGeometry(1.9,28,12,0,Math.PI*2,0,Math.PI*0.32),bronze);canopy.position.set(0,2.1,0);canopy.scale.set(1,0.75,0.75);canopy.castShadow=shadows;g.add(canopy);
    for(const sx of [-1,1])for(const sz of [-0.6,0.6]){const a=new THREE.Vector3(sx*0.5,1.95,0),b=new THREE.Vector3(sx*1.55,3.0,sz);
      const l=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,a.distanceTo(b),4),bronze);l.position.copy(a).lerp(b,0.5);l.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),b.clone().sub(a).normalize());g.add(l);}
    scene.add(all);DECO.push({g:all,x,z});
  }
  for(const rb of boxes.street?.roundabouts||[]){
   const [x,,z]=rb.p,R=rb.R||12;
   flat(new THREE.CircleGeometry(R,64),asphalt,x,0.024,z);                                   // the circular carriageway
   // curved sidewalk between the four arms (the straight sidewalks of each avenue run into it)
   const gap=Math.asin(6.2/(R+1));
   for(let q=0;q<4;q++){const t0=q*Math.PI/2+gap,len=Math.PI/2-2*gap;
     const sh=new THREE.Shape();sh.absarc(0,0,R+2,t0,t0+len,false);sh.absarc(0,0,R,t0+len,t0,true);
     const geo=new THREE.ExtrudeGeometry(sh,{depth:0.12,bevelEnabled:false,curveSegments:24});const m=new THREE.Mesh(geo,walk);m.rotation.x=Math.PI/2;m.position.set(x,0.12,z);m.receiveShadow=shadows;scene.add(m);}
   flat(new THREE.RingGeometry(rb.r+1.0,rb.r+1.2,64),paint,x,0.034,z);                       // give-way ring
   flat(new THREE.RingGeometry(R-0.45,R-0.3,64,1),paint,x,0.034,z);                          // outer edge line
   const island=new THREE.Mesh(new THREE.CylinderGeometry(rb.r,rb.r+0.15,0.18,48),grassM);island.position.set(x,0.09,z);island.receiveShadow=shadows;scene.add(island);
   const kerb=new THREE.Mesh(new THREE.TorusGeometry(rb.r+0.08,0.1,6,48),stone);kerb.rotation.x=-Math.PI/2;kerb.position.set(x,0.14,z);scene.add(kerb);
   if(rb.deco==='fountain')fountain(x,z,3.1);else statue(x,z,Math.atan2(-x,-z));
  }
  // 0.16.49 carports: two steel posts and a slatted roof per house; a car that hits a post brings the whole thing down
  {const steel=surfaceMaterial(0x454e55),wood=surfaceMaterial(0x514d46);
   for(const cp of boxes.street?.carports||[]){const [a,b]=cp.roof,g=new THREE.Group(),cx=(a[0]+b[0])/2,cz=(a[2]+b[2])/2;g.position.set(cx,0,cz);
    const posts=cp.posts.map(([px,pz])=>{const m=new THREE.Mesh(new THREE.BoxGeometry(0.3,2.7,0.3),steel);m.position.set(px-cx,1.35,pz-cz);m.castShadow=shadows;g.add(m);return m;});
    const roof=new THREE.Mesh(new THREE.BoxGeometry(b[0]-a[0],b[1]-a[1],b[2]-a[2]),wood);roof.position.set(0,(a[1]+b[1])/2,0);roof.castShadow=shadows;roof.receiveShadow=shadows;g.add(roof);
    scene.add(g);CARPORTS.push({g,posts,roof,spec:cp,down:cp.posts.map(()=>false),phase:'stand',poseT:1,from:null,to:null,dur:0.5});}}
  const pl=boxes.street?.plaza;
  if(pl){flat(new THREE.CircleGeometry(pl.R,64),surfaceMaterial(0xbbb4a3),pl.p[0],0.05,pl.p[2]);flat(new THREE.RingGeometry(pl.R-0.35,pl.R,64),stone,pl.p[0],0.055,pl.p[2]);fountain(pl.p[0],pl.p[2],pl.basin);}
  const groups=new Map(),matrix=new THREE.Matrix4(),position=new THREE.Vector3(),scale=new THREE.Vector3(),rotation=new THREE.Quaternion();
  const crateArt=new THREE.TextureLoader().load('img/events/supply-frenzy/crate-tile.png');crateArt.colorSpace=THREE.SRGBColorSpace;
  const crateMat=new THREE.MeshStandardMaterial({map:crateArt,roughness:0.55,metalness:0.25});
  const DRAWN_ELSEWHERE=new Set([0x71543b,0x5a4632,0x2c3035,0xc0392b,0x454e55,0x9aa0a6,0x2980b9]); // trunks, benches, lights, swings, lamps, slide (street-visuals draws those)
  for(const b of [...boxes.filter(b=>!b.invisible&&!DRAWN_ELSEWHERE.has(b.color)),...boxes.decorations.filter(d=>!d.tree)]){ // tree trunks: drawn by nature.js
    if(!groups.has(b.color))groups.set(b.color,[]);groups.get(b.color).push(b);
  }
  for(const [color,list] of groups){
    const material=color===0xffb300?crateMat:surfaceMaterial(color);
    const mesh=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),material,list.length);
    list.forEach((b,i)=>{position.set(...b.min.map((n,a)=>(n+b.max[a])/2));scale.set(...b.max.map((n,a)=>n-b.min[a]));matrix.compose(position,rotation,scale);mesh.setMatrixAt(i,matrix);if(b.breakable)BOX_VIS.set(b,{mesh,i,home:matrix.clone()});});
    mesh.castShadow=shadows&&color!==0x56634c&&list.some(b=>b.max[1]-b.min[1]>0.2);mesh.receiveShadow=shadows;mesh.computeBoundingSphere();scene.add(mesh); // ground, kerbs and paint never cast shadows
  }
  // GTA-style trees: bark trunk + crowns of leaf cards (oak and conifer), swaying in the wind
  buildTrees(scene,boxes.decorations.filter(d=>d.tree).map(d=>[d.p[0],0,d.p[2]]),{shadows,quality,knockable:true});
  // 0.16.55 less green: every house and apartment block stands on a paved yard (the same patch the grass already
  // keeps clear of), so the blocks read as streets and courtyards instead of one big lawn. One instanced draw call.
  if(boxes.buildings?.length){
   const yards=boxes.buildings,geo=new THREE.PlaneGeometry(1,1);geo.rotateX(-Math.PI/2);
   const mat=surfaceMaterial(0x8e8a80);mat.polygonOffset=true;mat.polygonOffsetFactor=-1;mat.polygonOffsetUnits=-2;
   const inst=new THREE.InstancedMesh(geo,mat,yards.length),m=new THREE.Matrix4(),pv=new THREE.Vector3(),q=new THREE.Quaternion(),sv=new THREE.Vector3();
   yards.forEach((b,i)=>{const[hx,,hz]=b.center;m.compose(pv.set(hx+2.5,0.012,hz),q,sv.set(b.floors?26:22,1,b.floors?22:17));inst.setMatrixAt(i,m);});
   inst.receiveShadow=shadows;inst.computeBoundingSphere();scene.add(inst);}
  if(boxes.street?.bushes?.length){const list=boxes.street.bushes,geo=new THREE.IcosahedronGeometry(0.72,1),mat=surfaceMaterial(0x3f7a38),mesh=new THREE.InstancedMesh(geo,mat,list.length),home=[];
    list.forEach((b,i)=>{matrix.compose(position.set(b.p[0],b.p[1],b.p[2]),rotation,scale.set(1,0.85,1));mesh.setMatrixAt(i,matrix);home.push(matrix.clone());});
    mesh.castShadow=shadows;mesh.receiveShadow=shadows;mesh.computeBoundingSphere();scene.add(mesh);BUSH.mesh=mesh;BUSH.n=list.length;BUSH.home=home;}
  if(boxes.street)buildStreet(scene,boxes.street,{shadows}); // benches, traffic lights, lamps, playground, fountains
}
