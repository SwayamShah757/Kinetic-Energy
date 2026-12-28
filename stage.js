/* stage.js — a reusable 3D viewport with orbit controls and a swappable scene. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SCENES } from './scenes.js?v=2';

export const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

export class Stage {
  constructor(host, { scene = 'studio', cam = [2.6, 1.5, 2.6], target = [0, 0.9, 0], mini = false } = {}) {
    this.host = host;
    try { this.renderer = new THREE.WebGLRenderer({ antialias: !mini, powerPreference: mini ? 'low-power' : 'default' }); }
    catch (e) { this.renderer = new THREE.WebGLRenderer({ antialias: false }); }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mini ? 1 : 1.75));
    this.renderer.shadowMap.enabled = !mini;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'k-canvas';
    host.appendChild(this.canvas);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.05, 150);
    this.camera.position.set(...cam);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.set(...target);
    this.controls.enableDamping = !reducedMotion();
    this.controls.enablePan = false;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 12;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    if (mini) this.controls.enableZoom = false;
    this.controls.update();
    this.home = { cam, target };
    this.envs = {};
    this.setScene(scene);
    this.onFrame = null;
    this.active = true;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    // Recover if the browser drops the WebGL context.
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); this.lost = true;
      if (this.disposed) return;
      setTimeout(() => { if (this.lost && !this.disposed && this.onLost) this.onLost(new Error('The 3D graphics were interrupted')); }, 2500);
    });
    this.canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.size = ''; this.resize(); });
    let last = performance.now();
    const loop = (now) => {
      if (this.disposed) return;
      requestAnimationFrame(loop);
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000)); last = now;
      if (!this.active || this.lost) return;
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      // Resize here too, in case the host was shown after being hidden at 0 size.
      if (this.size !== w + 'x' + h) this.resize();
      if (this.onFrame) {
        try { this.onFrame(dt, now / 1000); this.frameErrors = 0; } catch (e) {
          if (!this.warned) { this.warned = true; console.warn('3D frame error:', e); }
          this.frameErrors = (this.frameErrors || 0) + 1;
          if (this.frameErrors === 30 && this.onLost) this.onLost(e);
        }
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    requestAnimationFrame(loop);
  }
  dispose() {
    this.disposed = true;
    this.ro.disconnect();
    this.controls.dispose();
    this.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) for (const m of [].concat(o.material)) m.dispose();
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
  renderNow() { if (this.onFrame) this.onFrame(0, 0); this.controls.update(); this.renderer.render(this.scene, this.camera); }
  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.size = w + 'x' + h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  setScene(id) {
    if (!SCENES[id]) id = 'studio';
    if (this.env) this.scene.remove(this.env.group);
    this.env = this.envs[id] || (this.envs[id] = SCENES[id].build());
    this.sceneId = id;
    this.scene.add(this.env.group);
    this.scene.background = new THREE.Color(this.env.background);
    this.scene.fog = this.env.fog;
  }
  view(cam, target) {
    this.camera.position.set(...cam);
    this.controls.target.set(...target);
    this.controls.update();
  }
  resetView() { this.view(this.home.cam, this.home.target); }
  // Keep the camera following a moving point.
  follow(p, k = 0.1) {
    if (!isFinite(p.x + p.y + p.z)) return;
    const d = p.clone().sub(this.controls.target).multiplyScalar(k);
    this.controls.target.add(d);
    this.camera.position.add(d);
  }
}
