import * as THREE from 'three';
// Floating food built from geometry, so there are no image files to load.
export function scene(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, .1, 50), food = new THREE.Group();
  camera.position.z = 9;
  const mat = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: .55 });
  const add = (g: THREE.BufferGeometry, c: number, x: number, y: number, z: number, s: [number, number, number] = [1, 1, 1]) => {
    const m = new THREE.Mesh(g, mat(c)); m.position.set(x, y, z); m.scale.set(...s); food.add(m); return m;
  };
  const ball = new THREE.SphereGeometry(1, 48, 32);
  add(ball, 0xc9823b, 0, 0, 0, [2, 1.1, 1.2]);
  [-.9, 0, .9].forEach(x => add(new THREE.CapsuleGeometry(.09, .8, 4, 8), 0xf3d49b, x, .72 - x * x * .15, .9).rotation.set(-.6, 0, -.8));
  add(new THREE.TorusGeometry(.7, .32, 24, 64), 0xd99a4e, -2.6, 1.6, -1);
  add(ball, 0xff5a36, 2.6, 1.3, -.5, [.75, .75, .75]); add(ball, 0x9bd13c, -2.3, -1.6, 0, [.6, .6, .6]);
  add(new THREE.ConeGeometry(.45, 1.9, 32), 0xff8a1f, 2.4, -1.5, .3).rotation.z = 2.4;
  world.add(food, new THREE.HemisphereLight(0xfff3dd, 0x123322, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(3, 4, 5); world.add(sun);
  let mx = 0, my = 0, frame = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const move = (e: PointerEvent) => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; };
  const size = () => { const { clientWidth: w, clientHeight: h } = canvas; renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(w, h, false); camera.aspect = w / h; camera.position.z = w / h < 1 ? 13 : 9; camera.updateProjectionMatrix(); };
  const draw = (t: number) => {
    food.rotation.y = still ? 0 : Math.sin(t / 2500) * .35 + mx * .8 + scrollY / 500;
    food.rotation.x = my * .4;
    if (!still) food.children.forEach((m, i) => { if (i > 3) { m.position.y += Math.sin(t / 700 + i) * .003; m.rotation.x += .004; } });
    renderer.render(world, camera); frame = requestAnimationFrame(draw);
  };
  addEventListener('pointermove', move); addEventListener('resize', size); size(); draw(0);
  return () => { cancelAnimationFrame(frame); removeEventListener('pointermove', move); removeEventListener('resize', size); renderer.dispose(); };
}
