import * as THREE from 'three';

// Procedural 3D second-chance retail scene; no external textures or models.
export function scene(canvas: HTMLCanvasElement) {
  const fallback=document.createElement('div');
  fallback.className='scene-fallback';fallback.setAttribute('aria-hidden','true');
  fallback.innerHTML='<span class="scene-orbit"></span><span class="scene-shirt"></span><span class="scene-box"></span><span class="scene-hanger"></span>';
  canvas.parentElement?.appendChild(fallback);
  let renderer:THREE.WebGLRenderer|null=null,frame=0,disposed=false,lost=false,inView=true;
  const world=new THREE.Scene(),camera=new THREE.PerspectiveCamera(38,1,.1,60),objects=new THREE.Group();
  camera.position.z=10;world.add(objects,new THREE.HemisphereLight(0xf4fff6,0x102b25,2.1));
  const key=new THREE.DirectionalLight(0xffffff,2.2);key.position.set(4,6,8);world.add(key);
  const fill=new THREE.PointLight(0x9fe7b5,55,24);fill.position.set(-4,1,4);world.add(fill);
  const materials:THREE.Material[]=[];
  const mat=(color:number)=>{const m=new THREE.MeshStandardMaterial({color,roughness:.52,metalness:.05});materials.push(m);return m;};
  const add=(g:THREE.BufferGeometry,c:number,x:number,y:number,z:number,s:[number,number,number]=[1,1,1],rz=0)=>{
    const m=new THREE.Mesh(g,mat(c));m.position.set(x,y,z);m.scale.set(...s);m.rotation.z=rz;objects.add(m);return m;
  };
  const metal=mat(0xc5d8cc),rack=new THREE.Group();objects.add(rack);
  const rod=new THREE.Mesh(new THREE.CylinderGeometry(.035,.035,4.7,10),metal);rod.rotation.z=Math.PI/2;rod.position.set(0,.55,-.9);rack.add(rod);
  for(const x of [-2.25,2.25]){const leg=new THREE.Mesh(new THREE.CylinderGeometry(.035,.035,2.7,10),metal);leg.position.set(x,-.75,-.9);rack.add(leg);}
  const hangerShape=new THREE.Shape();hangerShape.moveTo(-.42,.2);hangerShape.lineTo(0,.55);hangerShape.lineTo(.12,.45);hangerShape.lineTo(.04,.25);hangerShape.lineTo(.72,-.28);hangerShape.lineTo(.55,-.43);hangerShape.lineTo(0,-.05);hangerShape.lineTo(-.55,-.43);hangerShape.lineTo(-.72,-.28);hangerShape.lineTo(-.08,.25);hangerShape.closePath();
  const hangerGeo=new THREE.ShapeGeometry(hangerShape);
  const shirtShape=new THREE.Shape();shirtShape.moveTo(-.55,.9);shirtShape.lineTo(-1.05,.52);shirtShape.lineTo(-.72,.05);shirtShape.lineTo(-.42,.25);shirtShape.lineTo(-.42,-.95);shirtShape.lineTo(.42,-.95);shirtShape.lineTo(.42,.25);shirtShape.lineTo(.72,.05);shirtShape.lineTo(1.05,.52);shirtShape.lineTo(.55,.9);shirtShape.lineTo(.3,.62);shirtShape.lineTo(-.3,.62);shirtShape.closePath();
  const shirtGeo=new THREE.ExtrudeGeometry(shirtShape,{depth:.12,bevelEnabled:true,bevelSegments:2,steps:1,bevelSize:.035,bevelThickness:.035});
  [0x9bd7b0,0xe9b99c,0xd7d6a1,0x9bb9df].forEach((color,i)=>{
    const h=new THREE.Mesh(hangerGeo,metal);h.position.set(-1.35+i*.88,.52,-.55);h.rotation.z=Math.PI;h.scale.set(.58,.58,.58);objects.add(h);
    const shirt=new THREE.Mesh(shirtGeo,mat(color));shirt.position.set(-1.35+i*.88,.1,-.48);shirt.scale.set(.58,.72,.7);objects.add(shirt);
  });
  add(new THREE.BoxGeometry(1.2,.9,.85),0xc89a68,2.45,-1.35,-.2);
  add(new THREE.BoxGeometry(1.24,.1,.9),0xe0bd91,2.45,-.87,-.2);
  add(new THREE.SphereGeometry(1,24,16),0xe5e8df,-2.55,-1.45,.2,[1.05,.42,.48],-.15);
  add(new THREE.BoxGeometry(1.9,.13,.68),0x9ab8a4,-2.55,-1.78,.25);
  add(new THREE.BoxGeometry(.48,.62,.08),0xe0df9c,2.65,.55,.3,[1,1,1],.35);
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false;
  const showFallback=(v:boolean)=>{fallback.style.opacity=v?'1':'0';fallback.style.visibility=v?'visible':'hidden';};
  const resize=()=>{
    const r=canvas.getBoundingClientRect();
    if(!renderer||r.width<1||r.height<1)return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.25));
    renderer.setSize(Math.max(1,Math.floor(r.width)),Math.max(1,Math.floor(r.height)),false);
    camera.aspect=r.width/r.height;camera.position.z=r.width/r.height<.9?13:10;camera.updateProjectionMatrix();
  };
  const stop=()=>{if(frame){cancelAnimationFrame(frame);frame=0;}};
  const draw=(t:number)=>{
    frame=0;
    if(disposed||lost||document.hidden||!inView||!renderer)return;
    objects.rotation.y=reduced?-.08:Math.sin(t*.00022)*.22;
    objects.rotation.x=reduced?0:Math.sin(t*.00031)*.035;
    try{renderer.render(world,camera);frame=requestAnimationFrame(draw);}
    catch{lost=true;stop();showFallback(true);}
  };
  const start=()=>{if(!disposed&&!lost&&!document.hidden&&inView&&!frame&&renderer)frame=requestAnimationFrame(draw);};
  const onLost=(e:Event)=>{e.preventDefault();lost=true;stop();showFallback(true);};
  const onVisibility=()=>document.hidden?stop():start();
  let observer:ResizeObserver|undefined,visibilityObserver:IntersectionObserver|undefined;
  try{
    renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,powerPreference:'low-power',stencil:false,depth:true});
    renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.setClearColor(0x000000,0);
    canvas.addEventListener('webglcontextlost',onLost);
    document.addEventListener('visibilitychange',onVisibility);
    observer=new ResizeObserver(()=>{resize();start();});observer.observe(canvas);
    visibilityObserver=new IntersectionObserver(entries=>{
      inView=entries.some(entry=>entry.isIntersecting);
      if(inView){resize();start();}else stop();
    },{threshold:0,rootMargin:'80px'});
    visibilityObserver.observe(canvas);
    resize();showFallback(false);start();
  }catch{
    lost=true;stop();renderer?.dispose();renderer=null;showFallback(true);
  }
  return ()=>{
    disposed=true;stop();observer?.disconnect();visibilityObserver?.disconnect();
    document.removeEventListener('visibilitychange',onVisibility);
    canvas.removeEventListener('webglcontextlost',onLost);
    objects.traverse(o=>{if(o instanceof THREE.Mesh)o.geometry.dispose();});
    materials.forEach(m=>m.dispose());renderer?.dispose();fallback.remove();
  };
}
